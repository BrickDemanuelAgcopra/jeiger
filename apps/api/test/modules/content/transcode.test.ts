/**
 * The video half (`MED-1`, P17 acceptance: **"transcode job produces MP4 +
 * poster"**).
 *
 * Asserted at two levels, because the two failure modes are different:
 *
 *  - **Against fake ffmpeg ports** — that the *job* does the right things: it
 *    downloads the private original, refuses a clip over
 *    `media.max_video_duration_seconds`, writes both variants, moderates what
 *    it produced, and is idempotent under BullMQ's redelivery. Hermetic, so it
 *    runs everywhere.
 *  - **Against the real binaries** — that the argument lists actually work.
 *    `describe.skipIf` takes it out on a machine with no ffmpeg (a Windows
 *    workstation, say) and CI's Ubuntu runners have it, so the assertion is
 *    real where the binary exists and the suite stays hermetic where it does
 *    not. An argument-list test against a mock proves only that the mock
 *    accepts the arguments.
 */

import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import type { EventBusPublisher } from '../../../src/infra/event-bus/event-bus.publisher.js';
import type { QueueService } from '../../../src/infra/queue/queue.service.js';
import type { StorageService } from '../../../src/infra/storage/storage.service.js';
import type { EnvService } from '../../../src/env/env.service.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import type { MediaRow } from '../../../src/modules/content/media/entities/media.entity.js';
import { MediaEvents } from '../../../src/modules/content/media/media.events.js';
import { MediaService } from '../../../src/modules/content/media/media.service.js';
import type { MediaStore } from '../../../src/modules/content/media/media.store.js';
import type {
  ModerationOutcome,
  ModerationPipeline,
  VideoFacts,
} from '../../../src/modules/content/media/media.types.js';
import { MediaOwnerRegistry } from '../../../src/modules/content/media/owners/media-owner.registry.js';
import { MediaPublicationService } from '../../../src/modules/content/media/publication.service.js';
import { TranscodeService } from '../../../src/modules/content/media/transcode/transcode.service.js';
import { parseProbe } from '../../../src/modules/content/media/transcode/video.probe.js';
import {
  audioArgs,
  parseAudioProbe,
} from '../../../src/modules/content/media/transcode/audio.transcoder.js';
import {
  mp4Args,
  posterArgs,
} from '../../../src/modules/content/media/transcode/video.transcoder.js';
import { FakeConfig } from '../identity/support/fakes.js';
import {
  FakeAudioProbe,
  FakeAudioTranscoder,
  FakeEventBus,
  FakeMediaStore,
  FakeProbe,
  FakeQueue,
  FakeStorage,
  FakeTranscoder,
} from './support/fakes.js';

const USER = '11111111-2222-4333-8444-555555555555';
const MEDIA_ID = '44444444-2222-4333-8444-555555555555';

class AlwaysApprove implements ModerationPipeline {
  readonly name = 'test-approve';
  async run(): Promise<ModerationOutcome> {
    return { status: 'approved', signals: [] };
  }
}

function videoRow(overrides: Partial<MediaRow> = {}): MediaRow {
  return {
    id: MEDIA_ID,
    ownerType: 'business',
    ownerId: USER,
    kind: 'video',
    status: 'pending',
    variants: {},
    caption: null,
    label: null,
    beforeAfter: null,
    position: 0,
    moderation: null,
    originalKey: `media/business/${USER}/${MEDIA_ID}/original.mp4`,
    originalMime: 'video/mp4',
    contentHash: 'b'.repeat(64),
    byteSize: 4_096,
    width: null,
    height: null,
    durationSeconds: null,
    viewCount: 0,
    published: false,
    uploadedBy: USER,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as MediaRow;
}

interface Harness {
  readonly transcodes: TranscodeService;
  readonly store: FakeMediaStore;
  readonly storage: FakeStorage;
  readonly bus: FakeEventBus;
  readonly config: FakeConfig;
  readonly transcoder: FakeTranscoder;
  readonly audioProbe: FakeAudioProbe;
  readonly audioTranscoder: FakeAudioTranscoder;
}

const DEFAULT_FACTS: VideoFacts = {
  durationSeconds: 12.5,
  width: 1_920,
  height: 1_080,
  videoCodec: 'h264',
  audioCodec: 'aac',
};

function harness(facts: VideoFacts = DEFAULT_FACTS): Harness {
  const store = new FakeMediaStore();
  const storage = new FakeStorage();
  const bus = new FakeEventBus();
  const config = new FakeConfig();
  const transcoder = new FakeTranscoder();
  const audioProbe = new FakeAudioProbe();
  const audioTranscoder = new FakeAudioTranscoder();
  const events = new MediaEvents(bus as unknown as EventBusPublisher);

  const owners = new MediaOwnerRegistry();
  const publication = new MediaPublicationService(
    storage as unknown as StorageService,
    config as unknown as ConfigStore,
  );
  const media = new MediaService(
    store as unknown as MediaStore,
    owners,
    storage as unknown as StorageService,
    publication,
    config as unknown as ConfigStore,
    new FakeQueue() as unknown as QueueService,
    events,
    new AlwaysApprove(),
  );

  const transcodes = new TranscodeService(
    store as unknown as MediaStore,
    media,
    storage as unknown as StorageService,
    publication,
    config as unknown as ConfigStore,
    events,
    { get: () => '' } as unknown as EnvService,
    new FakeProbe(facts),
    transcoder,
    audioProbe,
    audioTranscoder,
  );

  return { transcodes, store, storage, bus, config, transcoder, audioProbe, audioTranscoder };
}

describe('the transcode job', () => {
  it('produces an MP4 and a poster, and records both as variants', async () => {
    const h = harness();
    const row = videoRow();
    h.store.rows.push(row);
    await h.storage.putObject('private', row.originalKey, Buffer.from('source'), 'video/mp4');

    const outcome = await h.transcodes.run(row.id);

    expect(outcome).toBe('transcoded');
    expect(Object.keys(row.variants).toSorted()).toEqual(['mp4', 'poster']);
    expect(row.variants.mp4?.contentType).toBe('video/mp4');
    expect(row.variants.poster?.contentType).toBe('image/webp');
    expect(row.variants.mp4?.durationSeconds).toBeCloseTo(12.5);

    // Both objects were stored and published (a business is a public owner
    // type); with `media.publish_moves_variants` off, as shipped, the private
    // copies stay too. The upload itself is gone (TASK-117f).
    const variants = [row.variants.mp4!.key, row.variants.poster!.key].toSorted();
    expect(h.storage.keysIn('public')).toEqual(variants);
    expect(h.storage.keysIn('private')).toEqual(variants);
  });

  it('drops the upload once the MP4 replaces it as original_key (TASK-117f)', async () => {
    const h = harness();
    const row = videoRow({ ownerType: 'profile', ownerId: USER });
    const upload = row.originalKey;
    h.store.rows.push(row);
    await h.storage.putObject('private', upload, Buffer.from('source'), 'video/mp4');

    await h.transcodes.run(row.id);

    expect(row.originalKey).toBe(row.variants.mp4!.key);
    expect(h.storage.keysIn('private')).toEqual(
      [row.variants.mp4!.key, row.variants.poster!.key].toSorted(),
    );
    expect(h.storage.keysIn('private')).not.toContain(upload);
  });

  it('keeps the upload of a clip it rejects for length, since nothing replaces it', async () => {
    const h = harness({
      durationSeconds: 600,
      width: 1_280,
      height: 720,
      videoCodec: 'h264',
      audioCodec: 'aac',
    });
    const row = videoRow();
    h.store.rows.push(row);
    await h.storage.putObject('private', row.originalKey, Buffer.from('source'), 'video/mp4');

    expect(await h.transcodes.run(row.id)).toBe('rejected');
    expect(h.storage.keysIn('private')).toEqual([row.originalKey]);
  });

  it('runs the moderation pipeline only once there is something to look at', async () => {
    const h = harness();
    const row = videoRow();
    h.store.rows.push(row);
    await h.storage.putObject('private', row.originalKey, Buffer.from('source'), 'video/mp4');

    await h.transcodes.run(row.id);

    // Pending on upload — there were no pixels — and decided here.
    expect(row.status).toBe('approved');
    expect(row.moderation?.pipeline).toBe('test-approve');
  });

  it('publishes an approved video to the CDN when the owner type is public', async () => {
    const h = harness();
    const row = videoRow();
    h.store.rows.push(row);
    await h.storage.putObject('private', row.originalKey, Buffer.from('source'), 'video/mp4');

    await h.transcodes.run(row.id);

    expect(row.published).toBe(true);
    expect(h.storage.keysIn('public')).toEqual(
      [row.variants.mp4!.key, row.variants.poster!.key].toSorted(),
    );
  });

  it('leaves a profile video private, however it was moderated', async () => {
    const h = harness();
    const row = videoRow({ ownerType: 'profile', ownerId: USER });
    h.store.rows.push(row);
    await h.storage.putObject('private', row.originalKey, Buffer.from('source'), 'video/mp4');

    await h.transcodes.run(row.id);

    expect(row.status).toBe('approved');
    expect(row.published).toBe(false);
    expect(h.storage.keysIn('public')).toEqual([]);
  });

  it('rejects a clip over media.max_video_duration_seconds, with the reason on the row', async () => {
    // Duration is not knowable from a multipart header, which is why this is
    // the worker's job rather than the upload endpoint's.
    const h = harness({
      durationSeconds: 600,
      width: 1_280,
      height: 720,
      videoCodec: 'h264',
      audioCodec: 'aac',
    });
    const row = videoRow();
    h.store.rows.push(row);
    await h.storage.putObject('private', row.originalKey, Buffer.from('source'), 'video/mp4');

    expect(await h.transcodes.run(row.id)).toBe('rejected');
    expect(row.status).toBe('rejected');
    expect(row.moderation?.signals[0]?.key).toBe('video.too_long');
    // Told why, rather than silently deleted.
    expect(row.moderation?.signals[0]?.detail).toContain('180');
    expect(h.transcoder.requests).toHaveLength(0);
  });

  it('clamps the poster offset into a clip shorter than media.video_poster_second', async () => {
    const h = harness({
      durationSeconds: 0.4,
      width: 640,
      height: 480,
      videoCodec: 'h264',
      audioCodec: null,
    });
    const row = videoRow();
    h.store.rows.push(row);
    await h.storage.putObject('private', row.originalKey, Buffer.from('source'), 'video/mp4');

    await h.transcodes.run(row.id);

    // A one-second seek into a 0.4s clip produces no frame at all.
    expect(h.transcoder.requests[0]?.posterSecond).toBeCloseTo(0.3);
  });

  it('is idempotent: a redelivered job does nothing twice', async () => {
    const h = harness();
    const row = videoRow();
    h.store.rows.push(row);
    await h.storage.putObject('private', row.originalKey, Buffer.from('source'), 'video/mp4');

    await h.transcodes.run(row.id);
    expect(await h.transcodes.run(row.id)).toBe('skipped');
    expect(h.transcoder.requests).toHaveLength(1);
  });

  it('does not undo a moderator who got there first', async () => {
    const h = harness();
    const row = videoRow({ status: 'rejected' });
    h.store.rows.push(row);

    expect(await h.transcodes.run(row.id)).toBe('skipped');
    expect(row.status).toBe('rejected');
  });

  it('leaves no scratch files behind', async () => {
    const h = harness();
    const row = videoRow();
    h.store.rows.push(row);
    await h.storage.putObject('private', row.originalKey, Buffer.from('source'), 'video/mp4');

    await h.transcodes.run(row.id);

    // A worker that leaked a 500 MB scratch file per job fills its disk in an
    // afternoon, so the directory is removed in a `finally`.
    const scratch = h.transcoder.requests[0]!.inputPath;
    await expect(readFile(scratch)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

/*
 * P71 · `SOC-2`: a voice note takes the same job — one AAC variant, held to
 * `media.max_voice_note_seconds`, never public (a conversation's media is a
 * signed URL), the video path untouched.
 */
describe('the transcode job, for a voice note', () => {
  const voiceRow = () =>
    videoRow({
      kind: 'audio',
      ownerType: 'conversation',
      originalKey: `media/conversation/${USER}/${MEDIA_ID}/original.webm`,
      originalMime: 'video/webm',
    });

  it('produces one audio/mp4 variant with the duration and no dimensions', async () => {
    const h = harness();
    const row = voiceRow();
    h.store.rows.push(row);
    await h.storage.putObject('private', row.originalKey, Buffer.from('rec'), 'video/webm');

    expect(await h.transcodes.run(row.id)).toBe('transcoded');
    expect(Object.keys(row.variants)).toEqual(['audio']);
    expect(row.variants.audio).toMatchObject({
      name: 'audio',
      contentType: 'audio/mp4',
      durationSeconds: 6.4,
    });
    expect(row.width).toBeNull();
    expect(row.durationSeconds).toBe(6);
    expect(h.audioTranscoder.requests[0]?.bitrateKbps).toBe(64);
    expect(h.transcoder.requests).toHaveLength(0);
    // The AAC file replaced the recording, which is gone (TASK-117f).
    expect(h.storage.keysIn('private')).toEqual([row.variants.audio!.key]);
    expect(row.originalKey).toBe(row.variants.audio!.key);
    expect(h.storage.keysIn('public')).toHaveLength(0);
  });

  it('rejects a voice note over media.max_voice_note_seconds, with the reason on the row', async () => {
    const h = harness();
    h.audioProbe.facts = { durationSeconds: 121, audioCodec: 'aac' };
    const row = voiceRow();
    h.store.rows.push(row);
    await h.storage.putObject('private', row.originalKey, Buffer.from('rec'), 'video/webm');

    expect(await h.transcodes.run(row.id)).toBe('rejected');
    expect(row.status).toBe('rejected');
    expect(row.moderation?.signals[0]?.key).toBe('audio.too_long');
    expect(h.audioTranscoder.requests).toHaveLength(0);
  });
});

describe('the voice-note ffprobe output and ffmpeg arguments', () => {
  it('needs an audio stream and a duration, and ignores a video stream beside it', () => {
    expect(
      parseAudioProbe(
        JSON.stringify({
          format: { duration: '3.5' },
          streams: [{ codec_type: 'video' }, { codec_type: 'audio', codec_name: 'opus' }],
        }),
      ),
    ).toEqual({ durationSeconds: 3.5, audioCodec: 'opus' });
    expect(() =>
      parseAudioProbe(
        JSON.stringify({ format: { duration: '3' }, streams: [{ codec_type: 'video' }] }),
      ),
    ).toThrow(/no audio stream/u);
    expect(() => parseAudioProbe(JSON.stringify({ streams: [{ codec_type: 'audio' }] }))).toThrow(
      /no duration/u,
    );
  });

  it('keeps only the first audio stream, drops metadata, and writes mono AAC at the bitrate', () => {
    const args = audioArgs({ inputPath: '/in', outputPath: '/out.m4a', bitrateKbps: 48 });
    expect(args).toEqual(expect.arrayContaining(['-vn', '-map', '0:a:0', '-map_metadata', '-1']));
    expect(args.join(' ')).toContain('-ac 1 -c:a aac -b:a 48k');
    expect(args.at(-1)).toBe('/out.m4a');
  });
});

describe('ffprobe output', () => {
  it('reads duration from the format, not the video stream', async () => {
    // A stream's `duration` is absent in several containers that report the
    // format's correctly, and a missing duration failing open is how a
    // two-hour upload gets transcoded.
    const facts = parseProbe(
      JSON.stringify({
        format: { duration: '42.125' },
        streams: [
          { codec_type: 'video', codec_name: 'h264', width: 1_920, height: 1_080 },
          { codec_type: 'audio', codec_name: 'aac' },
        ],
      }),
    );

    expect(facts).toEqual({
      durationSeconds: 42.125,
      width: 1_920,
      height: 1_080,
      videoCodec: 'h264',
      audioCodec: 'aac',
    });
  });

  it('refuses a container that reports no duration', () => {
    expect(() =>
      parseProbe(
        JSON.stringify({
          format: {},
          streams: [{ codec_type: 'video', width: 640, height: 480 }],
        }),
      ),
    ).toThrow(/no duration/u);
  });

  it('refuses a file with no video stream', () => {
    expect(() =>
      parseProbe(
        JSON.stringify({ format: { duration: '10' }, streams: [{ codec_type: 'audio' }] }),
      ),
    ).toThrow(/no video stream/u);
  });

  it('refuses output that is not JSON rather than guessing', () => {
    expect(() => parseProbe('ffprobe: command not found')).toThrow(/not JSON/u);
  });
});

describe('the ffmpeg argument lists', () => {
  const request = {
    inputPath: '/tmp/in',
    outputPath: '/tmp/out.mp4',
    posterPath: '/tmp/poster.webp',
    maxHeight: 720,
    maxBitrateKbps: 2_500,
    posterSecond: 1,
  };

  it('caps the bitrate with a buffer, not just a target', () => {
    const args = mp4Args(request);
    // `-b:v` alone is a target the encoder averages towards; `-maxrate` with a
    // `-bufsize` is what actually bounds the peak.
    expect(args).toContain('-maxrate');
    expect(args[args.indexOf('-maxrate') + 1]).toBe('2500k');
    expect(args[args.indexOf('-bufsize') + 1]).toBe('5000k');
  });

  it('forces even dimensions and a compatible pixel format', () => {
    const args = mp4Args(request);
    // libx264 with yuv420p refuses an odd width or height, and "height not
    // divisible by 2" is the commonest way a phone-video transcode fails.
    expect(args.join(' ')).toContain('trunc(iw/2)*2:trunc(ih/2)*2');
    expect(args[args.indexOf('-pix_fmt') + 1]).toBe('yuv420p');
    expect(args).toContain('+faststart');
  });

  it('never upscales', () => {
    expect(mp4Args(request).join(' ')).toContain('min(ih,720)');
    expect(posterArgs(request).join(' ')).toContain('min(ih,720)');
  });

  it('seeks before the input, so the poster is a keyframe jump', () => {
    const args = posterArgs(request);
    expect(args.indexOf('-ss')).toBeLessThan(args.indexOf('-i'));
  });
});

/** Present on CI's Ubuntu runners; absent on a bare Windows workstation. */
function hasFfmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(!hasFfmpeg())('against real ffmpeg', () => {
  it('produces a playable MP4 and a poster frame from a generated clip', async () => {
    const { FfmpegVideoTranscoder } =
      await import('../../../src/modules/content/media/transcode/video.transcoder.js');
    const { FfprobeVideoProbe } =
      await import('../../../src/modules/content/media/transcode/video.probe.js');
    const env = { get: (key: string) => (key === 'FFMPEG_PATH' ? 'ffmpeg' : 'ffprobe') };

    const scratch = await mkdtemp(join(tmpdir(), 'jeiger-ffmpeg-'));
    try {
      const source = join(scratch, 'source.mp4');
      // Two seconds of test pattern — no fixture to keep in the repository.
      execFileSync('ffmpeg', [
        '-v',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=640x480:rate=25:duration=2',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        source,
      ]);

      const probe = new FfprobeVideoProbe(env as unknown as EnvService);
      const facts = await probe.probe(source);
      expect(facts.durationSeconds).toBeGreaterThan(1.5);
      expect(facts.width).toBe(640);

      const outputPath = join(scratch, 'out.mp4');
      const posterPath = join(scratch, 'poster.webp');
      const result = await new FfmpegVideoTranscoder(env as unknown as EnvService).transcode({
        inputPath: source,
        outputPath,
        posterPath,
        maxHeight: 360,
        maxBitrateKbps: 800,
        posterSecond: 1,
      });

      expect(result.mp4.bytes).toBeGreaterThan(0);
      expect(result.poster.bytes).toBeGreaterThan(0);

      // The MP4 is really an MP4, and the poster is really an image.
      const transcoded = await probe.probe(outputPath);
      expect(transcoded.videoCodec).toBe('h264');
      expect(transcoded.height).toBeLessThanOrEqual(360);
      expect((await sharp(await readFile(posterPath)).metadata()).format).toBe('webp');
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }, 120_000);
});
