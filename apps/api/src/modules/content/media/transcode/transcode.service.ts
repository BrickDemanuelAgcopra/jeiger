/* oxlint-disable no-await-in-loop -- the two uploads below are sequential
   because the second is small and the first can be tens of megabytes; issuing
   both at once buys nothing and doubles the peak. */
/**
 * Turn an accepted video into the MP4 and the poster frame that are served.
 *
 * Runs in `api-worker`, never in `api-core` (PDD §16, and the P17 prompt says
 * so). The sequence:
 *
 *  1. Download the private original to the scratch directory.
 *  2. Probe it. A clip longer than `media.max_video_duration_seconds` is
 *     **rejected here**, not at upload: duration is not knowable from a
 *     multipart header, and pretending otherwise would mean either trusting a
 *     client-declared value or refusing every video.
 *  3. Transcode to MP4 and extract the poster, both capped by config.
 *  4. Upload both variants privately.
 *  5. Run the moderation pipeline — now that there is something to look at —
 *     and publish if it approved and the owner type is public.
 *  6. Drop the original (TASK-117f). The served file becomes `original_key`,
 *     in the same write as the variants, so a redelivery that finds variants
 *     skips and never needs the original again.
 *
 * Every temporary file is removed in a `finally`, including on the paths that
 * throw. A worker pod that leaked a 500 MB scratch file per failed job would
 * fill its disk in an afternoon.
 *
 * **Idempotent**, because BullMQ redelivers: the job is keyed on the media id,
 * the object keys are derived from it, and a re-run overwrites the same two
 * objects and rewrites the same row. A row that is already `approved` or
 * `rejected` is left alone — a redelivery must not undo a moderator's decision.
 */

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { MediaVariants } from '@jeiger/contracts';

import { EnvService } from '../../../../env/env.service.js';
import { StorageService } from '../../../../infra/storage/storage.service.js';
import { ConfigStore } from '../../../config/config-store.service.js';
import type { MediaRow } from '../entities/media.entity.js';
import { MediaEvents } from '../media.events.js';
import { MediaService } from '../media.service.js';
import { MediaStore } from '../media.store.js';
import type {
  AudioProbePort,
  AudioTranscoderPort,
  VideoProbePort,
  VideoTranscoderPort,
} from '../media.types.js';
import { MediaPublicationService } from '../publication.service.js';
import { variantKey } from '../storage-keys.js';
import {
  AUDIO_PROBE,
  AUDIO_TRANSCODER,
  VIDEO_PROBE,
  VIDEO_TRANSCODER,
} from './transcode.tokens.js';

export class VideoTooLongError extends Error {
  constructor(
    readonly durationSeconds: number,
    readonly limit: number,
  ) {
    super(`The clip is ${durationSeconds.toFixed(1)}s; the limit is ${limit}s.`);
    this.name = 'VideoTooLongError';
  }
}

@Injectable()
export class TranscodeService {
  private readonly logger = new Logger(TranscodeService.name);

  constructor(
    private readonly store: MediaStore,
    private readonly media: MediaService,
    private readonly storage: StorageService,
    private readonly publication: MediaPublicationService,
    private readonly config: ConfigStore,
    private readonly events: MediaEvents,
    private readonly env: EnvService,
    @Inject(VIDEO_PROBE) private readonly probe: VideoProbePort,
    @Inject(VIDEO_TRANSCODER) private readonly transcoder: VideoTranscoderPort,
    @Inject(AUDIO_PROBE) private readonly audioProbe: AudioProbePort,
    @Inject(AUDIO_TRANSCODER) private readonly audioTranscoder: AudioTranscoderPort,
  ) {}

  async run(mediaId: string): Promise<'transcoded' | 'skipped' | 'rejected'> {
    const row = await this.store.require(mediaId);
    if (row.kind === 'image') return 'skipped';
    if (Object.keys(row.variants).length > 0) {
      // Already done. A redelivery, or a job enqueued twice before the
      // idempotency key existed.
      return 'skipped';
    }
    if (row.status !== 'pending') {
      // A moderator got there first. Redoing the work would be harmless; undoing
      // their decision would not be.
      return 'skipped';
    }

    const scratch = await mkdtemp(join(this.scratchRoot(), 'jeiger-transcode-'));
    try {
      return row.kind === 'audio'
        ? await this.transcodeAudio(row, scratch)
        : await this.transcodeInto(row, scratch);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }

  private async transcodeInto(row: MediaRow, scratch: string): Promise<'transcoded' | 'rejected'> {
    const inputPath = join(scratch, 'source');
    const outputPath = join(scratch, 'output.mp4');
    const posterPath = join(scratch, 'poster.webp');

    // Read before the row is rewritten: `applyTranscode` replaces it.
    const uploaded = row.originalKey;
    await this.storage.getObjectToFile('private', row.originalKey, inputPath);

    const [maxDuration, maxHeight, maxBitrateKbps, posterSecond] = await Promise.all([
      this.config.get('media.max_video_duration_seconds'),
      this.config.get('media.video_max_height'),
      this.config.get('media.video_max_bitrate_kbps'),
      this.config.get('media.video_poster_second'),
    ]);

    const facts = await this.probe.probe(inputPath);
    if (facts.durationSeconds > maxDuration) {
      await this.reject(row, facts.durationSeconds, maxDuration);
      return 'rejected';
    }

    const result = await this.transcoder.transcode({
      inputPath,
      outputPath,
      posterPath,
      maxHeight,
      maxBitrateKbps,
      // A one-second offset into a 0.4s clip produces no frame at all, so the
      // request is clamped to just inside the clip.
      posterSecond: Math.min(posterSecond, Math.max(facts.durationSeconds - 0.1, 0)),
    });

    const mp4Key = variantKey(row.ownerType, row.ownerId, row.id, 'mp4', 'mp4');
    const posterKey = variantKey(row.ownerType, row.ownerId, row.id, 'poster', 'webp');

    await this.storage.putObjectFromFile(
      'private',
      mp4Key,
      outputPath,
      'video/mp4',
      result.mp4.bytes,
    );
    await this.storage.putObjectFromFile(
      'private',
      posterKey,
      posterPath,
      'image/webp',
      result.poster.bytes,
    );

    const variants: MediaVariants = {
      mp4: {
        name: 'mp4',
        key: mp4Key,
        contentType: 'video/mp4',
        bytes: result.mp4.bytes,
        width: result.mp4.width,
        height: result.mp4.height,
        durationSeconds: facts.durationSeconds,
      },
      poster: {
        name: 'poster',
        key: posterKey,
        contentType: 'image/webp',
        bytes: result.poster.bytes,
        width: result.poster.width,
        height: result.poster.height,
      },
    };

    const verdict = await this.media.moderate({
      mediaId: row.id,
      ownerType: row.ownerType,
      ownerId: row.ownerId,
      kind: 'video',
      contentHash: row.contentHash,
      byteSize: row.byteSize,
      width: facts.width,
      height: facts.height,
      durationSeconds: facts.durationSeconds,
      mime: row.originalMime,
      readOriginal: async () => {
        throw new Error('The moderation pipeline may not re-read a video original in-process.');
      },
      /*
       * P85a: a video is moderated on its **poster frame**.
       *
       * That is a real limit and it is stated rather than implied — one frame
       * is looked at, not the timeline, so a clip that is innocuous a second in
       * and not later passes. Frame sampling is a transcode-shaped problem
       * (PRD §12), and the alternative available today was sending a detector
       * nothing at all.
       *
       * `maxWidth` is ignored because there is exactly one poster; it is
       * already a re-encoded WebP well inside any sane ceiling, and the caller
       * checks its size against `maxBytes` regardless.
       */
      readVariant: async () => ({
        data: await readFile(posterPath),
        mimeType: 'image/webp',
        width: result.poster.width,
        height: result.poster.height,
      }),
      // Images only: a poster frame is a picture *of* a video, and matching it
      // against somebody's photograph would be a different claim.
      perceptualHash: null,
    });

    await this.store.applyTranscode(row.id, {
      variants,
      status: verdict.status,
      moderation: verdict,
      sensitive: verdict.sensitive ?? false,
      width: result.mp4.width,
      height: result.mp4.height,
      durationSeconds: Math.round(facts.durationSeconds),
      originalKey: mp4Key,
    });

    if (
      verdict.status === 'approved' &&
      verdict.sensitive !== true &&
      (await this.publication.isPublicOwnerType(row.ownerType))
    ) {
      await this.media.publishRow({ ...row, variants });
    }
    await this.dropOriginal(row.id, uploaded);

    await this.events.changed({
      mediaId: row.id,
      ownerType: row.ownerType,
      ownerId: row.ownerId,
      action: 'transcoded',
      actorId: null,
    });
    this.logger.log(
      `Transcoded media ${row.id}: ${facts.durationSeconds.toFixed(1)}s → ${result.mp4.bytes} bytes (${verdict.status})`,
    );
    return 'transcoded';
  }

  /**
   * P71 · `SOC-2`: a voice note — probe, hold to `media.max_voice_note_seconds`,
   * keep the audio stream alone as AAC, moderate, publish if public (a
   * `conversation` never is, so a voice note is only ever a signed URL).
   */
  private async transcodeAudio(row: MediaRow, scratch: string): Promise<'transcoded' | 'rejected'> {
    const inputPath = join(scratch, 'source');
    const outputPath = join(scratch, 'output.m4a');
    // Read before the row is rewritten: `applyTranscode` replaces it.
    const uploaded = row.originalKey;
    await this.storage.getObjectToFile('private', row.originalKey, inputPath);

    const [maxSeconds, bitrateKbps] = await Promise.all([
      this.config.get('media.max_voice_note_seconds'),
      this.config.get('media.audio_bitrate_kbps'),
    ]);
    const facts = await this.audioProbe.probe(inputPath);
    if (facts.durationSeconds > maxSeconds) {
      await this.reject(row, facts.durationSeconds, maxSeconds, 'audio.too_long');
      return 'rejected';
    }

    const result = await this.audioTranscoder.transcode({ inputPath, outputPath, bitrateKbps });
    const key = variantKey(row.ownerType, row.ownerId, row.id, 'audio', 'm4a');
    await this.storage.putObjectFromFile('private', key, outputPath, 'audio/mp4', result.bytes);

    const variants: MediaVariants = {
      audio: {
        name: 'audio',
        key,
        contentType: 'audio/mp4',
        bytes: result.bytes,
        durationSeconds: facts.durationSeconds,
      },
    };
    const verdict = await this.media.moderate({
      mediaId: row.id,
      ownerType: row.ownerType,
      ownerId: row.ownerId,
      kind: 'audio',
      contentHash: row.contentHash,
      byteSize: row.byteSize,
      width: 0,
      height: 0,
      durationSeconds: facts.durationSeconds,
      mime: row.originalMime,
      readOriginal: async () => {
        throw new Error('The moderation pipeline may not re-read an audio original in-process.');
      },
      // A voice note has no pixels. `null` is what every detector reads as
      // "there is no picture here", which is exactly true.
      readVariant: async () => null,
      perceptualHash: null,
    });

    await this.store.applyTranscode(row.id, {
      variants,
      status: verdict.status,
      moderation: verdict,
      sensitive: verdict.sensitive ?? false,
      width: null,
      height: null,
      durationSeconds: Math.max(1, Math.round(facts.durationSeconds)),
      originalKey: key,
    });
    if (
      verdict.status === 'approved' &&
      verdict.sensitive !== true &&
      (await this.publication.isPublicOwnerType(row.ownerType))
    ) {
      await this.media.publishRow({ ...row, variants });
    }
    await this.dropOriginal(row.id, uploaded);
    await this.events.changed({
      mediaId: row.id,
      ownerType: row.ownerType,
      ownerId: row.ownerId,
      action: 'transcoded',
      actorId: null,
    });
    this.logger.log(
      `Transcoded voice note ${row.id}: ${facts.durationSeconds.toFixed(1)}s → ${result.bytes} bytes (${verdict.status})`,
    );
    return 'transcoded';
  }

  /**
   * A clip over the duration cap.
   *
   * Rejected with the reason on the row rather than deleted, so the uploader is
   * told why and a moderator can see that the platform — not a person — made
   * the call.
   */
  private async reject(
    row: MediaRow,
    duration: number,
    limit: number,
    signal: 'video.too_long' | 'audio.too_long' = 'video.too_long',
  ): Promise<void> {
    await this.store.applyDecision(row.id, 'rejected', {
      status: 'rejected',
      pipeline: 'transcode',
      decidedAt: new Date().toISOString(),
      signals: [
        {
          key: signal,
          detail: new VideoTooLongError(duration, limit).message,
        },
      ],
    });
    await this.events.changed({
      mediaId: row.id,
      ownerType: row.ownerType,
      ownerId: row.ownerId,
      action: 'rejected',
      actorId: null,
    });
  }

  /**
   * The uploaded file, once the row names the served one instead.
   *
   * Quietly: the transcode has succeeded and the row is right, so a failed
   * delete is a stray object for the storage-diet backfill, not a failed job.
   */
  private async dropOriginal(mediaId: string, key: string): Promise<void> {
    try {
      await this.storage.deleteObject('private', key);
    } catch (error) {
      this.logger.warn(
        `Could not drop the original of media ${mediaId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /** `MEDIA_TMP_DIR`, or the platform temporary directory when it is empty. */
  private scratchRoot(): string {
    const configured = this.env.get('MEDIA_TMP_DIR');
    return configured.length > 0 ? configured : tmpdir();
  }
}
