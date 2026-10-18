/**
 * Which rules an upload is held to, by what its bytes turn out to be (`MED-*`).
 *
 * The kind is decided by the sniff, and everything after it — the per-entity
 * count, the size limit, whether it is rendered now or transcoded later — is
 * looked up **for that kind**. A voice note is sniffed against the audio list
 * alone, so the same MP4 container is a `video` in a gallery and an `audio` in a
 * conversation, and each is held to its own limits. The rest pins the fail-safe
 * edges: a renderer failure of any shape is an `ImageDecodeError` and removes
 * the stored original, a pipeline that throws anything leaves the item
 * `pending`, an approved item on a public owner type reaches the public bucket,
 * and a scratch file that cannot be removed never masks the real failure.
 */

import { mkdir, mkdtemp, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import sharp from 'sharp';
import { beforeEach, describe, expect, it } from 'vitest';

import type { EventBusPublisher } from '../../../src/infra/event-bus/event-bus.publisher.js';
import type { QueueService } from '../../../src/infra/queue/queue.service.js';
import type { StorageService } from '../../../src/infra/storage/storage.service.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import { ImageDecodeError } from '../../../src/modules/content/media/image-pipeline.js';
import { UploadRejectedError } from '../../../src/modules/content/media/media-file.js';
import { MediaEvents } from '../../../src/modules/content/media/media.events.js';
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
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import { FakeConfig } from '../identity/support/fakes.js';
import { FakeEventBus, FakeMediaStore, FakeQueue, FakeStorage } from './support/fakes.js';

const USER = '11111111-2222-4333-8444-555555555555';
const PRINCIPAL = { id: USER, userType: 'consumer', roles: [] } as unknown as Principal;
const upload = { ownerType: 'profile' as const, ownerId: USER };

/** The leading bytes of an ISO-BMFF file: sniffs as `video/mp4`. */
const MP4 = Buffer.concat([
  Buffer.from([0, 0, 0, 0x18]),
  Buffer.from('ftypisom'),
  Buffer.from([0, 0, 2, 0]),
  Buffer.from('isomiso2'),
  Buffer.alloc(256),
]);

class Pipeline implements ModerationPipeline {
  readonly name = 'test-pipeline';
  constructor(private readonly answer: () => Promise<ModerationOutcome>) {}
  async run(): Promise<ModerationOutcome> {
    return this.answer();
  }
}

const approve = new Pipeline(async () => ({ status: 'approved', signals: [] }));

async function harness(moderation: ModerationPipeline = approve) {
  const storage = new FakeStorage();
  const store = new FakeMediaStore();
  const queue = new FakeQueue();
  const bus = new FakeEventBus();
  const config = new FakeConfig();
  const owners = new MediaOwnerRegistry();
  owners.register({
    ownerType: 'profile',
    canManage: async (principal, ownerId) => ownerId === principal.id,
    isVisible: async () => true,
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
    queue as unknown as QueueService,
    new MediaEvents(bus as unknown as EventBusPublisher),
    moderation,
  );
  const scratch = await mkdtemp(join(tmpdir(), 'jeiger-media-kinds-'));
  const land = async (name: string, body: Buffer): Promise<MultipartFile> => {
    const path = join(scratch, name);
    await writeFile(path, body);
    return { path, size: body.length };
  };
  return { service, storage, store, queue, bus, config, scratch, land };
}

const png = () =>
  sharp({ create: { width: 32, height: 32, channels: 3, background: '#224466' } })
    .png()
    .toBuffer();

describe('a voice note', () => {
  it('is sniffed against the audio list, stored as audio and sent to the transcoder', async () => {
    const h = await harness();

    const row = await h.service.ingest(
      PRINCIPAL,
      { ...upload, purpose: 'voice', caption: 'hi', label: 'voice', beforeAfter: 'before' },
      await h.land('note.m4a', MP4),
    );

    expect(row).toMatchObject({
      kind: 'audio',
      status: 'pending',
      caption: 'hi',
      label: 'voice',
      beforeAfter: 'before',
    });
    expect(h.queue.jobs).toHaveLength(1);
    expect(h.queue.jobs[0]?.idempotencyKey).toContain(row.id);
  });

  it('is held to upload.max_audio_bytes, not the video limit', async () => {
    const h = await harness();
    h.config.set('upload.max_audio_bytes', 100);

    await expect(
      h.service.ingest(PRINCIPAL, { ...upload, purpose: 'voice' }, await h.land('big.m4a', MP4)),
    ).rejects.toMatchObject({ rejection: { reason: 'too_large', limit: 100 } });
    expect(h.store.rows).toHaveLength(0);
  });

  it('is refused when its type is not on the audio list, whatever the video list says', async () => {
    const h = await harness();
    h.config.set('upload.allowed_audio_mime_types', ['audio/ogg']);

    await expect(
      h.service.ingest(PRINCIPAL, { ...upload, purpose: 'voice' }, await h.land('n.mp4', MP4)),
    ).rejects.toBeInstanceOf(UploadRejectedError);
  });

  it('is counted against media.max_audio_per_entity', async () => {
    const h = await harness();
    h.config.set('media.max_audio_per_entity', 1);
    await h.service.ingest(PRINCIPAL, { ...upload, purpose: 'voice' }, await h.land('a.m4a', MP4));

    await expect(
      h.service.ingest(PRINCIPAL, { ...upload, purpose: 'voice' }, await h.land('b.m4a', MP4)),
    ).rejects.toMatchObject({ kind: 'audio', limit: 1 });
  });
});

describe('a video', () => {
  it('is the same container without the voice purpose, held to the video limits', async () => {
    const h = await harness();
    h.config.set('media.max_videos_per_entity', 1);

    const row = await h.service.ingest(PRINCIPAL, upload, await h.land('clip.mp4', MP4));
    expect(row).toMatchObject({ kind: 'video', status: 'pending', caption: null, label: null });

    await expect(
      h.service.ingest(PRINCIPAL, upload, await h.land('clip2.mp4', MP4)),
    ).rejects.toBeInstanceOf(MediaLimitReachedError);
  });

  it('is held to upload.max_video_bytes', async () => {
    const h = await harness();
    h.config.set('upload.max_video_bytes', 10);

    await expect(
      h.service.ingest(PRINCIPAL, upload, await h.land('clip.mp4', MP4)),
    ).rejects.toMatchObject({ rejection: { reason: 'too_large', limit: 10 } });
  });
});

describe('an image', () => {
  it('turns a renderer failure of any shape into ImageDecodeError and stores nothing', async () => {
    const h = await harness();
    // Out of range for every encoder: the renderer throws a plain Error.
    h.config.set('media.image_quality', 1_000);

    await expect(
      h.service.ingest(PRINCIPAL, upload, await h.land('a.png', await png())),
    ).rejects.toBeInstanceOf(ImageDecodeError);
    expect([...h.storage.objects.keys()]).toEqual([]);
    expect(h.store.rows).toHaveLength(0);
  });

  it('refuses an image when no variant is configured, and stores nothing (TASK-117f)', async () => {
    // The config schema refuses an empty ladder; this is the guard behind it.
    // With no original kept, an image with no variant would be stored nowhere.
    const h = await harness();
    h.config.set('media.image_variants', []);

    await expect(
      h.service.ingest(PRINCIPAL, upload, await h.land('a.png', await png())),
    ).rejects.toThrow(/produced no variant/u);
    expect(h.storage.objects.size).toBe(0);
    expect(h.store.rows).toHaveLength(0);
  });

  it('publishes an approved item on a public owner type', async () => {
    const h = await harness();
    h.config.set('media.public_owner_types', ['profile']);

    const row = await h.service.ingest(PRINCIPAL, upload, await h.land('a.png', await png()));

    expect(row).toMatchObject({ status: 'approved', published: true });
    expect([...h.storage.objects.keys()].some((key) => key.startsWith('public:'))).toBe(true);
  });

  it('keeps an item pending when the pipeline throws something that is not an Error', async () => {
    const h = await harness(
      new Pipeline(async () => {
        // oxlint-disable-next-line no-throw-literal
        throw 'detector timed out';
      }),
    );
    h.config.set('media.public_owner_types', ['profile']);

    const row = await h.service.ingest(PRINCIPAL, upload, await h.land('a.png', await png()));

    expect(row).toMatchObject({ status: 'pending', published: false });
    expect(row.moderation?.signals).toEqual([
      { key: 'pipeline.unavailable', detail: 'The pipeline could not be run.' },
    ]);
  });
});

describe('the scratch file', () => {
  it('does not mask the real failure when it cannot be removed', async () => {
    const h = await harness();
    // A directory where the file should be: reading fails, and so does unlink,
    // with a code other than ENOENT.
    const path = join(h.scratch, 'not-a-file');
    await mkdir(path);

    const failure = h.service.ingest(PRINCIPAL, upload, { path, size: 1 });

    await expect(failure).rejects.toMatchObject({ code: expect.stringMatching(/^E/u) });
    expect((await stat(path)).isDirectory()).toBe(true);
  });
});

describe('reordering an empty gallery', () => {
  let h: Awaited<ReturnType<typeof harness>>;
  beforeEach(async () => {
    h = await harness();
  });

  it('accepts the empty list and names the owner in the event', async () => {
    await h.service.reorder(PRINCIPAL, 'profile', USER, []);

    expect(h.bus.published).toHaveLength(1);
    expect(h.bus.published[0]?.payload).toMatchObject({ mediaId: USER, action: 'reordered' });
  });
});
