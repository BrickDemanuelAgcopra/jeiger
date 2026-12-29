/**
 * The business page's HTTP surface and its two small collaborators (P82).
 *
 * - `BusinessPageController`: the DTO → write mapping ("absent means not
 *   given, `null` means cleared"), the flag asked on every post write but
 *   **not** on a removal, and the child-belongs-to-parent check before every
 *   post or album route that names one.
 * - `AdminBusinessPostsController`: the queue's defaults.
 * - `PageBrandingService`: ownership of every photo, the CTA's closed set, and
 *   a patch that only carries the fields a write named.
 * - `BusinessPageEnforcementListener`: which `trust.action` envelopes it acts
 *   on, and that a failure is logged rather than thrown back at the bus.
 */

import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import type { BusinessPostRow } from '../../../src/modules/business/posts/business-post.entity.js';
import { BusinessPageEnforcementListener } from '../../../src/modules/business/posts/business-page-enforcement.listener.js';
import { AdminBusinessPostsController } from '../../../src/modules/business/page/admin-business-page.controller.js';
import { BusinessPageController } from '../../../src/modules/business/page/business-page.controller.js';
import { PageBrandingService } from '../../../src/modules/business/page/page-branding.service.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import { BUSINESS, OWNER, businessRow } from './support/fakes.js';

const POST = 'aaaaaaaa-1111-4111-8111-111111111111';
const ALBUM = 'bbbbbbbb-1111-4111-8111-111111111111';
const principal = { id: OWNER } as Principal;
const T = new Date('2026-05-01T10:00:00Z');

const postRow = (overrides: Partial<BusinessPostRow> = {}) =>
  ({
    id: POST,
    businessId: BUSINESS,
    kind: 'update',
    status: 'draft',
    reviewStatus: 'approved',
    reviewNote: null,
    title: 't',
    body: null,
    mediaIds: [],
    cta: null,
    productId: null,
    publishAt: null,
    expiresAt: null,
    publishedAt: null,
    promoteFollowers: false,
    promotedCount: null,
    removalReason: null,
    createdAt: T,
    updatedAt: T,
    ...overrides,
  }) as BusinessPostRow;

const albumRow = {
  id: ALBUM,
  businessId: BUSINESS,
  status: 'draft',
  title: 'a',
  description: null,
  costMinMinor: '100',
  costMaxMinor: null,
  costCurrency: 'GBP',
  timelineDays: null,
  cta: null,
  labels: [],
  position: 0,
  createdAt: T,
  updatedAt: T,
};

function controller(flag = true, clear = false) {
  const calls: { method: string; args: unknown[] }[] = [];
  const record =
    (method: string, answer: unknown = undefined) =>
    async (...args: unknown[]) => {
      calls.push({ method, args });
      return answer;
    };
  const posts = {
    flagOn: record('flagOn', flag),
    assertFlagOn: (on: boolean) => {
      if (!on) throw new ForbiddenException();
    },
    listForOwner: record('listForOwner', { items: [postRow()], total: 1 }),
    create: record('create', postRow()),
    update: record('update', postRow()),
    publishNow: record('publishNow', postRow({ status: 'published', publishedAt: T })),
    assertBelongsTo: record('assertBelongsTo', postRow()),
    remove: record('remove', true),
  };
  const withItems = {
    album: albumRow,
    items: [{ id: 'i', mediaId: 'm', role: 'photo', caption: null, position: 0 }],
  };
  const portfolio = {
    listFor: record('listFor', [withItems]),
    rulesFor: record('rulesFor', { labels: [] }),
    create: record('create', withItems),
    reorder: record('reorder'),
    assertBelongsTo: record('assertBelongsTo'),
    update: record('update', withItems),
    remove: record('remove', true),
  };
  const branding = {
    set: record('set', { logoMediaId: null, cta: null, slideshowMediaIds: [] }),
    clear: record('clear'),
  };
  const pageRights = {
    logoOf: record('logoOf', null),
    keepsCompetitorsOut: record('keepsCompetitorsOut', clear),
  };
  return {
    calls,
    controller: new BusinessPageController(
      branding as never,
      posts as never,
      portfolio as never,
      pageRights as never,
    ),
  };
}

describe('BusinessPageController — advertising on the page (TASK-326)', () => {
  it('answers the ad server’s own question about this listing', async () => {
    const held = controller(true, true);
    expect(await held.controller.pageAdvertising(BUSINESS)).toEqual({ competitorAdsRemoved: true });
    expect(held.calls).toEqual([{ method: 'keepsCompetitorsOut', args: [BUSINESS] }]);

    const without = controller();
    expect(await without.controller.pageAdvertising(BUSINESS)).toEqual({
      competitorAdsRemoved: false,
    });
  });
});

describe('BusinessPageController — branding', () => {
  it('sets and clears through the service with the actor', async () => {
    const { controller: c, calls } = controller();
    await c.setBranding(BUSINESS, principal, { logoMediaId: null });
    await c.clearBranding(BUSINESS, principal);
    expect(calls.map((call) => [call.method, call.args.at(-1)])).toEqual([
      ['set', OWNER],
      ['clear', OWNER],
    ]);
  });
});

describe('BusinessPageController — posts', () => {
  it('lists every non-removed state by default and the page defaults', async () => {
    const { controller: c, calls } = controller();
    const page = await c.listPosts(BUSINESS, {});
    expect(page.total).toBe(1);
    expect(page.items[0]).toMatchObject({ id: POST, status: 'draft', createdAt: T.toISOString() });
    expect(calls[0]?.args).toEqual([
      BUSINESS,
      ['draft', 'scheduled', 'published', 'expired'],
      { limit: 20, offset: 0 },
    ]);

    await c.listPosts(BUSINESS, { status: ['removed'], limit: 5, offset: 10 });
    expect(calls[1]?.args).toEqual([BUSINESS, ['removed'], { limit: 5, offset: 10 }]);
  });

  it('maps a sparse body to a write with nulls and defaults', async () => {
    const { controller: c, calls } = controller();
    await c.createPost(BUSINESS, principal, {}, { kind: 'update', title: 'Hi' });
    const write = calls.find((call) => call.method === 'create')?.args[1];
    expect(write).toEqual({
      kind: 'update',
      title: 'Hi',
      body: null,
      mediaIds: [],
      cta: null,
      productId: null,
      publishAt: null,
      expiresAt: null,
      promoteFollowers: false,
    });
  });

  it('maps a full body, turning the instants into dates', async () => {
    const { controller: c, calls } = controller();
    await c.updatePost(
      BUSINESS,
      POST,
      principal,
      {},
      {
        kind: 'promotion',
        title: 'Sale',
        body: 'Half off',
        mediaIds: ['m'],
        cta: { action: 'call', label: 'Ring' },
        productId: 'p',
        publishAt: '2026-06-01T00:00:00.000Z',
        expiresAt: '2026-06-02T00:00:00.000Z',
        promoteFollowers: true,
      },
    );
    const write = calls.find((call) => call.method === 'update')?.args[1] as Record<
      string,
      unknown
    >;
    expect(write.publishAt).toEqual(new Date('2026-06-01T00:00:00.000Z'));
    expect(write.expiresAt).toEqual(new Date('2026-06-02T00:00:00.000Z'));
    expect(write.promoteFollowers).toBe(true);
    // The child is checked against the parent before the write.
    expect(calls.map((call) => call.method)).toEqual(['flagOn', 'assertBelongsTo', 'update']);
  });

  it('refuses every post write with the flag off, but never a removal', async () => {
    const { controller: c, calls } = controller(false);
    await expect(
      c.createPost(BUSINESS, principal, {}, { kind: 'update', title: 'x' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      c.updatePost(BUSINESS, POST, principal, {}, { kind: 'update', title: 'x' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(c.publishPost(BUSINESS, POST, {})).rejects.toBeInstanceOf(ForbiddenException);

    await c.removePost(BUSINESS, POST, principal, {});
    expect(calls.find((call) => call.method === 'remove')?.args).toEqual([POST, null, OWNER]);
  });

  it('publishes a post that belongs to the listing', async () => {
    const { controller: c } = controller();
    expect((await c.publishPost(BUSINESS, POST, {})).status).toBe('published');
  });

  it('passes a removal reason through', async () => {
    const { controller: c, calls } = controller();
    await c.removePost(BUSINESS, POST, principal, { reason: 'Old' });
    expect(calls.find((call) => call.method === 'remove')?.args[1]).toBe('Old');
  });
});

describe('BusinessPageController — portfolio', () => {
  it('lists drafts and published albums with the minor units as numbers', async () => {
    const { controller: c, calls } = controller();
    const listed = await c.listAlbums(BUSINESS);
    expect(calls[0]?.args[1]).toEqual(['draft', 'published']);
    expect(listed.items[0]).toMatchObject({ costMinMinor: 100, costMaxMinor: null });
    expect(listed.items[0]?.items).toHaveLength(1);
    expect(await c.portfolioRules(BUSINESS)).toEqual({ labels: [] });
  });

  it('maps a sparse album body, and a full one', async () => {
    const { controller: c, calls } = controller();
    await c.createAlbum(BUSINESS, principal, {
      title: 'A',
      items: [{ mediaId: 'm', role: 'photo' }],
    });
    expect(calls.find((call) => call.method === 'create')?.args[1]).toEqual({
      title: 'A',
      description: null,
      costMinMinor: null,
      costMaxMinor: null,
      costCurrency: null,
      timelineDays: null,
      cta: null,
      labels: [],
      items: [{ mediaId: 'm', role: 'photo', caption: null }],
      publish: false,
    });

    await c.updateAlbum(BUSINESS, ALBUM, {
      title: 'B',
      description: 'd',
      costMinMinor: 1,
      costMaxMinor: 2,
      costCurrency: 'GBP',
      timelineDays: 3,
      cta: { action: 'book', label: 'Book' },
      labels: ['x'],
      items: [{ mediaId: 'm', role: 'before', caption: 'c' }],
      publish: true,
    });
    expect(calls.find((call) => call.method === 'update')?.args[1]).toMatchObject({
      description: 'd',
      labels: ['x'],
      items: [{ mediaId: 'm', role: 'before', caption: 'c' }],
      publish: true,
    });
  });

  it('reorders and removes, checking ownership before a removal', async () => {
    const { controller: c, calls } = controller();
    await c.reorderAlbums(BUSINESS, { ids: [ALBUM] });
    await c.removeAlbum(BUSINESS, ALBUM, principal);
    expect(calls.map((call) => call.method)).toEqual(['reorder', 'assertBelongsTo', 'remove']);
    expect(calls[2]?.args).toEqual([ALBUM, null, OWNER]);
  });
});

describe('AdminBusinessPostsController', () => {
  it('reads the pending queue by default, and what was asked otherwise', async () => {
    const asked: unknown[][] = [];
    const posts = {
      listForReview: async (...args: unknown[]) => {
        asked.push(args);
        return { items: [postRow()], total: 1 };
      },
      review: async () => postRow({ reviewStatus: 'rejected', reviewNote: 'no' }),
      remove: async () => true,
      require: async () => postRow({ status: 'removed', removalReason: 'spam' }),
    };
    const admin = new AdminBusinessPostsController(posts as never);

    expect((await admin.queue({})).total).toBe(1);
    await admin.queue({ reviewStatus: 'rejected', limit: 3, offset: 6 });
    expect(asked).toEqual([
      ['pending', { limit: 20, offset: 0 }],
      ['rejected', { limit: 3, offset: 6 }],
    ]);
    expect((await admin.review(POST, principal, { decision: 'rejected' })).reviewNote).toBe('no');
    expect((await admin.remove(POST, principal, { reason: 'spam' })).removalReason).toBe('spam');
    expect((await admin.remove(POST, principal, {})).status).toBe('removed');
  });
});

/** What a refused write answers with, or a failure when it was not refused. */
async function problem(work: Promise<unknown>): Promise<unknown> {
  try {
    await work;
  } catch (error) {
    return (error as BadRequestException).getResponse();
  }
  throw new Error('expected a refusal');
}

function brandingHarness(
  row = businessRow({ logoMediaId: null, cta: null, slideshowMediaIds: [] } as never),
  /** TASK-325 · the listing's own videos; asked for only when an id is not a picture. */
  videos: readonly string[] | undefined = undefined,
) {
  const mediaAsks: (string | undefined)[] = [];
  const updates: unknown[] = [];
  const events: unknown[] = [];
  let current: typeof row | undefined = row;
  const store = {
    findById: async () => current,
    update: async (_id: string, patch: object) => {
      updates.push(patch);
      if (current !== undefined) current = { ...current, ...patch };
      return current;
    },
  };
  const service = new PageBrandingService(
    store as never,
    { updated: async (event: unknown) => events.push(event) } as never,
    {
      mediaIdsFor: async (_type: string, _id: string, kind?: string) => {
        mediaAsks.push(kind);
        return kind === 'video' && videos !== undefined ? videos : ['logo', 'slide1', 'slide2'];
      },
    } as never,
  );
  return {
    service,
    mediaAsks,
    updates,
    events,
    drop: () => {
      current = undefined;
    },
  };
}

describe('PageBrandingService', () => {
  it('404s a listing that does not exist, on a write and on a read', async () => {
    const h = brandingHarness();
    h.drop();
    await expect(h.service.set(BUSINESS, {}, OWNER)).rejects.toBeInstanceOf(NotFoundException);
    await expect(h.service.read(BUSINESS)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('writes only the fields the request named, and announces the change', async () => {
    const h = brandingHarness();
    const view = await h.service.set(BUSINESS, { logoMediaId: 'logo' }, OWNER);
    expect(h.updates[0]).toEqual({ logoMediaId: 'logo' });
    expect(view.logoMediaId).toBe('logo');
    expect(h.events).toEqual([{ businessId: BUSINESS, change: 'branding', actorId: OWNER }]);

    await h.service.set(
      BUSINESS,
      {
        logoMediaId: null,
        cta: { action: 'call', label: 'Ring us' },
        slideshowMediaIds: ['slide1'],
      },
      OWNER,
    );
    expect(h.updates[1]).toEqual({
      logoMediaId: null,
      cta: { action: 'call', label: 'Ring us' },
      slideshowMediaIds: ['slide1'],
    });

    await h.service.set(BUSINESS, { cta: null }, OWNER);
    expect(h.updates[2]).toEqual({ cta: null });
  });

  it('refuses a photo that is not the listing’s own', async () => {
    const h = brandingHarness();
    const error = await h.service
      .set(BUSINESS, { slideshowMediaIds: ['slide1', 'stranger'] }, OWNER)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BadRequestException);
    expect(h.updates).toEqual([]);
  });

  it('refuses a CTA outside the promotable set', async () => {
    const h = brandingHarness();
    await expect(
      h.service.set(BUSINESS, { cta: { action: 'share', label: 'Share' } }, OWNER),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  /* TASK-325 · `PAGE-2`: the slideshow may carry one video of the listing's own. */

  it('takes one of the listing’s own videos among the photographs', async () => {
    const h = brandingHarness(undefined, ['clip1', 'clip2']);
    const saved = await h.service.set(
      BUSINESS,
      { slideshowMediaIds: ['clip1', 'slide1', 'slide2'] },
      OWNER,
    );
    expect(saved.slideshowMediaIds).toEqual(['clip1', 'slide1', 'slide2']);
  });

  it('reads the videos only when an id is not a picture', async () => {
    const photos = brandingHarness(undefined, ['clip1']);
    await photos.service.set(BUSINESS, { slideshowMediaIds: ['slide1', 'slide2'] }, OWNER);
    expect(photos.mediaAsks).toEqual(['image']);

    const withVideo = brandingHarness(undefined, ['clip1']);
    await withVideo.service.set(BUSINESS, { slideshowMediaIds: ['slide1', 'clip1'] }, OWNER);
    expect(withVideo.mediaAsks).toEqual(['image', 'video']);
  });

  it('refuses a second video, a video that is somebody else’s, and a video as the logo', async () => {
    const h = brandingHarness(undefined, ['clip1', 'clip2']);

    expect(
      await problem(h.service.set(BUSINESS, { slideshowMediaIds: ['clip1', 'clip2'] }, OWNER)),
    ).toMatchObject({ fieldErrors: [{ code: 'too_many_videos' }] });
    expect(
      await problem(h.service.set(BUSINESS, { slideshowMediaIds: ['slide1', 'theirs'] }, OWNER)),
    ).toMatchObject({ fieldErrors: [{ code: 'media_not_owned' }] });
    expect(await problem(h.service.set(BUSINESS, { logoMediaId: 'clip1' }, OWNER))).toMatchObject({
      fieldErrors: [{ code: 'media_not_owned' }],
    });
    // The same video named twice is one video, not two.
    await expect(
      h.service.set(BUSINESS, { slideshowMediaIds: ['clip1', 'clip1'] }, OWNER),
    ).resolves.toBeDefined();
    expect(h.updates).toHaveLength(1);
  });

  it('clears all three and announces it', async () => {
    const h = brandingHarness();
    await h.service.clear(BUSINESS, OWNER);
    expect(h.updates).toEqual([{ logoMediaId: null, cta: null, slideshowMediaIds: [] }]);
    expect(h.events).toHaveLength(1);
  });
});

function listener(options: { removed?: boolean; fail?: boolean } = {}) {
  const removed: { target: string; args: unknown[] }[] = [];
  const remove =
    (target: string) =>
    async (...args: unknown[]) => {
      if (options.fail === true) throw new Error('db down');
      removed.push({ target, args });
      return options.removed ?? true;
    };
  return {
    removed,
    listener: new BusinessPageEnforcementListener(
      { remove: remove('post') } as never,
      { remove: remove('album') } as never,
    ),
  };
}

const envelope = (payload: unknown) => ({ payload }) as never;

describe('BusinessPageEnforcementListener', () => {
  it('ignores every action but remove_content, and other target types', async () => {
    const h = listener();
    await h.listener.handle(envelope(undefined));
    await h.listener.handle(envelope({ action: 'warn', targetType: 'business_post' }));
    await h.listener.handle(envelope({ action: 'remove_content', targetType: 'review' }));
    await h.listener.handle(envelope({ action: 'remove_content', targetType: 'business_post' }));
    expect(h.removed).toEqual([]);
  });

  it('removes a post with the moderator’s reason, and an album with the default one', async () => {
    const h = listener();
    await h.listener.handle(
      envelope({
        action: 'remove_content',
        targetType: 'business_post',
        targetId: POST,
        actorId: OWNER,
        reason: 'Spam',
      }),
    );
    await h.listener.handle(
      envelope({ action: 'remove_content', targetType: 'portfolio_album', targetId: ALBUM }),
    );
    expect(h.removed).toEqual([
      { target: 'post', args: [POST, 'Spam', OWNER] },
      { target: 'album', args: [ALBUM, 'Trust & Safety decision', null] },
    ]);
  });

  it('logs an already-removed target and swallows a failure', async () => {
    const already = listener({ removed: false });
    await already.listener.handle(
      envelope({ action: 'remove_content', targetType: 'business_post', targetId: POST }),
    );
    expect(already.removed).toHaveLength(1);

    const failing = listener({ fail: true });
    await expect(
      failing.listener.handle(
        envelope({ action: 'remove_content', targetType: 'portfolio_album', targetId: ALBUM }),
      ),
    ).resolves.toBeUndefined();
  });

  it('describes a thrown non-error as unknown', async () => {
    const posts = {
      remove: async () => {
        throw 'boom';
      },
    };
    const odd = new BusinessPageEnforcementListener(posts as never, {} as never);
    await expect(
      odd.handle(
        envelope({ action: 'remove_content', targetType: 'business_post', targetId: POST }),
      ),
    ).resolves.toBeUndefined();
  });
});
