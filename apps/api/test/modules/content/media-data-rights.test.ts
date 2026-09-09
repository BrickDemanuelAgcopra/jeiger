/* oxlint-disable no-await-in-loop -- the loops here stage or sweep one item's
   objects in order; parallelising a handful of in-memory fake writes buys
   nothing and makes an ordering assertion meaningless. */
/**
 * `AUTH-6` for media: what an erasure removes and what an export carries.
 *
 * Media is the first data-rights contributor whose erasure has to reach
 * **object storage**, which is the property these tests exist for: a `media`
 * row names five or six objects, and deleting the row without them leaves a
 * person's photos in a bucket with nothing left that knows they are there.
 */

import { describe, expect, it } from 'vitest';

import { DataRightsRegistry } from '../../../src/infra/data-rights/data-rights.registry.js';
import type { StorageService } from '../../../src/infra/storage/storage.service.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import type { MediaRow } from '../../../src/modules/content/media/entities/media.entity.js';
import { MediaDataRightsContributor } from '../../../src/modules/content/media/media-data-rights.contributor.js';
import type { MediaStore } from '../../../src/modules/content/media/media.store.js';
import { MediaPublicationService } from '../../../src/modules/content/media/publication.service.js';
import { FakeConfig } from '../identity/support/fakes.js';
import { FakeMediaStore, FakeStorage } from './support/fakes.js';

const USER = '11111111-2222-4333-8444-555555555555';
const OTHER = '22222222-2222-4333-8444-555555555555';
const BUSINESS = '33333333-2222-4333-8444-555555555555';

let counter = 0;
function item(overrides: Partial<MediaRow>): MediaRow {
  counter += 1;
  const id = `88888888-2222-4333-8444-00000000000${counter % 10}`;
  const owner = overrides.ownerId ?? USER;
  return {
    id,
    ownerType: 'profile',
    ownerId: owner,
    kind: 'image',
    status: 'approved',
    variants: {
      thumb: {
        name: 'thumb',
        key: `media/profile/${owner}/${id}/thumb.webp`,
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
    originalKey: `media/profile/${owner}/${id}/original.png`,
    originalMime: 'image/png',
    contentHash: `${id}-hash`,
    byteSize: 100,
    width: 800,
    height: 600,
    durationSeconds: null,
    viewCount: 0,
    published: false,
    uploadedBy: USER,
    createdAt: new Date('2026-03-01T00:00:00.000Z'),
    updatedAt: new Date('2026-03-01T00:00:00.000Z'),
    ...overrides,
  } as MediaRow;
}

function harness(): {
  contributor: MediaDataRightsContributor;
  registry: DataRightsRegistry;
  store: FakeMediaStore;
  storage: FakeStorage;
} {
  const store = new FakeMediaStore();
  const storage = new FakeStorage();
  const registry = new DataRightsRegistry();
  const publication = new MediaPublicationService(
    storage as unknown as StorageService,
    new FakeConfig() as unknown as ConfigStore,
  );
  return {
    contributor: new MediaDataRightsContributor(
      store as unknown as MediaStore,
      publication,
      registry,
    ),
    registry,
    store,
    storage,
  };
}

/** Puts every object a row names into the private bucket. */
async function stage(storage: FakeStorage, row: MediaRow): Promise<void> {
  for (const key of [...Object.values(row.variants).map((v) => v.key), row.originalKey]) {
    await storage.putObject('private', key, Buffer.from('b'), 'image/webp');
  }
}

describe('registration', () => {
  it('registers itself, so no other module has to know this table exists', () => {
    const h = harness();
    h.contributor.onModuleInit();

    expect(h.registry.registered()).toContain('media');
  });
});

describe('erasure', () => {
  it('removes the person’s own album, its objects and its reports', async () => {
    const h = harness();
    h.contributor.onModuleInit();
    const mine = item({ ownerId: USER });
    h.store.rows.push(mine);
    h.store.reports.push({
      mediaId: mine.id,
      reporterId: OTHER,
      reason: 'spam',
      createdAt: new Date(),
    });
    await stage(h.storage, mine);

    const [result] = await h.registry.eraseAll(USER);

    expect(h.store.rows).toHaveLength(0);
    expect(h.store.reports).toHaveLength(0);
    expect(h.storage.objects.size).toBe(0);
    expect(result).toMatchObject({ name: 'media', ok: true });
    expect(result?.removed['media']).toBe(1);
    // Two per row — one variant plus the original — and the receipt says so.
    expect(result?.removed['objects']).toBe(2);
  });

  it('removes what they uploaded elsewhere, because uploaded_by is a personal id', async () => {
    const h = harness();
    h.contributor.onModuleInit();
    // A photo on a business page they manage: owned by the business, uploaded
    // by them. `uploaded_by` is not nullable, so the row cannot be kept
    // anonymously.
    const theirs = item({ ownerType: 'business', ownerId: BUSINESS, uploadedBy: USER });
    h.store.rows.push(theirs);
    await stage(h.storage, theirs);

    await h.registry.eraseAll(USER);

    expect(h.store.rows).toHaveLength(0);
    expect(h.storage.objects.size).toBe(0);
  });

  it('removes the reports they filed, which record who complained about what', async () => {
    const h = harness();
    h.contributor.onModuleInit();
    const someoneElses = item({ ownerId: OTHER, uploadedBy: OTHER });
    h.store.rows.push(someoneElses);
    h.store.reports.push({
      mediaId: someoneElses.id,
      reporterId: USER,
      reason: 'nudity',
      createdAt: new Date(),
    });

    const [result] = await h.registry.eraseAll(USER);

    expect(h.store.reports).toHaveLength(0);
    // …but not the photo they reported: that belongs to someone else.
    expect(h.store.rows).toHaveLength(1);
    expect(result?.removed['media_reports']).toBe(1);
  });

  it('leaves other people’s media alone', async () => {
    const h = harness();
    h.contributor.onModuleInit();
    const theirs = item({ ownerId: OTHER, uploadedBy: OTHER });
    h.store.rows.push(theirs);
    await stage(h.storage, theirs);

    await h.registry.eraseAll(USER);

    expect(h.store.rows).toEqual([theirs]);
    expect(h.storage.objects.size).toBe(2);
  });

  it('is idempotent, which is what a redelivered erasure job needs', async () => {
    const h = harness();
    h.contributor.onModuleInit();
    h.store.rows.push(item({ ownerId: USER }));

    await h.registry.eraseAll(USER);
    await expect(h.registry.eraseAll(USER)).resolves.toBeDefined();
  });
});

describe('export', () => {
  it('carries metadata and object keys, not the files themselves', async () => {
    const h = harness();
    h.contributor.onModuleInit();
    const mine = item({ ownerId: USER, caption: 'On the pier' });
    h.store.rows.push(mine);
    h.store.reports.push({ mediaId: 'x', reporterId: USER, reason: 'spam', createdAt: new Date() });

    const [section] = await h.registry.exportAll(USER);
    const exported = section?.data as { uploaded: unknown[]; reportsFiled: unknown[] };

    expect(section).toMatchObject({ name: 'media', ok: true });
    expect(exported.uploaded).toHaveLength(1);
    expect(exported.uploaded[0]).toMatchObject({
      id: mine.id,
      caption: 'On the pier',
      // A JSON export with half a gigabyte of photos in it is undeliverable,
      // and the person already has the pictures.
      objectKeys: [mine.originalKey, mine.variants.thumb!.key],
    });
    expect(exported.reportsFiled).toHaveLength(1);
  });

  it('answers with empty lists for an account that uploaded nothing', async () => {
    const h = harness();
    h.contributor.onModuleInit();

    const [section] = await h.registry.exportAll(USER);

    expect(section?.data).toEqual({ uploaded: [], reportsFiled: [] });
  });
});
