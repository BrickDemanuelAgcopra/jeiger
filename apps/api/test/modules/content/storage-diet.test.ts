/* oxlint-disable no-await-in-loop -- staging a row's objects in order; parallel
   in-memory writes buy nothing. */
/**
 * TASK-117f's backfill (`MediaStorageDiet`): rows stored before the storage
 * diet are brought to its shape, a second run finds nothing, and a dry run
 * writes nothing.
 */

import { describe, expect, it } from 'vitest';
import type { MediaVariants } from '@jeiger/contracts';

import type { MediaRow } from '../../../src/modules/content/media/entities/media.entity.js';
import { MediaStorageDiet } from '../../../src/modules/content/media/storage-diet.js';
import { FakeMediaStore, FakeStorage } from './support/fakes.js';

const OWNER = '11111111-2222-4333-8444-555555555555';

function imageVariants(id: string): MediaVariants {
  const at = (name: 'thumb' | 'large', width: number) => ({
    name,
    key: `media/business/${OWNER}/${id}/${name}.webp`,
    contentType: 'image/webp',
    bytes: width,
    width,
    height: width,
  });
  return { thumb: at('thumb', 320), large: at('large', 2_048) };
}

function row(id: string, overrides: Partial<MediaRow> = {}): MediaRow {
  return {
    id,
    ownerType: 'business',
    ownerId: OWNER,
    kind: 'image',
    status: 'approved',
    sensitive: false,
    perceptualHash: null,
    variants: imageVariants(id),
    caption: null,
    label: null,
    beforeAfter: null,
    position: 0,
    moderation: null,
    originalKey: `media/business/${OWNER}/${id}/original.jpg`,
    originalMime: 'image/jpeg',
    contentHash: 'c'.repeat(64),
    byteSize: 3_000,
    width: 2_048,
    height: 2_048,
    durationSeconds: null,
    viewCount: 0,
    published: false,
    uploadedBy: OWNER,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as MediaRow;
}

/** A row as the pre-TASK-117f pipeline left it: the upload, and both buckets once published. */
async function oldShape(storage: FakeStorage, item: MediaRow): Promise<void> {
  await storage.putObject('private', item.originalKey, Buffer.alloc(3_000), item.originalMime);
  for (const variant of Object.values(item.variants)) {
    await storage.putObject(
      'private',
      variant.key,
      Buffer.alloc(variant.bytes),
      variant.contentType,
    );
    if (item.published) {
      await storage.putObject(
        'public',
        variant.key,
        Buffer.alloc(variant.bytes),
        variant.contentType,
      );
    }
  }
}

function harness() {
  const store = new FakeMediaStore();
  const storage = new FakeStorage();
  const diet = new MediaStorageDiet({
    store: store as never,
    storage: storage as never,
  });
  return { store, storage, diet };
}

describe('the storage diet backfill', () => {
  it('drops uploads and second copies, repoints original_key, and is re-runnable', async () => {
    const h = harness();
    const published = row('a0000000-0000-4000-8000-000000000001', { published: true });
    const pending = row('a0000000-0000-4000-8000-000000000002', { status: 'pending' });
    for (const item of [published, pending]) {
      h.store.rows.push(item);
      await oldShape(h.storage, item);
    }

    const first = await h.diet.run({ write: true, movesVariants: true });

    expect(first).toMatchObject({
      rows: 2,
      originalsRemoved: 2,
      originalBytes: 6_000,
      repointed: 2,
      duplicatesRemoved: 2,
      duplicateBytes: 320 + 2_048,
      restored: 0,
      missing: [],
      skipped: [],
    });
    // The published row lives in the public bucket alone, the pending one in
    // the private bucket alone, and neither keeps its upload.
    expect(h.storage.keysIn('public')).toEqual(
      Object.values(published.variants)
        .map((v) => v.key)
        .toSorted(),
    );
    expect(h.storage.keysIn('private')).toEqual(
      Object.values(pending.variants)
        .map((v) => v.key)
        .toSorted(),
    );
    expect(published.originalKey).toBe(published.variants.large!.key);
    expect(pending.originalKey).toBe(pending.variants.large!.key);

    const second = await h.diet.run({ write: true, movesVariants: true });
    expect(second).toMatchObject({
      rows: 2,
      originalsRemoved: 0,
      repointed: 0,
      duplicatesRemoved: 0,
      restored: 0,
    });
  });

  it('writes nothing on a dry run, and reports what a real one would remove', async () => {
    const h = harness();
    const item = row('a0000000-0000-4000-8000-000000000003', { published: true });
    h.store.rows.push(item);
    await oldShape(h.storage, item);
    const before = [...h.storage.objects.keys()].toSorted();
    const key = item.originalKey;

    const report = await h.diet.run({ write: false, movesVariants: true });

    expect(report).toMatchObject({ originalsRemoved: 1, repointed: 1, duplicatesRemoved: 2 });
    expect([...h.storage.objects.keys()].toSorted()).toEqual(before);
    expect(item.originalKey).toBe(key);
  });

  it('copies a variant home before dropping its other copy, and keeps an upload it cannot replace', async () => {
    const h = harness();
    // Published, but its public copy of `large` is missing: the sweep copies it
    // up first, so the evidence exists before the upload goes.
    const item = row('a0000000-0000-4000-8000-000000000004', { published: true });
    h.store.rows.push(item);
    await oldShape(h.storage, item);
    await h.storage.deleteObject('public', item.variants.large!.key);
    // A video still waiting for its transcode: no variant, so its upload stays.
    const video = row('a0000000-0000-4000-8000-000000000005', {
      kind: 'video',
      status: 'pending',
      variants: {},
      originalKey: `media/business/${OWNER}/a0000000-0000-4000-8000-000000000005/original.mp4`,
    });
    h.store.rows.push(video);
    await h.storage.putObject('private', video.originalKey, Buffer.alloc(10), 'video/mp4');

    const report = await h.diet.run({ write: true, movesVariants: true });

    expect(report.restored).toBe(1);
    expect(h.storage.keysIn('public')).toContain(item.variants.large!.key);
    expect(h.storage.keysIn('private')).toEqual([video.originalKey]);
    expect(video.originalKey).toMatch(/original\.mp4$/u);
  });

  it('reports a variant found in neither bucket and keeps the upload that would replace it', async () => {
    const h = harness();
    const item = row('a0000000-0000-4000-8000-000000000006');
    h.store.rows.push(item);
    await oldShape(h.storage, item);
    await h.storage.deleteObject('private', item.variants.large!.key);

    const report = await h.diet.run({ write: true, movesVariants: true });

    expect(report.missing).toEqual([item.variants.large!.key]);
    expect(h.storage.keysIn('private')).toContain(item.originalKey);
  });

  it('keeps a published item’s private copies while the move is off, and still drops its upload', async () => {
    // Prod review of PR #93, B1: a pod from before TASK-117f reads the private
    // copies and unpublishes by deleting the public ones.
    const h = harness();
    const item = row('a0000000-0000-4000-8000-000000000008', { published: true });
    h.store.rows.push(item);
    await oldShape(h.storage, item);
    const variantKeys = Object.values(item.variants)
      .map((v) => v.key)
      .toSorted();

    const report = await h.diet.run({ write: true, movesVariants: false });

    expect(report).toMatchObject({ originalsRemoved: 1, duplicatesRemoved: 0, keptForRollback: 2 });
    expect(h.storage.keysIn('private')).toEqual(variantKeys);
    expect(h.storage.keysIn('public')).toEqual(variantKeys);
    expect(item.originalKey).toBe(item.variants.large!.key);
  });

  it('skips a row whose original_key changed under the sweep, and keeps its upload', async () => {
    const h = harness();
    const item = row('a0000000-0000-4000-8000-000000000009');
    h.store.rows.push(item);
    await oldShape(h.storage, item);
    const upload = item.originalKey;
    // Another writer repoints the row between the listing and the upload step.
    const byId = h.store.byId.bind(h.store);
    h.store.byId = async (id) => {
      const current = await byId(id);
      return current === null ? null : { ...current, originalKey: 'elsewhere' };
    };

    const report = await h.diet.run({ write: true, movesVariants: true });

    expect(report.skipped).toEqual([item.id]);
    expect(h.storage.keysIn('private')).toContain(upload);
  });

  it('skips a row whose published changed under the sweep', async () => {
    const h = harness();
    const item = row('a0000000-0000-4000-8000-000000000007', { published: true });
    h.store.rows.push(item);
    await oldShape(h.storage, item);
    // A moderator's unpublish lands between the listing and the first delete.
    const listPrefix = h.storage.listPrefix.bind(h.storage);
    let calls = 0;
    h.storage.listPrefix = async (kind, prefix) => {
      calls += 1;
      if (calls === 2) item.published = false;
      return listPrefix(kind, prefix);
    };

    const report = await h.diet.run({ write: true, movesVariants: true });

    expect(report.skipped).toEqual([item.id]);
    expect(h.storage.keysIn('private')).toContain(item.variants.thumb!.key);
  });
});
