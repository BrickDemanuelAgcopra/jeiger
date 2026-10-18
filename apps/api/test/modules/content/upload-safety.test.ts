/* oxlint-disable no-await-in-loop -- the loops here stage or sweep one item's
   objects in order; parallelising a handful of in-memory fake writes buys
   nothing and makes an ordering assertion meaningless. */
/**
 * MED-1's upload safety, which is three of the five P17 acceptance criteria:
 *
 *  1. **A disguised `.png` containing PHP is rejected** — and nothing reaches
 *     object storage, which is the assertion that actually matters. A pipeline
 *     that refused the row but had already written the file would still have
 *     put an executable behind a CDN.
 *  2. **An image bomb is rejected** — against the *real* catalogued
 *     `upload.max_image_pixels`, not a value invented for the test, so a change
 *     to that default is caught here.
 *  3. **EXIF GPS is removed** — asserted on every produced variant by reading
 *     it back with sharp, rather than by trusting that `withMetadata()` was not
 *     called.
 *
 * Everything runs against real `sharp` and real `file-type`, because those two
 * libraries *are* the safety property. Only storage, the row store, the queue
 * and the bus are faked.
 */

import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import sharp from 'sharp';
import { beforeEach, describe, expect, it } from 'vitest';

import { ImageDecodeError } from '../../../src/modules/content/media/image-pipeline.js';
import { MediaEvents } from '../../../src/modules/content/media/media.events.js';
import { UploadRejectedError } from '../../../src/modules/content/media/media-file.js';
import {
  MediaLimitReachedError,
  MediaService,
  type MultipartFile,
} from '../../../src/modules/content/media/media.service.js';
import type { MediaStore } from '../../../src/modules/content/media/media.store.js';
import type {
  ModerationOutcome,
  ModerationPipeline,
} from '../../../src/modules/content/media/media.types.js';
import { MediaOwnerRegistry } from '../../../src/modules/content/media/owners/media-owner.registry.js';
import { MediaPublicationService } from '../../../src/modules/content/media/publication.service.js';
import type { StorageService } from '../../../src/infra/storage/storage.service.js';
import type { QueueService } from '../../../src/infra/queue/queue.service.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import type { EventBusPublisher } from '../../../src/infra/event-bus/event-bus.publisher.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import { FakeConfig } from '../identity/support/fakes.js';
import { FakeEventBus, FakeMediaStore, FakeQueue, FakeStorage } from './support/fakes.js';

const USER = '11111111-2222-4333-8444-555555555555';

const PRINCIPAL: Principal = {
  id: USER,
  userType: 'consumer',
  status: 'active',
  emailVerified: true,
  phoneVerified: true,
  sessionId: '99999999-2222-4333-8444-555555555555',
  roles: [],
} as unknown as Principal;

/** Approves everything, so a rejection in a test is the *pipeline's* doing. */
class AlwaysApprove implements ModerationPipeline {
  readonly name = 'test-approve';
  async run(): Promise<ModerationOutcome> {
    return { status: 'approved', signals: [] };
  }
}

interface Harness {
  readonly service: MediaService;
  readonly storage: FakeStorage;
  readonly store: FakeMediaStore;
  readonly queue: FakeQueue;
  readonly bus: FakeEventBus;
  readonly config: FakeConfig;
  readonly scratch: string;
}

async function harness(overrides: { moderation?: ModerationPipeline } = {}): Promise<Harness> {
  const storage = new FakeStorage();
  const store = new FakeMediaStore();
  const queue = new FakeQueue();
  const bus = new FakeEventBus();
  const config = new FakeConfig();

  const owners = new MediaOwnerRegistry();
  owners.register({
    ownerType: 'profile',
    canManage: async (principal, ownerId) => ownerId === principal.id,
    isVisible: async (principal, ownerId) => principal?.id === ownerId,
  });

  const publication = new MediaPublicationService(
    storage as unknown as StorageService,
    config as unknown as ConfigStore,
  );

  const service = new MediaService(
    store as unknown as MediaStore,
    owners,
    storage as unknown as StorageService,
    publication,
    config as unknown as ConfigStore,
    queue as unknown as QueueService,
    new MediaEvents(bus as unknown as EventBusPublisher),
    overrides.moderation ?? new AlwaysApprove(),
  );

  return {
    service,
    storage,
    store,
    queue,
    bus,
    config,
    scratch: await mkdtemp(join(tmpdir(), 'jeiger-upload-test-')),
  };
}

/** Writes bytes where multer would have, and reports them the way multer does. */
async function land(scratch: string, name: string, body: Buffer): Promise<MultipartFile> {
  const path = join(scratch, name);
  await writeFile(path, body);
  return { path, size: body.length };
}

const upload = { ownerType: 'profile' as const, ownerId: USER };

describe('a disguised file', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await harness();
  });

  it('rejects PHP named .png and declared image/png, and stores nothing', async () => {
    // The filename says PNG. The multipart Content-Type would say image/png.
    // Neither is consulted: the bytes are a text file with no signature.
    const file = await land(
      h.scratch,
      'innocent.png',
      Buffer.from("<?php system($_GET['cmd']); ?>"),
    );

    await expect(h.service.ingest(PRINCIPAL, upload, file)).rejects.toThrow(UploadRejectedError);

    // The assertion that matters. A refusal after the object was written would
    // have put an executable in a bucket.
    expect(h.storage.objects.size).toBe(0);
    expect(h.store.rows).toHaveLength(0);
    expect(h.bus.published).toHaveLength(0);
  });

  it('names the failure "unidentifiable" rather than guessing a type', async () => {
    const file = await land(h.scratch, 'evil.png', Buffer.from('<?php echo 1; ?>'));

    await expect(h.service.ingest(PRINCIPAL, upload, file)).rejects.toMatchObject({
      rejection: { reason: 'unidentifiable' },
    });
  });

  it('rejects an SVG, which is a script container with no signature', async () => {
    const file = await land(
      h.scratch,
      'logo.svg',
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
    );

    await expect(h.service.ingest(PRINCIPAL, upload, file)).rejects.toThrow(UploadRejectedError);
    expect(h.storage.objects.size).toBe(0);
  });

  it('rejects a real image whose type is not in upload.allowed_image_mime_types', async () => {
    h.config.set('upload.allowed_image_mime_types', ['image/webp']);
    const png = await sharp({
      create: { width: 16, height: 16, channels: 3, background: '#123456' },
    })
      .png()
      .toBuffer();

    await expect(
      h.service.ingest(PRINCIPAL, upload, await land(h.scratch, 'a.png', png)),
    ).rejects.toMatchObject({ rejection: { reason: 'type_not_allowed', mime: 'image/png' } });
  });

  it('accepts a valid PNG with a PHP payload appended — and does not keep the payload', async () => {
    // A polyglot *is* a PNG by every signature test there is, so the sniff
    // passes. What removes the payload is that nothing uploaded is served: the
    // variants are re-encoded, so the trailing bytes are simply not in them.
    const png = await sharp({
      create: { width: 64, height: 64, channels: 3, background: '#abcdef' },
    })
      .png()
      .toBuffer();
    const payload = Buffer.from('<?php system($_GET[1]); ?>');
    const file = await land(h.scratch, 'polyglot.png', Buffer.concat([png, payload]));

    const row = await h.service.ingest(PRINCIPAL, upload, file);

    for (const variant of Object.values(row.variants)) {
      const stored = h.storage.objects.get(`private:${variant.key}`);
      expect(stored).toBeDefined();
      expect(stored?.body.includes(payload)).toBe(false);
    }
  });
});

describe('an image bomb', () => {
  it('is refused before it is decoded, against the catalogued pixel ceiling', async () => {
    const h = await harness();
    // 144 MP of solid colour compresses to a few hundred kilobytes — the
    // classic decompression-bomb shape. `upload.max_image_pixels` defaults to
    // 100 MP, and the default is what this asserts against.
    const bomb = await sharp({
      create: { width: 12_000, height: 12_000, channels: 3, background: '#000000' },
    })
      .png({ compressionLevel: 9 })
      .toBuffer();
    expect(bomb.length).toBeLessThan(2 * 1024 * 1024);

    const file = await land(h.scratch, 'bomb.png', bomb);

    await expect(h.service.ingest(PRINCIPAL, upload, file)).rejects.toMatchObject({
      kind: 'too_many_pixels',
    });
    // The original is removed again: a file we cannot render is a file we will
    // not keep.
    expect(h.storage.keysIn('private')).toEqual([]);
    expect(h.store.rows).toHaveLength(0);
  });

  it('distinguishes "too many pixels" from "cannot decode"', async () => {
    const h = await harness();
    // A real PNG whose IDAT payload has been clobbered: `file-type` still
    // identifies it (the signature and IHDR are intact), and sharp cannot
    // decode it. The two are different answers to the client — 422 for a file
    // we refuse, 415 for one we cannot read — so they must not collapse.
    const png = await sharp({
      create: { width: 64, height: 64, channels: 3, background: '#123456' },
    })
      .png()
      .toBuffer();
    const corrupt = Buffer.from(png);
    corrupt.fill(0x41, 40, corrupt.length - 12);

    await expect(
      h.service.ingest(PRINCIPAL, upload, await land(h.scratch, 'broken.png', corrupt)),
    ).rejects.toSatisfy(
      (error: unknown) => error instanceof ImageDecodeError && error.kind === 'undecodable',
    );
  });
});

describe('EXIF', () => {
  it('is gone from every produced variant, GPS included', async () => {
    const h = await harness();
    const withGps = await sharp({
      create: { width: 800, height: 600, channels: 3, background: '#336699' },
    })
      .withExifMerge({
        IFD0: { Copyright: 'JEIGER', Make: 'TestCam' },
        // IFD3 is the GPS IFD in libvips' EXIF naming — the tag block that
        // says where a photo was taken, and the one MED-1 most needs gone.
        IFD3: {
          GPSLatitudeRef: 'N',
          GPSLatitude: '51/1 30/1 0/1',
          GPSLongitudeRef: 'W',
          GPSLongitude: '0/1 7/1 0/1',
        },
      })
      .jpeg()
      .toBuffer();

    // The input really does carry it, or the assertion below proves nothing.
    expect((await sharp(withGps).metadata()).exif).toBeDefined();

    const row = await h.service.ingest(
      PRINCIPAL,
      upload,
      await land(h.scratch, 'holiday.jpg', withGps),
    );

    expect(Object.keys(row.variants).length).toBeGreaterThan(0);
    for (const variant of Object.values(row.variants)) {
      const stored = h.storage.objects.get(`private:${variant.key}`);
      const metadata = await sharp(stored!.body).metadata();
      expect(metadata.exif).toBeUndefined();
      expect(metadata.iptc).toBeUndefined();
      expect(metadata.xmp).toBeUndefined();
    }
  });

  it('keeps no original: the widest variant is the evidence, and no object carries GPS (TASK-117f)', async () => {
    const h = await harness();
    const withGps = await sharp({
      create: { width: 400, height: 300, channels: 3, background: '#112233' },
    })
      .withExifMerge({ IFD3: { GPSLatitudeRef: 'N' } })
      .jpeg()
      .toBuffer();

    const row = await h.service.ingest(
      PRINCIPAL,
      upload,
      await land(h.scratch, 'evidence.jpg', withGps),
    );

    // Every stored object is a variant, so the uploaded bytes are nowhere.
    const variantKeys = Object.values(row.variants).map((v) => v.key);
    expect(h.storage.keysIn('private')).toEqual(variantKeys.toSorted());
    expect(row.originalKey).toBe(
      row.variants.large?.key ?? row.variants.medium?.key ?? row.variants.small?.key,
    );
    for (const { body } of h.storage.objects.values()) {
      expect(body.equals(withGps)).toBe(false);
      expect((await sharp(body).metadata()).exif).toBeUndefined();
    }
    // What was uploaded is still described on the row.
    expect(row).toMatchObject({ originalMime: 'image/jpeg', byteSize: withGps.length });
  });
});

describe('the size and count limits', () => {
  it('refuses a file over upload.max_image_bytes', async () => {
    const h = await harness();
    h.config.set('upload.max_image_bytes', 512);
    const png = await sharp({
      create: { width: 200, height: 200, channels: 3, background: '#ff00ff' },
    })
      .png()
      .toBuffer();
    expect(png.length).toBeGreaterThan(512);

    await expect(
      h.service.ingest(PRINCIPAL, upload, await land(h.scratch, 'big.png', png)),
    ).rejects.toMatchObject({ rejection: { reason: 'too_large', limit: 512 } });
  });

  it('refuses an upload once media.max_images_per_entity is reached', async () => {
    const h = await harness();
    h.config.set('media.max_images_per_entity', 1);
    const png = await sharp({
      create: { width: 100, height: 100, channels: 3, background: '#00ff00' },
    })
      .png()
      .toBuffer();

    await h.service.ingest(PRINCIPAL, upload, await land(h.scratch, 'one.png', png));
    await expect(
      h.service.ingest(PRINCIPAL, upload, await land(h.scratch, 'two.png', png)),
    ).rejects.toThrow(MediaLimitReachedError);
  });

  it('does not let rejected items consume a gallery permanently', async () => {
    const h = await harness();
    h.config.set('media.max_images_per_entity', 1);
    const png = await sharp({
      create: { width: 100, height: 100, channels: 3, background: '#00ff00' },
    })
      .png()
      .toBuffer();

    const row = await h.service.ingest(PRINCIPAL, upload, await land(h.scratch, 'one.png', png));
    row.status = 'rejected';

    // A run of bad uploads must not lock the owner out of their own gallery.
    await expect(
      h.service.ingest(PRINCIPAL, upload, await land(h.scratch, 'two.png', png)),
    ).resolves.toBeDefined();
  });
});

describe('the scratch file', () => {
  it('is removed whether the upload succeeded or was refused', async () => {
    const h = await harness();
    const rejected = await land(h.scratch, 'bad.png', Buffer.from('<?php ?>'));
    const png = await sharp({
      create: { width: 60, height: 60, channels: 3, background: '#654321' },
    })
      .png()
      .toBuffer();
    const accepted = await land(h.scratch, 'good.png', png);

    await expect(h.service.ingest(PRINCIPAL, upload, rejected)).rejects.toThrow();
    await h.service.ingest(PRINCIPAL, upload, accepted);

    // A pod that leaked one per attack attempt would fill its disk in a week.
    await expect(readFile(rejected.path)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(accepted.path)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('the owner registry', () => {
  it('denies an owner type no module has claimed', async () => {
    const h = await harness();
    const png = await sharp({
      create: { width: 40, height: 40, channels: 3, background: '#010203' },
    })
      .png()
      .toBuffer();

    // `business` is P19's to register. Until then, uploading to one is a 403 —
    // not an open door.
    await expect(
      h.service.ingest(
        PRINCIPAL,
        { ownerType: 'business', ownerId: USER },
        await land(h.scratch, 'shop.png', png),
      ),
    ).rejects.toMatchObject({ name: 'MediaForbiddenError' });
    expect(h.storage.objects.size).toBe(0);
  });

  it('denies someone else’s profile album', async () => {
    const h = await harness();
    const png = await sharp({
      create: { width: 40, height: 40, channels: 3, background: '#040506' },
    })
      .png()
      .toBuffer();

    await expect(
      h.service.ingest(
        PRINCIPAL,
        { ownerType: 'profile', ownerId: '22222222-2222-4333-8444-555555555555' },
        await land(h.scratch, 'theirs.png', png),
      ),
    ).rejects.toMatchObject({ name: 'MediaForbiddenError' });
  });
});
