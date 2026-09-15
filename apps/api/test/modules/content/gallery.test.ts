/* oxlint-disable no-await-in-loop -- the loops here stage or sweep one item's
   objects in order; parallelising a handful of in-memory fake writes buys
   nothing and makes an ordering assertion meaningless. */
/**
 * The read surface and the reorder (feature map §17: browse, full-screen,
 * popular photos, slideshow).
 *
 * The visibility rule is what these tests are for, and it has two halves that
 * are easy to get backwards:
 *
 *  - a viewer who **cannot** manage the entity sees `approved` items only;
 *  - a viewer who **can** sees everything, because a photo held for moderation
 *    that vanished from its owner's own gallery looks like a lost upload.
 *
 * Plus the reorder's own rule: the submitted list must be the whole gallery,
 * because a server cannot tell a stale client from a deliberate subset — and
 * applying a partial list would silently push everything it omitted to the end.
 */

import { describe, expect, it } from 'vitest';

import type { EventBusPublisher } from '../../../src/infra/event-bus/event-bus.publisher.js';
import type { QueueService } from '../../../src/infra/queue/queue.service.js';
import type { StorageService } from '../../../src/infra/storage/storage.service.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import type { MediaRow } from '../../../src/modules/content/media/entities/media.entity.js';
import { GalleryService } from '../../../src/modules/content/media/gallery.service.js';
import { MediaEvents } from '../../../src/modules/content/media/media.events.js';
import {
  MediaReorderMismatchError,
  MediaService,
} from '../../../src/modules/content/media/media.service.js';
import type { MediaStore } from '../../../src/modules/content/media/media.store.js';
import type { ModerationPipeline } from '../../../src/modules/content/media/media.types.js';
import { MediaOwnerRegistry } from '../../../src/modules/content/media/owners/media-owner.registry.js';
import { MediaPublicationService } from '../../../src/modules/content/media/publication.service.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import { FakeConfig } from '../identity/support/fakes.js';
import { FakeEventBus, FakeMediaStore, FakeQueue, FakeStorage } from './support/fakes.js';

const OWNER = '11111111-2222-4333-8444-555555555555';
const STRANGER = '22222222-2222-4333-8444-555555555555';
/** P50: an event album — the organizer manages, attendees contribute. */
const EVENT_ID = '99999999-2222-4333-8444-555555555555';
const EVENT_ORGANIZER = '33333333-2222-4333-8444-555555555555';
const ATTENDEE = '44444444-2222-4333-8444-555555555555';
const OTHER_ATTENDEE = '55555555-2222-4333-8444-555555555555';

const principal = (id: string): Principal =>
  ({ id, userType: 'consumer', status: 'active', roles: [] }) as unknown as Principal;

let counter = 0;
function item(overrides: Partial<MediaRow> = {}): MediaRow {
  counter += 1;
  const id = `77777777-2222-4333-8444-00000000000${counter % 10}`;
  return {
    id,
    ownerType: 'business',
    ownerId: OWNER,
    kind: 'image',
    status: 'approved',
    variants: {
      thumb: {
        name: 'thumb',
        key: `media/business/${OWNER}/${id}/thumb.webp`,
        contentType: 'image/webp',
        bytes: 10,
        width: 320,
        height: 240,
      },
    },
    caption: null,
    label: null,
    beforeAfter: null,
    position: 0,
    moderation: null,
    originalKey: `media/business/${OWNER}/${id}/original.png`,
    originalMime: 'image/png',
    contentHash: `${id}-hash`,
    byteSize: 100,
    width: 800,
    height: 600,
    durationSeconds: null,
    viewCount: 0,
    published: false,
    uploadedBy: OWNER,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as MediaRow;
}

class AlwaysApprove implements ModerationPipeline {
  readonly name = 'ok';
  async run() {
    return { status: 'approved' as const, signals: [] };
  }
}

function harness(): {
  gallery: GalleryService;
  media: MediaService;
  store: FakeMediaStore;
  storage: FakeStorage;
  bus: FakeEventBus;
} {
  const store = new FakeMediaStore();
  const storage = new FakeStorage();
  const bus = new FakeEventBus();
  const config = new FakeConfig();

  const owners = new MediaOwnerRegistry();
  owners.register({
    ownerType: 'business',
    // Stands in for P19's team check.
    canManage: async (viewer, ownerId) => viewer.id === ownerId,
    isVisible: async () => true,
  });
  owners.register({
    ownerType: 'group',
    canManage: async () => false,
    // A private group: not visible to anybody here.
    isVisible: async () => false,
  });
  owners.register({
    ownerType: 'event',
    canManage: async (viewer) => viewer.id === EVENT_ORGANIZER,
    isVisible: async () => true,
    canContribute: async (viewer) => viewer.id === ATTENDEE || viewer.id === OTHER_ATTENDEE,
  });

  const publication = new MediaPublicationService(
    storage as unknown as StorageService,
    config as unknown as ConfigStore,
  );

  return {
    gallery: new GalleryService(
      store as unknown as MediaStore,
      owners,
      publication,
      config as unknown as ConfigStore,
    ),
    media: new MediaService(
      store as unknown as MediaStore,
      owners,
      storage as unknown as StorageService,
      publication,
      config as unknown as ConfigStore,
      new FakeQueue() as unknown as QueueService,
      new MediaEvents(bus as unknown as EventBusPublisher),
      new AlwaysApprove(),
    ),
    store,
    storage,
    bus,
  };
}

describe('browsing a gallery', () => {
  it('shows a stranger approved items only', async () => {
    const h = harness();
    h.store.rows.push(
      item({ position: 0 }),
      item({ position: 1, status: 'pending' }),
      item({ position: 2, status: 'rejected' }),
    );

    const seen = await h.gallery.gallery(principal(STRANGER), {
      ownerType: 'business',
      ownerId: OWNER,
      order: 'position',
    });

    expect(seen.map((view) => view.status)).toEqual(['approved']);
  });

  it('shows the manager everything, including what is waiting', async () => {
    const h = harness();
    h.store.rows.push(item({ position: 0 }), item({ position: 1, status: 'pending' }));

    const seen = await h.gallery.gallery(principal(OWNER), {
      ownerType: 'business',
      ownerId: OWNER,
      order: 'position',
    });

    // A photo held for moderation that vanished from its owner's own gallery
    // looks like a lost upload.
    expect(seen.map((view) => view.status).toSorted()).toEqual(['approved', 'pending']);
  });

  it('serves a logged-out visitor a public business gallery', async () => {
    const h = harness();
    h.store.rows.push(item());

    await expect(
      h.gallery.gallery(null, { ownerType: 'business', ownerId: OWNER, order: 'position' }),
    ).resolves.toHaveLength(1);
  });

  it('is a 404-shaped refusal for an entity the viewer cannot see at all', async () => {
    const h = harness();

    // Telling an outsider that a private group exists is itself a disclosure.
    await expect(
      h.gallery.gallery(principal(STRANGER), {
        ownerType: 'group',
        ownerId: OWNER,
        order: 'position',
      }),
    ).rejects.toMatchObject({ name: 'GalleryNotVisibleError' });
  });

  it('denies an owner type no module has claimed', async () => {
    const h = harness();

    await expect(
      h.gallery.gallery(principal(OWNER), {
        ownerType: 'product',
        ownerId: OWNER,
        order: 'position',
      }),
    ).rejects.toMatchObject({ name: 'GalleryNotVisibleError' });
  });

  it('ranks popular photos by views, approved-only, whoever is looking', async () => {
    const h = harness();
    h.store.rows.push(
      item({ position: 0, viewCount: 3 }),
      item({ position: 1, viewCount: 40 }),
      item({ position: 2, viewCount: 900, status: 'pending' }),
    );

    const seen = await h.gallery.gallery(principal(OWNER), {
      ownerType: 'business',
      ownerId: OWNER,
      order: 'popular',
    });

    // "The most viewed photo here" is a public statement; a pending item has
    // not earned one, even for the owner.
    expect(seen.map((view) => view.viewCount)).toEqual([40, 3]);
  });

  it('orders by recency when asked, and by position otherwise', async () => {
    const h = harness();
    const older = item({ position: 1, createdAt: new Date('2026-01-01T00:00:00Z') });
    const newer = item({ position: 0, createdAt: new Date('2026-06-01T00:00:00Z') });
    h.store.rows.push(older, newer);

    const byPosition = await h.gallery.gallery(principal(OWNER), {
      ownerType: 'business',
      ownerId: OWNER,
      order: 'position',
    });
    const byRecency = await h.gallery.gallery(principal(OWNER), {
      ownerType: 'business',
      ownerId: OWNER,
      order: 'recent',
    });

    expect(byPosition.map((view) => view.id)).toEqual([newer.id, older.id]);
    expect(byRecency.map((view) => view.id)).toEqual([newer.id, older.id]);
  });
});

describe('the full-screen viewer', () => {
  it('hides a pending item from anyone but the manager', async () => {
    const h = harness();
    const pending = item({ status: 'pending' });
    h.store.rows.push(pending);

    await expect(h.gallery.item(principal(STRANGER), pending.id)).rejects.toMatchObject({
      name: 'GalleryNotVisibleError',
    });
    await expect(h.gallery.item(principal(OWNER), pending.id)).resolves.toMatchObject({
      status: 'pending',
    });
  });

  it('does not count a view as a side effect of reading the item', async () => {
    const h = harness();
    const one = item();
    h.store.rows.push(one);

    await h.gallery.item(principal(OWNER), one.id);
    await h.gallery.item(principal(OWNER), one.id);

    // Counting on a read makes a browse of twenty photos twenty writes, and
    // lets anyone inflate a ranking by refreshing.
    expect(one.viewCount).toBe(0);
  });
});

describe('reordering', () => {
  it('rewrites the whole ordering and announces it', async () => {
    const h = harness();
    const a = item({ position: 0 });
    const b = item({ position: 1 });
    const c = item({ position: 2 });
    h.store.rows.push(a, b, c);

    await h.media.reorder(principal(OWNER), 'business', OWNER, [c.id, a.id, b.id]);

    expect([a.position, b.position, c.position]).toEqual([1, 2, 0]);
    expect(h.bus.published.at(-1)?.name).toBe('media.updated');
  });

  it('refuses a partial list rather than silently appending the rest', async () => {
    const h = harness();
    const a = item({ position: 0 });
    const b = item({ position: 1 });
    h.store.rows.push(a, b);

    await expect(h.media.reorder(principal(OWNER), 'business', OWNER, [a.id])).rejects.toThrow(
      MediaReorderMismatchError,
    );
    expect([a.position, b.position]).toEqual([0, 1]);
  });

  it('refuses a viewer who may not manage the entity', async () => {
    const h = harness();
    const a = item({ position: 0 });
    h.store.rows.push(a);

    await expect(
      h.media.reorder(principal(STRANGER), 'business', OWNER, [a.id]),
    ).rejects.toMatchObject({ name: 'MediaForbiddenError' });
  });
});

describe('deleting', () => {
  it('removes the row, its reports and every object', async () => {
    const h = harness();
    const one = item({ published: true });
    h.store.rows.push(one);
    h.store.reports.push({
      mediaId: one.id,
      reporterId: STRANGER,
      reason: 'spam',
      createdAt: new Date(),
    });
    for (const key of [one.variants.thumb!.key, one.originalKey]) {
      await h.storage.putObject('private', key, Buffer.from('b'), 'image/webp');
      await h.storage.putObject('public', key, Buffer.from('b'), 'image/webp');
    }

    await h.media.remove(principal(OWNER), one.id);

    expect(h.store.rows).toHaveLength(0);
    expect(h.store.reports).toHaveLength(0);
    expect(h.storage.objects.size).toBe(0);
    expect(h.bus.published.at(-1)?.payload).toMatchObject({ action: 'deleted' });
  });

  it('refuses someone who may not manage the entity', async () => {
    const h = harness();
    const one = item();
    h.store.rows.push(one);

    await expect(h.media.remove(principal(STRANGER), one.id)).rejects.toMatchObject({
      name: 'MediaForbiddenError',
    });
    expect(h.store.rows).toHaveLength(1);
  });
});

describe('contributors (P50 · EVT-9 event albums)', () => {
  const albumItem = (uploadedBy: string) =>
    item({ ownerType: 'event', ownerId: EVENT_ID, uploadedBy });

  it('lets a contributor change and delete what they added, and nothing else', async () => {
    const h = harness();
    const mine = albumItem(ATTENDEE);
    const theirs = albumItem(OTHER_ATTENDEE);
    h.store.rows.push(mine, theirs);

    await h.media.update(principal(ATTENDEE), mine.id, { caption: 'the winning loaf' });
    await expect(
      h.media.update(principal(ATTENDEE), theirs.id, { caption: 'x' }),
    ).rejects.toMatchObject({
      name: 'MediaForbiddenError',
    });
    await expect(h.media.remove(principal(ATTENDEE), theirs.id)).rejects.toMatchObject({
      name: 'MediaForbiddenError',
    });
    await h.media.remove(principal(ATTENDEE), mine.id);
    expect(h.store.rows.map((row) => row.id)).toEqual([theirs.id]);
  });

  it('keeps reordering and moderating other people’s uploads for the manager', async () => {
    const h = harness();
    const a = albumItem(ATTENDEE);
    const b = albumItem(OTHER_ATTENDEE);
    h.store.rows.push(a, b);

    await expect(
      h.media.reorder(principal(ATTENDEE), 'event', EVENT_ID, [b.id, a.id]),
    ).rejects.toMatchObject({ name: 'MediaForbiddenError' });
    await h.media.remove(principal(EVENT_ORGANIZER), b.id);
    expect(h.store.rows.map((row) => row.id)).toEqual([a.id]);
  });

  it('answers canContribute as manage-or-contribute, and denies an owner with no such hook', async () => {
    const owners = new MediaOwnerRegistry();
    owners.register({
      ownerType: 'event',
      canManage: async (viewer) => viewer.id === EVENT_ORGANIZER,
      isVisible: async () => true,
      canContribute: async (viewer) => {
        if (viewer.id === STRANGER) throw new Error('the event module is unwell');
        return viewer.id === ATTENDEE;
      },
    });
    owners.register({
      ownerType: 'business',
      canManage: async () => false,
      isVisible: async () => true,
    });

    expect(await owners.canContribute('event', EVENT_ID, principal(EVENT_ORGANIZER))).toBe(true);
    expect(await owners.canContribute('event', EVENT_ID, principal(ATTENDEE))).toBe(true);
    expect(await owners.canContribute('event', EVENT_ID, principal(OTHER_ATTENDEE))).toBe(false);
    // A contributor that throws denies.
    expect(await owners.canContribute('event', EVENT_ID, principal(STRANGER))).toBe(false);
    expect(await owners.canContribute('business', OWNER, principal(ATTENDEE))).toBe(false);
    expect(await owners.canContribute('product', OWNER, principal(ATTENDEE))).toBe(false);
  });
});
