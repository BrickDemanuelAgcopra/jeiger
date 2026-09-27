/**
 * What `MediaService` hands a moderation pipeline for an uploaded image, and
 * what it keeps of the answer.
 *
 * The subject's two readers are the pipeline's only way to the pixels: the
 * original (for hashing) and a derived, EXIF-free variant at or below a width —
 * clamped to the narrowest rung when nothing fits, never upscaled. A verdict
 * records `sensitive` and `labels` only when the pipeline said so.
 */

import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import type { EventBusPublisher } from '../../../src/infra/event-bus/event-bus.publisher.js';
import type { QueueService } from '../../../src/infra/queue/queue.service.js';
import type { StorageService } from '../../../src/infra/storage/storage.service.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import { MediaEvents } from '../../../src/modules/content/media/media.events.js';
import { MediaService } from '../../../src/modules/content/media/media.service.js';
import type { MediaStore } from '../../../src/modules/content/media/media.store.js';
import type {
  ModerationOutcome,
  ModerationPipeline,
  ModerationPixels,
  ModerationSubject,
} from '../../../src/modules/content/media/media.types.js';
import { MediaOwnerRegistry } from '../../../src/modules/content/media/owners/media-owner.registry.js';
import { MediaPublicationService } from '../../../src/modules/content/media/publication.service.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import { FakeConfig } from '../identity/support/fakes.js';
import { FakeEventBus, FakeMediaStore, FakeQueue, FakeStorage } from './support/fakes.js';

const USER = '11111111-2222-4333-8444-555555555555';
const PRINCIPAL = { id: USER, roles: [] } as unknown as Principal;

/** Reads through the subject the way a detector would, and flags the item. */
class ReadingPipeline implements ModerationPipeline {
  readonly name = 'test-reading';
  original: Buffer | null = null;
  wide: ModerationPixels | null = null;
  tiny: ModerationPixels | null = null;

  async run(subject: ModerationSubject): Promise<ModerationOutcome> {
    this.original = await subject.readOriginal();
    this.wide = await subject.readVariant(10_000);
    this.tiny = await subject.readVariant(1);
    return { status: 'pending', signals: [], sensitive: true, labels: ['nudity'] };
  }
}

async function ingestWith(pipeline: ModerationPipeline) {
  const storage = new FakeStorage();
  const store = new FakeMediaStore();
  const config = new FakeConfig();
  const owners = new MediaOwnerRegistry();
  owners.register({
    ownerType: 'profile',
    canManage: async (principal, ownerId) => ownerId === principal.id,
    isVisible: async (principal, ownerId) => principal?.id === ownerId,
  });
  const service = new MediaService(
    store as unknown as MediaStore,
    owners,
    storage as unknown as StorageService,
    new MediaPublicationService(
      storage as unknown as StorageService,
      config as unknown as ConfigStore,
    ),
    config as unknown as ConfigStore,
    new FakeQueue() as unknown as QueueService,
    new MediaEvents(new FakeEventBus() as unknown as EventBusPublisher),
    pipeline,
  );

  const png = await sharp({
    create: { width: 1200, height: 900, channels: 3, background: '#336699' },
  })
    .png()
    .toBuffer();
  const scratch = await mkdtemp(join(tmpdir(), 'jeiger-moderation-subject-'));
  const path = join(scratch, 'photo.png');
  await writeFile(path, png);

  await service.ingest(
    PRINCIPAL,
    { ownerType: 'profile', ownerId: USER },
    { path, size: png.length },
  );
  return { png, store };
}

describe('the moderation subject of an uploaded image', () => {
  it('reads the original, the widest fitting variant and the narrowest as a fallback', async () => {
    const pipeline = new ReadingPipeline();
    const { png } = await ingestWith(pipeline);

    expect(pipeline.original?.equals(png)).toBe(true);
    expect(pipeline.wide?.width).toBeGreaterThan(pipeline.tiny?.width ?? Infinity);
    expect(pipeline.tiny?.width).toBeGreaterThan(1);
    expect(pipeline.wide?.mimeType).toMatch(/^image\//u);
    expect(pipeline.wide?.data.length).toBeGreaterThan(0);
  });

  it('keeps sensitive and labels on the verdict when the pipeline reports them', async () => {
    const { store } = await ingestWith(new ReadingPipeline());
    const [row] = store.rows;
    expect(row?.moderation).toMatchObject({
      status: 'pending',
      pipeline: 'test-reading',
      sensitive: true,
      labels: ['nudity'],
    });
  });
});
