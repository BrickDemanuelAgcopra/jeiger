/* oxlint-disable no-await-in-loop -- frames are built and read one at a time, in order. */
/**
 * The `poster` upload purpose (TASK-172 · `EVT-15`, `MED-1`; PRD §12 q1273),
 * through the real `MediaService.ingest` and the real sharp, with a **real
 * animated GIF** built frame by frame — red, green, blue — so the test can see
 * that every frame, in order and with its delay, came through:
 *
 *  - a `poster` keeps the animation (`animated`, animated WebP, square) beside
 *    a square still ladder from the first frame;
 *  - any other upload of the same GIF is still the first frame only — the
 *    behaviour q1273 found, now stated rather than silent;
 *  - more frames than `media.max_animated_frames`, or more decoded pixels than
 *    `media.max_animated_pixels`, is refused rather than shortened;
 *  - a video is never a poster.
 */

import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import { ImageDecodeError } from '../../../src/modules/content/media/image-pipeline.js';
import { MediaEvents } from '../../../src/modules/content/media/media.events.js';
import { UploadRejectedError } from '../../../src/modules/content/media/media-file.js';
import {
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
/** The leading bytes of an ISO-BMFF file: sniffs as `video/mp4` (`media-ingest-kinds.test.ts`). */
const MP4 = Buffer.concat([
  Buffer.from([0, 0, 0, 0x18]),
  Buffer.from('ftypisom'),
  Buffer.from([0, 0, 2, 0]),
  Buffer.from('isomiso2'),
  Buffer.alloc(256),
]);

const RED = [255, 0, 0] as const;
const GREEN = [0, 255, 0] as const;
const BLUE = [0, 0, 255] as const;

/** A real animated GIF: `colours.length` frames of `width`×`height`, 120 ms each, looping. */
async function animatedGif(
  colours: readonly (readonly [number, number, number])[],
  width = 320,
  height = 200,
): Promise<Buffer> {
  const frames = await Promise.all(
    colours.map(async ([r, g, b]) =>
      sharp({ create: { width, height, channels: 3, background: { r, g, b } } })
        .png()
        .toBuffer(),
    ),
  );
  return sharp(frames, { join: { animated: true } })
    .gif({ delay: colours.map(() => 120), loop: 0 })
    .toBuffer();
}

function stored(h: Harness, key: string): Buffer {
  const object = h.storage.objects.get(`private:${key}`);
  if (object === undefined) throw new Error(`nothing stored at ${key}`);
  return object.body;
}

/** The centre pixel of each frame of an animated image. */
async function frameColours(image: Buffer): Promise<number[][]> {
  const { data, info } = await sharp(image, { animated: true })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const frameHeight = info.pageHeight ?? info.height;
  const frames = Math.round(info.height / frameHeight);
  const stride = info.width * info.channels;
  const colours: number[][] = [];
  for (let frame = 0; frame < frames; frame += 1) {
    const offset =
      (frame * frameHeight + Math.floor(frameHeight / 2)) * stride +
      Math.floor(info.width / 2) * info.channels;
    colours.push([data[offset] ?? -1, data[offset + 1] ?? -1, data[offset + 2] ?? -1]);
  }
  return colours;
}

/** `square` when the variant has dimensions and they match; audio has none. */
function sideOf(variant: object): string {
  if (!('width' in variant) || !('height' in variant)) return 'no dimensions';
  return variant.width === variant.height
    ? 'square'
    : `${String(variant.width)}×${String(variant.height)}`;
}

function near(actual: readonly number[], expected: readonly number[]): boolean {
  return actual.every((value, index) => Math.abs(value - (expected[index] ?? 0)) <= 12);
}

describe('a poster upload', () => {
  it('keeps every frame of an animated GIF, square, with its delays', async () => {
    const h = await harness();
    const gif = await animatedGif([RED, GREEN, BLUE]);
    expect((await sharp(gif, { animated: true }).metadata()).pages).toBe(3);

    const row = await h.service.ingest(
      PRINCIPAL,
      { ...upload, purpose: 'poster' },
      await land(h.scratch, 'party.gif', gif),
    );

    const animated = row.variants.animated;
    expect(animated).toMatchObject({ contentType: 'image/webp' });
    expect(animated?.width).toBe(animated?.height);
    const bytes = stored(h, animated?.key ?? '');
    const meta = await sharp(bytes, { animated: true }).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.pages).toBe(3);
    expect(meta.delay).toEqual([120, 120, 120]);
    const colours = await frameColours(bytes);
    expect(near(colours[0] ?? [], RED)).toBe(true);
    expect(near(colours[1] ?? [], GREEN)).toBe(true);
    expect(near(colours[2] ?? [], BLUE)).toBe(true);
  });

  it('draws the still ladder square, from the first frame', async () => {
    const h = await harness();
    const row = await h.service.ingest(
      PRINCIPAL,
      { ...upload, purpose: 'poster' },
      await land(h.scratch, 'party.gif', await animatedGif([RED, GREEN, BLUE])),
    );
    const stills = Object.values(row.variants).filter((variant) => variant.name !== 'animated');
    expect(stills.length).toBeGreaterThan(0);
    for (const still of stills) {
      expect(sideOf(still), still.name).toEqual('square');
      const bytes = stored(h, still.key);
      expect((await sharp(bytes, { animated: true }).metadata()).pages ?? 1).toBe(1);
      const [pixel] = await frameColours(bytes);
      expect(near(pixel ?? [], RED), still.name).toBe(true);
    }
  });

  it('crops a still photo square, and adds no animated variant', async () => {
    const h = await harness();
    const photo = await sharp({
      create: { width: 400, height: 300, channels: 3, background: '#336699' },
    })
      .jpeg()
      .toBuffer();
    const row = await h.service.ingest(
      PRINCIPAL,
      { ...upload, purpose: 'poster' },
      await land(h.scratch, 'photo.jpg', photo),
    );
    expect(row.variants.animated).toBeUndefined();
    for (const still of Object.values(row.variants)) expect(sideOf(still)).toBe('square');
  });

  it('refuses more frames than are kept, rather than shortening the animation', async () => {
    const h = await harness();
    h.config.set('media.max_animated_frames', 2);
    await expect(
      h.service.ingest(
        PRINCIPAL,
        { ...upload, purpose: 'poster' },
        await land(h.scratch, 'long.gif', await animatedGif([RED, GREEN, BLUE])),
      ),
    ).rejects.toSatisfy(
      (error: unknown) => error instanceof ImageDecodeError && error.kind === 'too_many_frames',
    );
    expect(h.store.rows).toHaveLength(0);
  });

  it('refuses an animation that decodes to more pixels than the cap', async () => {
    const h = await harness();
    // 6 frames × 640 × 400 = 1,536,000 decoded pixels, over a 1,000,000 cap.
    h.config.set('media.max_animated_pixels', 1_000_000);
    const big = await animatedGif([RED, GREEN, BLUE, RED, GREEN, BLUE], 640, 400);
    await expect(
      h.service.ingest(
        PRINCIPAL,
        { ...upload, purpose: 'poster' },
        await land(h.scratch, 'big.gif', big),
      ),
    ).rejects.toSatisfy(
      (error: unknown) => error instanceof ImageDecodeError && error.kind === 'too_many_pixels',
    );
  });

  it('is never a video', async () => {
    const h = await harness();
    await expect(
      h.service.ingest(
        PRINCIPAL,
        { ...upload, purpose: 'poster' },
        await land(h.scratch, 'clip.mp4', MP4),
      ),
    ).rejects.toBeInstanceOf(UploadRejectedError);
  });
});

describe('any other upload of the same GIF', () => {
  it('is still the first frame only — the behaviour q1273 records', async () => {
    const h = await harness();
    const row = await h.service.ingest(
      PRINCIPAL,
      upload,
      await land(h.scratch, 'party.gif', await animatedGif([RED, GREEN, BLUE])),
    );
    expect(row.variants.animated).toBeUndefined();
    for (const variant of Object.values(row.variants)) {
      const bytes = stored(h, variant.key);
      expect((await sharp(bytes, { animated: true }).metadata()).pages ?? 1).toBe(1);
    }
  });
});
