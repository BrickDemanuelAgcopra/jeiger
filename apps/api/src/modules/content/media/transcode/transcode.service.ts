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

import { mkdtemp, rm } from 'node:fs/promises';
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
import type { VideoProbePort, VideoTranscoderPort } from '../media.types.js';
import { MediaPublicationService } from '../publication.service.js';
import { variantKey } from '../storage-keys.js';
import { VIDEO_PROBE, VIDEO_TRANSCODER } from './transcode.tokens.js';

export class VideoTooLongError extends Error {
  constructor(
    readonly durationSeconds: number,
    readonly limit: number,
  ) {
    super(`The video is ${durationSeconds.toFixed(1)}s; the limit is ${limit}s.`);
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
  ) {}

  async run(mediaId: string): Promise<'transcoded' | 'skipped' | 'rejected'> {
    const row = await this.store.require(mediaId);
    if (row.kind !== 'video') return 'skipped';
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
      return await this.transcodeInto(row, scratch);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }

  private async transcodeInto(
    row: MediaRow,
    scratch: string,
  ): Promise<'transcoded' | 'rejected'> {
    const inputPath = join(scratch, 'source');
    const outputPath = join(scratch, 'output.mp4');
    const posterPath = join(scratch, 'poster.webp');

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
    });

    await this.store.applyTranscode(row.id, {
      variants,
      status: verdict.status,
      moderation: verdict,
      width: result.mp4.width,
      height: result.mp4.height,
      durationSeconds: Math.round(facts.durationSeconds),
    });

    if (
      verdict.status === 'approved' &&
      (await this.publication.isPublicOwnerType(row.ownerType))
    ) {
      await this.media.publishRow({ ...row, variants });
    }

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
   * A clip over the duration cap.
   *
   * Rejected with the reason on the row rather than deleted, so the uploader is
   * told why and a moderator can see that the platform — not a person — made
   * the call.
   */
  private async reject(row: MediaRow, duration: number, limit: number): Promise<void> {
    await this.store.applyDecision(row.id, 'rejected', {
      status: 'rejected',
      pipeline: 'transcode',
      decidedAt: new Date().toISOString(),
      signals: [
        {
          key: 'video.too_long',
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

  /** `MEDIA_TMP_DIR`, or the platform temporary directory when it is empty. */
  private scratchRoot(): string {
    const configured = this.env.get('MEDIA_TMP_DIR');
    return configured.length > 0 ? configured : tmpdir();
  }
}
