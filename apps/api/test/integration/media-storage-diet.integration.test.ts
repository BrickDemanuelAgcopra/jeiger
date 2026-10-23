/* oxlint-disable no-await-in-loop -- objects are read back one at a time, in
   order; the suite is about what is stored, not how fast it is read. */
/**
 * TASK-117f against a real MinIO, real `sharp` and the real publication path
 * (`MED-1`, `AUTH-6`): each photo is stored once, small.
 *
 * The acceptance in `Pending_Tasks.md`, one test each:
 *
 *  - the bytes stored per photo, in both buckets, are within 5% of its
 *    variants' total (before TASK-117f they were ~6.8×: the upload, the
 *    variants, and a public copy of them);
 *  - no object anywhere carries EXIF, so no GPS position;
 *  - unpublish and republish round-trip, with a signed URL and then an
 *    unsigned public one that both answer 200;
 *  - erasure leaves no object in either bucket;
 *  - the backfill brings a row stored the old way to the same shape, and a
 *    second run finds nothing.
 *
 * The suite's own two buckets on the shared MinIO, because the public one is
 * given an anonymous `s3:GetObject` policy on `media/*` (TASK-117e's shape),
 * which must not leak into another suite.
 */

import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

import { CreateBucketCommand, PutBucketPolicyCommand } from '@aws-sdk/client-s3';
import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';

import type { EnvService } from '../../src/env/env.service.js';
import type { EventBusPublisher } from '../../src/infra/event-bus/event-bus.publisher.js';
import type { QueueService } from '../../src/infra/queue/queue.service.js';
import { StorageService } from '../../src/infra/storage/storage.service.js';
import type { ConfigStore } from '../../src/modules/config/config-store.service.js';
import type { MediaRow } from '../../src/modules/content/media/entities/media.entity.js';
import { MediaEvents } from '../../src/modules/content/media/media.events.js';
import { MediaService } from '../../src/modules/content/media/media.service.js';
import type { MediaStore } from '../../src/modules/content/media/media.store.js';
import type { ModerationOutcome } from '../../src/modules/content/media/media.types.js';
import { MediaOwnerRegistry } from '../../src/modules/content/media/owners/media-owner.registry.js';
import { MediaPublicationService } from '../../src/modules/content/media/publication.service.js';
import { MediaStorageDiet } from '../../src/modules/content/media/storage-diet.js';
import { originalKey } from '../../src/modules/content/media/storage-keys.js';
import type { Principal } from '../../src/modules/identity/identity.types.js';
import { FakeConfig } from '../modules/identity/support/fakes.js';
import { FakeEventBus, FakeMediaStore, FakeQueue } from '../modules/content/support/fakes.js';

const suffix = randomUUID().slice(0, 8);
const PRIVATE_BUCKET = `diet-private-${suffix}`;
const PUBLIC_BUCKET = `diet-public-${suffix}`;
const BUSINESS = randomUUID();
const MODERATOR = randomUUID();

const PRINCIPAL = {
  id: randomUUID(),
  userType: 'business',
  status: 'active',
  emailVerified: true,
  phoneVerified: true,
  sessionId: randomUUID(),
  roles: [],
  impersonatedBy: null,
} as unknown as Principal;

function env(): EnvService {
  const values: Record<string, string | boolean> = {
    S3_ENDPOINT: process.env['S3_ENDPOINT'] ?? '',
    S3_REGION: process.env['S3_REGION'] ?? 'us-east-1',
    S3_ACCESS_KEY_ID: process.env['S3_ACCESS_KEY_ID'] ?? '',
    S3_SECRET_ACCESS_KEY: process.env['S3_SECRET_ACCESS_KEY'] ?? '',
    S3_FORCE_PATH_STYLE: true,
    S3_BUCKET_PRIVATE: PRIVATE_BUCKET,
    S3_BUCKET_PUBLIC: PUBLIC_BUCKET,
    CDN_BASE_URL: `${process.env['S3_ENDPOINT'] ?? ''}/${PUBLIC_BUCKET}`,
  };
  return {
    get: (key: string) => {
      const value = values[key];
      if (value === undefined) throw new Error(`no ${key}`);
      return value;
    },
  } as unknown as EnvService;
}

let storage: StorageService;
let store: FakeMediaStore;
let media: MediaService;
let scratch: string;

beforeAll(async () => {
  storage = new StorageService(env());
  for (const bucket of [PRIVATE_BUCKET, PUBLIC_BUCKET]) {
    await storage.client.send(new CreateBucketCommand({ Bucket: bucket }));
  }
  await storage.client.send(
    new PutBucketPolicyCommand({
      Bucket: PUBLIC_BUCKET,
      Policy: JSON.stringify({
        Version: '2012-10-17',
        Statement: [
          {
            Effect: 'Allow',
            Principal: { AWS: ['*'] },
            Action: ['s3:GetObject'],
            Resource: [`arn:aws:s3:::${PUBLIC_BUCKET}/media/*`],
          },
        ],
      }),
    }),
  );

  // The contract step (prod review of PR #93, B1): this suite is about the
  // shape once the move is on. Off, the shipped default, is in the unit tests.
  const config = new FakeConfig().set('media.publish_moves_variants', true);
  const owners = new MediaOwnerRegistry();
  owners.register({
    ownerType: 'business',
    canManage: async (_principal, ownerId) => ownerId === BUSINESS,
    isVisible: async () => true,
  });
  store = new FakeMediaStore();
  media = new MediaService(
    store as unknown as MediaStore,
    owners,
    storage,
    new MediaPublicationService(storage, config as unknown as ConfigStore),
    config as unknown as ConfigStore,
    new FakeQueue() as unknown as QueueService,
    new MediaEvents(new FakeEventBus() as unknown as EventBusPublisher),
    {
      name: 'test-approve',
      run: async (): Promise<ModerationOutcome> => ({ status: 'approved', signals: [] }),
    },
  );
  scratch = await mkdtemp(join(tmpdir(), 'jeiger-diet-'));
});

/** A camera-sized JPEG with texture (so it compresses like a photo) and a GPS position. */
async function photo(seed: number): Promise<Buffer> {
  const width = 3_024;
  const height = 2_016;
  const pixels = Buffer.alloc(width * height * 3);
  let state = seed;
  for (let index = 0; index < pixels.length; index += 1) {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    const x = (index / 3) % width;
    pixels[index] = (x / width) * 160 + (state % 64);
  }
  return sharp(pixels, { raw: { width, height, channels: 3 } })
    .withExifMerge({
      IFD0: { Make: 'TestCam' },
      IFD3: {
        GPSLatitudeRef: 'N',
        GPSLatitude: '40/1 44/1 0/1',
        GPSLongitudeRef: 'W',
        GPSLongitude: '73/1 59/1 0/1',
      },
    })
    .jpeg({ quality: 92 })
    .toBuffer();
}

async function upload(seed: number): Promise<{ row: MediaRow; uploaded: Buffer }> {
  const uploaded = await photo(seed);
  const path = join(scratch, `${String(seed)}.jpg`);
  await writeFile(path, uploaded);
  const row = await media.ingest(
    PRINCIPAL,
    { ownerType: 'business', ownerId: BUSINESS },
    { path, size: uploaded.length },
  );
  return { row, uploaded };
}

const prefixOf = (row: MediaRow) => `media/business/${BUSINESS}/${row.id}/`;

async function stored(row: MediaRow) {
  const [inPrivate, inPublic] = await Promise.all([
    storage.listPrefix('private', prefixOf(row)),
    storage.listPrefix('public', prefixOf(row)),
  ]);
  return { private: inPrivate, public: inPublic };
}

const totalOf = (objects: { sizeBytes: number }[]) =>
  objects.reduce((sum, object) => sum + object.sizeBytes, 0);

describe('the storage diet on a real MinIO (TASK-117f)', () => {
  it('stores a published photo once: in the public bucket, within 5% of its variants', async () => {
    const { row, uploaded } = await upload(1);
    expect(row).toMatchObject({ status: 'approved', published: true });

    const objects = await stored(row);
    const variantsTotal = Object.values(row.variants).reduce((sum, v) => sum + v.bytes, 0);

    expect(objects.private).toEqual([]);
    expect(objects.public.map((o) => o.key).toSorted()).toEqual(
      Object.values(row.variants)
        .map((v) => v.key)
        .toSorted(),
    );
    expect(totalOf(objects.public)).toBeLessThanOrEqual(variantsTotal * 1.05);
    expect(row.originalKey).toBe(row.variants.large?.key);
    // Recorded for docs/tasks/completed/TASK-117f.md: what this photo would have cost before.
    console.log(
      `storage diet: upload ${String(uploaded.length)} B, variants ${String(variantsTotal)} B, stored ${String(totalOf(objects.public))} B (was ${String(uploaded.length + 2 * variantsTotal)} B)`,
    );
  });

  it('keeps no object that carries EXIF, so no GPS position, in either bucket', async () => {
    const { row, uploaded } = await upload(2);
    expect((await sharp(uploaded).metadata()).exif).toBeDefined();

    const objects = await stored(row);
    const all = [
      ...objects.private.map((o) => ['private', o.key] as const),
      ...objects.public.map((o) => ['public', o.key] as const),
    ];
    expect(all.length).toBeGreaterThan(0);
    for (const [bucket, key] of all) {
      const body = await storage.getObject(bucket, key, 10_000_000);
      const metadata = await sharp(body).metadata();
      expect(metadata.exif, key).toBeUndefined();
      expect(body.includes(Buffer.from('TestCam')), key).toBe(false);
    }
  });

  it('round-trips unpublish and republish, with a signed and then a public URL that answer 200', async () => {
    const { row } = await upload(3);
    const key = row.variants.medium!.key;

    await media.decide(row.id, 'rejected', MODERATOR, 'Checking an appeal.');
    let objects = await stored(row);
    expect(objects.public).toEqual([]);
    expect(objects.private.map((o) => o.key)).toContain(key);
    const signed = await fetch(await storage.signedGetUrl('private', key, 60));
    expect(signed.status).toBe(200);
    expect(signed.headers.get('content-type')).toBe('image/webp');

    await media.decide(row.id, 'approved', MODERATOR, 'Upheld.');
    objects = await stored(row);
    expect(objects.private).toEqual([]);
    // Unsigned, as Cloudflare in front of TASK-117e's origin would fetch it.
    const open = await fetch(storage.publicUrl(key));
    expect(open.status).toBe(200);
    expect(Buffer.from(await open.arrayBuffer()).length).toBe(row.variants.medium!.bytes);
  });

  it('leaves no object in either bucket after an erasure', async () => {
    const { row } = await upload(4);
    await media.decide(row.id, 'rejected', MODERATOR, undefined);
    await media.decide(row.id, 'approved', MODERATOR, undefined);

    await media.deleteRowAndObjects(store.rows.find((r) => r.id === row.id)!);

    expect(await stored(row)).toEqual({ private: [], public: [] });
  });

  it('brings a row stored the old way to the same shape, and a second run finds nothing', async () => {
    const { row } = await upload(5);
    // What the pre-TASK-117f pipeline left: the upload with its EXIF, and the
    // variants in both buckets.
    const upload5 = originalKey('business', BUSINESS, row.id, 'jpg');
    await storage.putObject('private', upload5, await photo(5), 'image/jpeg');
    for (const variant of Object.values(row.variants)) {
      await storage.copyObject(
        { kind: 'public', key: variant.key },
        { kind: 'private', key: variant.key },
        variant.contentType,
      );
    }
    const old = store.rows.find((r) => r.id === row.id)!;
    old.originalKey = upload5;
    const before = await stored(row);
    expect(before.private).toHaveLength(Object.keys(row.variants).length + 1);

    const diet = new MediaStorageDiet({ store: store as never, storage });
    const first = await diet.run({ write: true, movesVariants: true });

    expect(first.originalsRemoved).toBe(1);
    expect(first.duplicatesRemoved).toBe(Object.keys(row.variants).length);
    expect(first.missing).toEqual([]);
    expect((await stored(row)).private).toEqual([]);
    expect(old.originalKey).toBe(row.variants.large?.key);

    const second = await diet.run({ write: true, movesVariants: true });
    expect(second).toMatchObject({ originalsRemoved: 0, duplicatesRemoved: 0, repointed: 0 });
  });
});
