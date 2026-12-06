/* oxlint-disable no-await-in-loop -- table cases run one after another against their own
 * harness, so a failure names the case that caused it. */
/**
 * The business module's small outward-facing pieces: the portfolio model's
 * suggested order, the gift counter listener, the service-provider facts port
 * and the follow-target contributor.
 *
 * Each is a few lines of rule and every one of them fails closed: an order the
 * model invented is no order, a gift event without a sender counts nothing, a
 * follow of a listing that is not public is refused, and a process without the
 * registry claims nothing.
 */

import { describe, expect, it } from 'vitest';

import { BusinessFollowTargetContributor } from '../../../src/modules/business/posts/business-follow-target.contributor.js';
import { PortfolioAiService } from '../../../src/modules/business/portfolio/portfolio-ai.service.js';
import type { AlbumWithItems } from '../../../src/modules/business/portfolio/portfolio.service.js';
import { ProductGiftListener } from '../../../src/modules/business/products/product-gift.listener.js';
import { ServiceProvidersSource } from '../../../src/modules/business/service-providers/service-providers.source.js';
import { BUSINESS, OTHER_BUSINESS, OWNER, businessRow } from './support/fakes.js';
import { PRODUCT } from './support/product-fakes.js';

const albums = (ids: string[]): AlbumWithItems[] =>
  ids.map((id) => ({
    album: { id, title: `t-${id}`, description: null } as AlbumWithItems['album'],
    items: [
      { caption: 'kept' } as AlbumWithItems['items'][number],
      { caption: null } as AlbumWithItems['items'][number],
    ],
  }));

function ai(options: {
  promptKey?: string | null;
  answer?: string;
  fail?: unknown;
  engine?: boolean;
}) {
  const runs: unknown[] = [];
  const engine = {
    run: async (key: string, variables: unknown) => {
      runs.push({ key, variables });
      if (options.fail !== undefined) throw options.fail;
      return { text: options.answer ?? '[]' };
    },
  };
  return {
    runs,
    service: new PortfolioAiService(
      {
        get: async () =>
          options.promptKey === undefined ? 'portfolio.organise' : options.promptKey,
      } as never,
      options.engine === false ? null : (engine as never),
    ),
  };
}

describe('PortfolioAiService', () => {
  it('is unavailable with no prompt key, no engine or no albums, and asks nothing', async () => {
    for (const setup of [ai({ promptKey: null }), ai({ engine: false })]) {
      expect(await setup.service.organise(albums(['a']), {} as never)).toEqual({
        albumIds: [],
        aiAvailable: false,
      });
    }
    const empty = ai({});
    expect((await empty.service.organise([], {} as never)).aiAvailable).toBe(false);
    expect(empty.runs).toEqual([]);
  });

  it('accepts a permutation, sending titles and non-empty captions only', async () => {
    const h = ai({ answer: '["b","a"]' });
    expect(await h.service.organise(albums(['a', 'b']), {} as never)).toEqual({
      albumIds: ['b', 'a'],
      aiAvailable: true,
    });
    const sent = JSON.parse((h.runs[0] as { variables: { albums: string } }).variables.albums);
    expect(sent[0]).toEqual({
      id: 'a',
      title: 't-a',
      description: null,
      photos: 2,
      captions: ['kept'],
    });
  });

  it('refuses an answer that is not exactly the albums it was shown', async () => {
    for (const answer of ['["a"]', '["a","x"]', '["a","a"]', '{"a":1}', 'prose', '[1,2]']) {
      expect(
        (await ai({ answer }).service.organise(albums(['a', 'b']), {} as never)).aiAvailable,
      ).toBe(false);
    }
  });

  it('is unavailable when the engine throws, whatever it throws', async () => {
    expect(
      (await ai({ fail: new Error('timeout') }).service.organise(albums(['a']), {} as never))
        .aiAvailable,
    ).toBe(false);
    expect(
      (await ai({ fail: 'refused' }).service.organise(albums(['a']), {} as never)).aiAvailable,
    ).toBe(false);
  });
});

function listener(fail?: unknown) {
  const recorded: unknown[][] = [];
  const actions = {
    recordGift: async (...args: unknown[]) => {
      if (fail !== undefined) throw fail;
      recorded.push(args);
    },
  };
  return { recorded, listener: new ProductGiftListener(actions as never) };
}

describe('ProductGiftListener', () => {
  const at = '2026-06-01T00:00:00.000Z';

  it('counts a sent gift against its sender', async () => {
    const h = listener();
    await h.listener.handle({
      payload: { change: 'sent', productId: PRODUCT },
      actor: { type: 'user', id: OWNER },
      occurredAt: at,
    } as never);
    expect(h.recorded).toEqual([[PRODUCT, OWNER, new Date(at)]]);
  });

  it('ignores any other change, a missing product and a system actor', async () => {
    const h = listener();
    await h.listener.handle({ payload: undefined, actor: { type: 'user', id: OWNER } } as never);
    await h.listener.handle({
      payload: { change: 'redeemed', productId: PRODUCT },
      actor: { type: 'user', id: OWNER },
    } as never);
    await h.listener.handle({
      payload: { change: 'sent', productId: 7 },
      actor: { type: 'user', id: OWNER },
    } as never);
    await h.listener.handle({
      payload: { change: 'sent', productId: PRODUCT },
      actor: { type: 'system' },
    } as never);
    expect(h.recorded).toEqual([]);
  });

  it('swallows a failure to count', async () => {
    for (const fail of [new Error('db'), 'odd']) {
      await expect(
        listener(fail).listener.handle({
          payload: { change: 'sent', productId: PRODUCT },
          actor: { type: 'user', id: OWNER },
          occurredAt: at,
        } as never),
      ).resolves.toBeUndefined();
    }
  });
});

describe('ServiceProvidersSource', () => {
  it('answers nothing for no ids without reading', async () => {
    const source = new ServiceProvidersSource({} as never, {} as never, {} as never);
    expect((await source.describe([])).size).toBe(0);
  });

  it('describes each listing with its categories, region and timezone', async () => {
    const rows = [
      businessRow({ ownerUserId: OWNER, locationId: 'loc' }),
      businessRow({ id: OTHER_BUSINESS, status: 'draft' }),
    ];
    const store = {
      findManyWithPins: async () =>
        new Map(
          rows.map((row) => [
            row.id,
            { row, coordinates: row.id === BUSINESS ? { latitude: 1, longitude: 2 } : null },
          ]),
        ),
      categoriesForMany: async () => [
        { businessId: BUSINESS, categoryId: 'plumbing' },
        { businessId: BUSINESS, categoryId: 'heating' },
      ],
    };
    const source = new ServiceProvidersSource(
      store as never,
      {
        configContext: async (locationId: string | null) =>
          locationId === null ? {} : { region: 'GB' },
      } as never,
      { timezoneOf: async () => 'Europe/London' } as never,
    );

    const facts = await source.describe([BUSINESS, BUSINESS, OTHER_BUSINESS]);

    expect(facts.get(BUSINESS)).toEqual({
      businessId: BUSINESS,
      name: "Joe's Bakery",
      published: true,
      // TASK-268: a listing waiting for review may set up add-ons.
      pendingReview: false,
      ownerUserId: OWNER,
      categoryIds: ['plumbing', 'heating'],
      coordinates: { latitude: 1, longitude: 2 },
      country: 'GB',
      timezone: 'Europe/London',
    });
    expect(facts.get(OTHER_BUSINESS)).toMatchObject({
      published: false,
      categoryIds: [],
      country: null,
    });
  });
});

describe('BusinessFollowTargetContributor', () => {
  it('claims nothing where the registry is absent', () => {
    const contributor = new BusinessFollowTargetContributor(null, {} as never);
    expect(() => contributor.onModuleInit()).not.toThrow();
  });

  it('lets a public listing be followed and refuses an unknown or unpublished one', async () => {
    const registered: {
      targetType: string;
      canFollow: (followerId: string, targetId: string) => Promise<boolean>;
    }[] = [];
    const rows = new Map([
      [BUSINESS, businessRow()],
      [OTHER_BUSINESS, businessRow({ id: OTHER_BUSINESS, status: 'suspended' } as never)],
    ]);
    const contributor = new BusinessFollowTargetContributor(
      { register: (entry: (typeof registered)[number]) => registered.push(entry) } as never,
      { findById: async (id: string) => rows.get(id) } as never,
    );
    contributor.onModuleInit();

    const [entry] = registered;
    expect(entry?.targetType).toBe('business');
    expect(await entry?.canFollow(OWNER, BUSINESS)).toBe(true);
    expect(await entry?.canFollow(OWNER, OTHER_BUSINESS)).toBe(false);
    expect(await entry?.canFollow(OWNER, 'unknown')).toBe(false);
  });
});
