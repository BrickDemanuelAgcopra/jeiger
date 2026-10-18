/* oxlint-disable no-await-in-loop -- the loops here stage or sweep one item's
   objects in order; parallelising a handful of in-memory fake writes buys
   nothing and makes an ordering assertion meaningless. */
/**
 * Delivery: signed URLs, their expiry, and the private→public promotion.
 *
 * The P17 acceptance criterion here is **"signed URL expires"**, and it is
 * asserted twice over, because a TTL that is only enforced in one of the two
 * places is not enforced:
 *
 *  - the *product* rule, `media.signed_url_ttl_seconds`, is what is asked for;
 *  - `MAX_SIGNED_URL_TTL_SECONDS` in `StorageService` is the ceiling no caller
 *    may exceed, and it is asserted against the real presigner rather than a
 *    fake, because a bound that only exists in a mock bounds nothing.
 *
 * The other property is the one that makes the whole public/private split
 * meaningful: **an item that is not published has no CDN URL at all.**
 */

import { describe, expect, it } from 'vitest';

import {
  MAX_SIGNED_URL_TTL_SECONDS,
  StorageService,
} from '../../../src/infra/storage/storage.service.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import type { MediaRow } from '../../../src/modules/content/media/entities/media.entity.js';
import { MediaPublicationService } from '../../../src/modules/content/media/publication.service.js';
import { FakeConfig } from '../identity/support/fakes.js';
import { FakeStorage } from './support/fakes.js';

/**
 * The real `StorageService` over a stub environment — the arrangement
 * `test/infra/storage.test.ts` uses. The S3 *client* is real, deliberately:
 * presigning is local computation, so the two tests below exercise the actual
 * signer rather than a mock's idea of one.
 */
const ENV = {
  S3_BUCKET_PRIVATE: 'private-bucket',
  S3_BUCKET_PUBLIC: 'public-bucket',
  CDN_BASE_URL: 'https://cdn.example/',
  S3_ENDPOINT: 'http://localhost:9000',
  S3_REGION: 'us-east-1',
  S3_ACCESS_KEY_ID: 'k',
  S3_SECRET_ACCESS_KEY: 's',
  S3_FORCE_PATH_STYLE: true,
} as const;

const realStorage = (): StorageService =>
  new StorageService({ get: (key: string) => (ENV as Record<string, unknown>)[key] } as never);

const MEDIA_ID = '33333333-2222-4333-8444-555555555555';
const OWNER = '11111111-2222-4333-8444-555555555555';

function row(overrides: Partial<MediaRow> = {}): MediaRow {
  return {
    id: MEDIA_ID,
    ownerType: 'business',
    ownerId: OWNER,
    kind: 'image',
    status: 'approved',
    variants: {
      thumb: {
        name: 'thumb',
        key: `media/business/${OWNER}/${MEDIA_ID}/thumb.webp`,
        contentType: 'image/webp',
        bytes: 1_024,
        width: 320,
        height: 240,
      },
      large: {
        name: 'large',
        key: `media/business/${OWNER}/${MEDIA_ID}/large.webp`,
        contentType: 'image/webp',
        bytes: 40_960,
        width: 2_048,
        height: 1_536,
      },
    },
    caption: null,
    label: null,
    beforeAfter: null,
    position: 0,
    moderation: null,
    originalKey: `media/business/${OWNER}/${MEDIA_ID}/original.png`,
    originalMime: 'image/png',
    contentHash: 'a'.repeat(64),
    byteSize: 51_200,
    width: 2_048,
    height: 1_536,
    durationSeconds: null,
    viewCount: 0,
    published: false,
    uploadedBy: OWNER,
    createdAt: new Date('2026-09-01T00:00:00.000Z'),
    updatedAt: new Date('2026-09-01T00:00:00.000Z'),
    ...overrides,
  } as MediaRow;
}

function service(config = new FakeConfig()): {
  publication: MediaPublicationService;
  storage: FakeStorage;
  config: FakeConfig;
} {
  const storage = new FakeStorage();
  return {
    publication: new MediaPublicationService(
      storage as unknown as StorageService,
      config as unknown as ConfigStore,
    ),
    storage,
    config,
  };
}

describe('a signed URL', () => {
  it('is issued for the configured TTL and says when it expires', async () => {
    const { publication, storage, config } = service();
    config.set('media.signed_url_ttl_seconds', 120);

    const links = await publication.linksFor(row());

    expect(storage.signed.map((entry) => entry.ttl)).toEqual([120, 120]);
    for (const link of Object.values(links)) {
      expect(link.signedUrl).toContain('X-Amz-Expires=120');
      expect(link.url).toBeUndefined();
      const remaining = new Date(link.expiresAt!).getTime() - Date.now();
      expect(remaining).toBeGreaterThan(0);
      expect(remaining).toBeLessThanOrEqual(120_000);
    }
  });

  it('cannot outlive the storage ceiling, whatever it is asked for', async () => {
    // Against the real presigner, not a fake: a bound that exists only in a
    // mock bounds nothing. `media.signed_url_ttl_seconds` is schema-capped at
    // 3600, and `StorageService` clamps independently — this asserts the clamp.
    const url = await realStorage().signedGetUrl('private', 'media/profile/x/y/thumb.webp', 86_400);

    expect(Number(new URL(url).searchParams.get('X-Amz-Expires'))).toBe(MAX_SIGNED_URL_TTL_SECONDS);
  });

  it('is a signed GET against the private bucket', async () => {
    const url = new URL(
      await realStorage().signedGetUrl('private', 'media/profile/x/y/thumb.webp'),
    );

    expect(url.pathname).toContain(ENV.S3_BUCKET_PRIVATE);
    expect(url.pathname).not.toContain(ENV.S3_BUCKET_PUBLIC);
    // A real signature, over a real credential scope: the URL is a bearer
    // token for one object, which is why the expiry above matters.
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/u);
    expect(url.searchParams.get('X-Amz-Credential')).toContain(ENV.S3_REGION);
  });
});

describe('publication', () => {
  it('copies every variant under the same key, so the CDN URL is derivable', async () => {
    const { publication, storage } = service();
    const item = row();
    for (const variant of Object.values(item.variants)) {
      await storage.putObject('private', variant.key, Buffer.from('bytes'), variant.contentType);
    }

    await publication.publish(item);

    expect(storage.keysIn('public')).toEqual(storage.keysIn('private'));
  });

  it('gives a published item CDN URLs and no signed ones', async () => {
    const { publication, storage } = service();

    const links = await publication.linksFor(row({ published: true }));

    for (const link of Object.values(links)) {
      expect(link.url).toMatch(/^https:\/\/cdn\.example\//u);
      expect(link.signedUrl).toBeUndefined();
    }
    expect(storage.signed).toEqual([]);
  });

  it('follows media.public_owner_types, so profile media is never on the CDN', async () => {
    const { publication } = service();

    // The catalogued default: business, product, group, event, review — and
    // deliberately not profile, whose privacy P18 owns.
    expect(await publication.isPublicOwnerType('business')).toBe(true);
    expect(await publication.isPublicOwnerType('profile')).toBe(false);
  });

  it('removes public copies again when an approval is reversed', async () => {
    const { publication, storage } = service();
    const item = row({ published: true });
    for (const variant of Object.values(item.variants)) {
      await storage.putObject('private', variant.key, Buffer.from('b'), variant.contentType);
      await storage.putObject('public', variant.key, Buffer.from('b'), variant.contentType);
    }

    await publication.unpublish(item);

    expect(storage.keysIn('public')).toEqual([]);
    // The private copies stay: they are what an appeal argues about.
    expect(storage.keysIn('private')).toHaveLength(2);
  });
});

describe('the move (TASK-117f)', () => {
  it('drops the private copies once published, and restores them on the way back', async () => {
    const { publication, storage } = service();
    const item = row();
    for (const variant of Object.values(item.variants)) {
      await storage.putObject(
        'private',
        variant.key,
        Buffer.from(variant.name),
        variant.contentType,
      );
    }
    const keys = Object.values(item.variants)
      .map((v) => v.key)
      .toSorted();

    await publication.publish(item);
    await publication.dropPrivateCopies({ ...item, published: true });
    expect(storage.keysIn('private')).toEqual([]);
    expect(storage.keysIn('public')).toEqual(keys);

    await publication.restorePrivateCopies({ ...item, published: true });
    await publication.unpublish(item);
    expect(storage.keysIn('public')).toEqual([]);
    expect(storage.keysIn('private')).toEqual(keys);
    expect(storage.objects.get(`private:${item.variants.thumb!.key}`)?.body.toString()).toBe(
      'thumb',
    );
  });

  it('copies nothing for a row already published, whose private copies are gone', async () => {
    const { publication, storage } = service();
    const item = row({ published: true });
    for (const variant of Object.values(item.variants)) {
      await storage.putObject('public', variant.key, Buffer.from('b'), variant.contentType);
    }

    await expect(publication.publish(item)).resolves.toBeUndefined();
    expect(storage.keysIn('private')).toEqual([]);
  });

  it('reads pixels from the bucket the row names', async () => {
    const { publication, storage } = service();
    const variant = row().variants.thumb!;
    await storage.putObject(
      'public',
      variant.key,
      Buffer.from(`public:${variant.key}`),
      'image/webp',
    );
    await storage.putObject(
      'private',
      variant.key,
      Buffer.from(`private:${variant.key}`),
      'image/webp',
    );

    expect((await publication.bytesOf(row({ published: true }), variant, 10_000)).toString()).toBe(
      `public:${variant.key}`,
    );
    expect((await publication.bytesOf(row(), variant, 10_000)).toString()).toBe(
      `private:${variant.key}`,
    );
  });
});

describe('reading pixels from either shape', () => {
  it('falls back to the private copy of a published item, and to the public copy of a moved one', async () => {
    const { publication, storage } = service();
    const variant = row().variants.thumb!;
    await storage.putObject('private', variant.key, Buffer.from('private'), 'image/webp');

    // Published before the move was on: only the private copy is asked for second.
    expect((await publication.bytesOf(row({ published: true }), variant, 10_000)).toString()).toBe(
      'private',
    );

    await storage.deleteObject('private', variant.key);
    await storage.putObject('public', variant.key, Buffer.from('public'), 'image/webp');
    // A row read just before a publish marked it: the public copy answers.
    expect((await publication.bytesOf(row(), variant, 10_000)).toString()).toBe('public');

    await storage.deleteObject('public', variant.key);
    await expect(publication.bytesOf(row(), variant, 10_000)).rejects.toThrow(
      /No object private:/u,
    );
  });
});

describe('deletion', () => {
  it('sweeps both buckets and takes the uploaded original with it', async () => {
    const { publication, storage } = service();
    const item = row({ published: true });
    for (const key of [...Object.values(item.variants).map((v) => v.key), item.originalKey]) {
      await storage.putObject('private', key, Buffer.from('b'), 'image/webp');
      await storage.putObject('public', key, Buffer.from('b'), 'image/webp');
    }

    await publication.deleteObjects(item);

    expect(storage.objects.size).toBe(0);
  });

  it('sweeps the public bucket too when the row says private, after an interrupted move', async () => {
    const { publication, storage } = service();
    const item = row({ published: false });
    for (const variant of Object.values(item.variants)) {
      await storage.putObject('public', variant.key, Buffer.from('b'), variant.contentType);
    }

    await publication.deleteObjects(item);

    expect(storage.objects.size).toBe(0);
  });

  it('keeps sweeping when one delete fails', async () => {
    const { publication, storage } = service();
    const item = row();
    for (const key of [...Object.values(item.variants).map((v) => v.key), item.originalKey]) {
      await storage.putObject('private', key, Buffer.from('b'), 'image/webp');
    }
    const failing = item.variants.thumb!.key;
    const original = storage.deleteObject.bind(storage);
    storage.deleteObject = async (kind, key) => {
      if (key === failing) throw new Error('S3 said no');
      return original(kind, key);
    };

    await publication.deleteObjects(item);

    // A half-swept row is a storage-cost leak; a row that survived because one
    // delete 500'd is a photo the user believes is gone.
    expect(storage.keysIn('private')).toEqual([failing]);
  });
});
