/* oxlint-disable no-await-in-loop -- uploading variants and sweeping objects are
   sequential on purpose: a burst of parallel PUTs against one prefix is how a
   busy pod turns an upload into a rate-limit error, and a deletion sweep that
   fans out loses the ordering that makes a partial failure diagnosable. */
/**
 * The upload path, and everything that happens to a media item afterwards.
 *
 * The order of operations in {@link ingest} is the whole of MED-1's safety
 * story, and it is deliberate:
 *
 *  1. **Authorise first.** `MediaOwnerRegistry` says whether this principal may
 *     attach media to this entity, and an owner type nobody claimed denies. No
 *     bytes are read, hashed, decoded or stored before that answer.
 *  2. **Count against the per-entity limit** (`media.max_images_per_entity` /
 *     `media.max_videos_per_entity`) — cheap, and refuses before any work.
 *  3. **Sniff the magic bytes.** Never the filename, never the declared
 *     `Content-Type`.
 *  4. **Check the config size limit** for whichever kind the bytes turned out
 *     to be. Multer's own ceiling already stopped anything absurd while the
 *     body was arriving; this is the rule an administrator sets.
 *  5. **Re-encode (image) or accept-and-enqueue (video).** Nothing that was
 *     uploaded is ever served.
 *  6. **Store the variants privately** — and, for a video or a voice note, the
 *     original until its transcode succeeds. An image keeps no original
 *     (TASK-117f): its 2048 px variant is the moderation evidence, and the
 *     uploaded bytes, EXIF and GPS position included, are never stored.
 *  7. **Run the moderation pipeline, then persist.** MED-1 requires moderation
 *     "before content persists or sends", and the row is written with the
 *     verdict already in it — there is no window in which an unmoderated item
 *     exists in the table.
 *  8. **Publish to the CDN only if approved and the owner type is public.**
 *     Publishing moves the variants, so a published item is stored once.
 *
 * The temp file is unlinked in a `finally` on every path, including the ones
 * that throw. A worker or an API pod that leaked one per rejected upload would
 * fill its scratch space over a week of being attacked.
 */

import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, unlink } from 'node:fs/promises';

import { Inject, Injectable, Logger } from '@nestjs/common';
import type {
  BeforeAfterRole,
  MediaKind,
  MediaOwnerType,
  MediaUploadPurpose,
  MediaStatus,
  MediaUpdate,
  MediaVariants,
  ModerationVerdict,
} from '@jeiger/contracts';

import { QueueService } from '../../../infra/queue/queue.service.js';
import { StorageService } from '../../../infra/storage/storage.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import type { Principal } from '../../identity/identity.types.js';
import type { MediaRow } from './entities/media.entity.js';
import {
  ImageDecodeError,
  perceptualHash,
  renderImage,
  renderPoster,
  variantsRecord,
  type ImageFormat,
  type PosterLimits,
  type RenderedVariant,
  type VariantSpec,
} from './image-pipeline.js';
import { MEDIA_QUEUE, TRANSCODE_JOB } from './media.constants.js';
import { MediaEvents } from './media.events.js';
import {
  assertWithinSizeLimit,
  readMagicBytes,
  sniffAllowedAudio,
  sniffAllowedType,
  UploadRejectedError,
} from './media-file.js';
import { MediaStore } from './media.store.js';
import { MODERATION_PIPELINE } from './moderation/moderation.tokens.js';
import type { ModerationPipeline, ModerationPixels, ModerationSubject } from './media.types.js';
import { MediaOwnerRegistry } from './owners/media-owner.registry.js';
import { MediaPublicationService } from './publication.service.js';
import { evidenceKeyOf, originalKey, variantKey } from './storage-keys.js';
import type { TranscodeJob } from './transcode/transcode.job.js';

/**
 * The uploaded file, as multer left it on disk.
 *
 * **Two fields, and the omissions are the point.** multer also hands over
 * `originalname` and `mimetype`, and neither appears here — so no code in this
 * pipeline can reach for the filename or the declared content type even by
 * accident. CLAUDE.md's "never extension/MIME header" rule is a property of
 * this type, not a convention someone has to remember.
 */
export interface MultipartFile {
  readonly path: string;
  readonly size: number;
}

export interface IngestRequest {
  readonly ownerType: MediaOwnerType;
  readonly ownerId: string;
  readonly caption?: string | undefined;
  readonly label?: string | undefined;
  readonly beforeAfter?: BeforeAfterRole | undefined;
  /** P71: `voice` checks the bytes against the audio allow-list and nothing else. */
  readonly purpose?: MediaUploadPurpose | undefined;
}

export class MediaForbiddenError extends Error {
  constructor(readonly ownerType: MediaOwnerType) {
    super(`You may not manage media on this ${ownerType}.`);
    this.name = 'MediaForbiddenError';
  }
}

export class MediaLimitReachedError extends Error {
  constructor(
    readonly kind: MediaKind,
    readonly limit: number,
  ) {
    super(`This entity already holds the maximum of ${limit} ${kind}s.`);
    this.name = 'MediaLimitReachedError';
  }
}

@Injectable()
export class MediaService {
  private readonly logger = new Logger(MediaService.name);

  constructor(
    private readonly store: MediaStore,
    private readonly owners: MediaOwnerRegistry,
    private readonly storage: StorageService,
    private readonly publication: MediaPublicationService,
    private readonly config: ConfigStore,
    private readonly queues: QueueService,
    private readonly events: MediaEvents,
    @Inject(MODERATION_PIPELINE) private readonly moderation: ModerationPipeline,
  ) {}

  /* ------------------------------------------------------------------ upload */

  async ingest(
    principal: Principal,
    request: IngestRequest,
    file: MultipartFile,
  ): Promise<MediaRow> {
    try {
      return await this.ingestFile(principal, request, file);
    } finally {
      await this.discard(file.path);
    }
  }

  private async ingestFile(
    principal: Principal,
    request: IngestRequest,
    file: MultipartFile,
  ): Promise<MediaRow> {
    // 1. Authorisation, before anything is read. A contributor (P50: an event's
    // attendee) may add; `canContribute` is `canManage` for every other owner.
    if (!(await this.owners.canContribute(request.ownerType, request.ownerId, principal))) {
      throw new MediaForbiddenError(request.ownerType);
    }

    // 3. What the bytes actually are. (2 needs the kind, so it follows.)
    const sniffed = await this.sniff(file.path, request.purpose);

    // 2. The per-entity count limit for this kind.
    await this.assertUnderEntityLimit(request.ownerType, request.ownerId, sniffed.kind);

    // 4. The config size limit for this kind.
    assertWithinSizeLimit(
      file.size,
      await this.config.get(
        sniffed.kind === 'image'
          ? 'upload.max_image_bytes'
          : sniffed.kind === 'video'
            ? 'upload.max_video_bytes'
            : 'upload.max_audio_bytes',
      ),
    );

    const contentHash = await hashFile(file.path);
    const mediaId = randomUUID();

    const context = { principal, request, file, sniffed, contentHash, mediaId };
    // TASK-172: a poster is a picture, still or animated — never a video.
    if (request.purpose === 'poster' && sniffed.kind !== 'image') {
      throw new UploadRejectedError({ reason: 'type_not_allowed', mime: sniffed.mime });
    }
    switch (sniffed.kind) {
      case 'image':
        return this.ingestImage(context);
      case 'video':
      case 'audio': {
        // 6a. The original, privately, until the transcode has read it.
        // Streamed rather than buffered: this is the one object that can be
        // half a gigabyte, and `readFile` on it is that much heap per
        // concurrent upload.
        const objectKey = originalKey(request.ownerType, request.ownerId, mediaId, sniffed.ext);
        await this.storage.putObjectFromFile(
          'private',
          objectKey,
          file.path,
          sniffed.mime,
          file.size,
        );
        // A voice note takes the video path: accepted pending, transcoded by
        // `api-worker`, moderated once there is something to look at.
        return this.ingestVideo(context, objectKey);
      }
    }
  }

  /** P71: a `voice` upload is sniffed against the audio list alone; anything else as before. */
  private async sniff(path: string, purpose: MediaUploadPurpose | undefined) {
    const sample = await readMagicBytes(path);
    if (purpose === 'voice') {
      return sniffAllowedAudio(sample, await this.config.get('upload.allowed_audio_mime_types'));
    }
    const [allowedImages, allowedVideos] = await Promise.all([
      this.config.get('upload.allowed_image_mime_types'),
      this.config.get('upload.allowed_video_mime_types'),
    ]);
    return sniffAllowedType(sample, { images: allowedImages, videos: allowedVideos });
  }

  private async ingestImage(input: IngestContext): Promise<MediaRow> {
    const source = await readFile(input.file.path);
    const options = await this.imagePipelineOptions();

    let rendered;
    try {
      rendered =
        input.request.purpose === 'poster'
          ? await renderPoster(source, options, await this.posterLimits(options.variants))
          : await renderImage(source, options);
    } catch (error) {
      // Nothing is in a bucket yet: an image's bytes are stored only once
      // they have been re-encoded.
      throw error instanceof ImageDecodeError
        ? error
        : new ImageDecodeError(String(error), 'undecodable');
    }

    // 6b. Every variant, privately. Promotion to the CDN is a later, separate step.
    const stored: { variant: (typeof rendered.variants)[number]; key: string }[] = [];
    for (const variant of rendered.variants) {
      const key = variantKey(
        input.request.ownerType,
        input.request.ownerId,
        input.mediaId,
        variant.name,
        variant.format,
      );
      await this.storage.putObject('private', key, variant.body, variant.contentType);
      stored.push({ variant, key });
    }

    const largest = rendered.variants.at(-1);
    const variants = variantsRecord(stored);
    const evidence = evidenceKeyOf('image', variants);
    if (evidence === null) {
      // Unreachable while `media.image_variants` keeps its `min(1)`: with no
      // original kept, an image with no variant would be stored nowhere.
      throw new Error('The image pipeline produced no variant; check media.image_variants.');
    }
    return this.persist(input, {
      // TASK-117f: the widest variant stands in for the original. It is what a
      // moderator and an appeal see, erasure sweeps it with the rest, and it
      // carries no EXIF.
      originalKey: evidence,
      variants,
      width: largest?.width ?? rendered.facts.width,
      height: largest?.height ?? rendered.facts.height,
      durationSeconds: null,
      // The moderation subject is measured on the *source*, because that is
      // what was uploaded and what a detector should judge.
      subjectWidth: rendered.facts.width,
      subjectHeight: rendered.facts.height,
      // P85a. Computed from the source for the same reason, and in memory:
      // the variants are right here, so a detector is never handed the
      // original, which still carries its EXIF.
      perceptualHash: await perceptualHash(source, options.maxInputPixels),
      readVariant: async (maxWidth: number) => pickRendered(rendered.variants, maxWidth),
    });
  }

  /**
   * A video is accepted, not processed (P17 prompt: "video accepted then
   * transcoded in `api-worker`").
   *
   * The row is written `pending` with no variants and the job is enqueued. It
   * stays `pending` whatever `moderation.media_review_required` says, because
   * there is nothing to moderate yet — the transcode produces the MP4 and the
   * poster, and the pipeline runs against those.
   *
   * P71: a voice note (`audio`) takes the same path — the transcode produces
   * its one AAC file.
   */
  private async ingestVideo(input: IngestContext, objectKey: string): Promise<MediaRow> {
    const row = await this.store.insertAtEnd({
      // The id the object keys were built from, not one the database invents:
      // the original is already at `media/<owner>/<id>/original.<ext>`.
      id: input.mediaId,
      ownerType: input.request.ownerType,
      ownerId: input.request.ownerId,
      kind: input.sniffed.kind,
      status: 'pending',
      // P85a: both are decided after the transcode, against the poster frame.
      sensitive: false,
      perceptualHash: null,
      variants: {},
      caption: input.request.caption ?? null,
      label: input.request.label ?? null,
      beforeAfter: input.request.beforeAfter ?? null,
      moderation: null,
      // Until the transcode succeeds; then the served file takes its place.
      originalKey: objectKey,
      originalMime: input.sniffed.mime,
      contentHash: input.contentHash,
      byteSize: input.file.size,
      width: null,
      height: null,
      durationSeconds: null,
      published: false,
      uploadedBy: input.principal.id,
    });

    const job: TranscodeJob = { mediaId: row.id };
    await this.queues.add(MEDIA_QUEUE, TRANSCODE_JOB, job, {
      // The media id makes the job idempotent: a retried request or a
      // redelivered event enqueues the same transcode once.
      idempotencyKey: `${TRANSCODE_JOB}:${row.id}`,
    });

    await this.events.changed({
      mediaId: row.id,
      ownerType: row.ownerType,
      ownerId: row.ownerId,
      action: 'created',
      actorId: input.principal.id,
    });
    return row;
  }

  /** 7 and 8: moderate, write the row with the verdict in it, then publish. */
  private async persist(
    input: IngestContext,
    produced: {
      readonly originalKey: string;
      readonly variants: MediaVariants;
      readonly width: number;
      readonly height: number;
      readonly durationSeconds: number | null;
      readonly subjectWidth: number;
      readonly subjectHeight: number;
      readonly perceptualHash: string | null;
      readonly readVariant: ModerationSubject['readVariant'];
    },
  ): Promise<MediaRow> {
    const verdict = await this.moderate({
      mediaId: input.mediaId,
      ownerType: input.request.ownerType,
      ownerId: input.request.ownerId,
      kind: input.sniffed.kind,
      contentHash: input.contentHash,
      byteSize: input.file.size,
      width: produced.subjectWidth,
      height: produced.subjectHeight,
      durationSeconds: produced.durationSeconds,
      mime: input.sniffed.mime,
      readOriginal: async () => readFile(input.file.path),
      readVariant: produced.readVariant,
      perceptualHash: produced.perceptualHash,
    });

    /*
     * P85a: a sensitive item is never promoted to the public bucket.
     *
     * Without this the blur would be a convention a client honours, and a CDN
     * URL — which is a stable, unsigned, shareable link — would defeat it
     * entirely. Keeping the bytes behind a short-TTL signed URL is what makes
     * "shown blurred until the viewer asks" a property of the platform rather
     * than a request to the browser.
     */
    const publishable =
      verdict.status === 'approved' &&
      verdict.sensitive !== true &&
      (await this.publication.isPublicOwnerType(input.request.ownerType));

    const row = await this.store.insertAtEnd({
      id: input.mediaId,
      ownerType: input.request.ownerType,
      ownerId: input.request.ownerId,
      kind: input.sniffed.kind,
      status: verdict.status,
      sensitive: verdict.sensitive ?? false,
      perceptualHash: produced.perceptualHash,
      variants: produced.variants,
      caption: input.request.caption ?? null,
      label: input.request.label ?? null,
      beforeAfter: input.request.beforeAfter ?? null,
      moderation: verdict,
      originalKey: produced.originalKey,
      originalMime: input.sniffed.mime,
      contentHash: input.contentHash,
      byteSize: input.file.size,
      width: produced.width,
      height: produced.height,
      durationSeconds: produced.durationSeconds,
      published: false,
      uploadedBy: input.principal.id,
    });

    if (publishable) await this.publishRow(row);

    await this.events.changed({
      mediaId: row.id,
      ownerType: row.ownerType,
      ownerId: row.ownerId,
      action: 'created',
      actorId: input.principal.id,
    });
    return row;
  }

  /* -------------------------------------------------------------- moderation */

  /**
   * Run the pipeline, and treat a failure as `pending`.
   *
   * Fail-safe rather than fail-open: a detector that is down must not approve,
   * and must not reject either — a rejection is a user-visible accusation, and
   * one caused by an outage is worse than a photo that waits for a moderator.
   */
  async moderate(subject: ModerationSubject): Promise<ModerationVerdict> {
    try {
      const outcome = await this.moderation.run(subject);
      return {
        status: outcome.status,
        pipeline: this.moderation.name,
        decidedAt: new Date().toISOString(),
        signals: [...outcome.signals],
        // Only written when true, so a verdict from a deployment with no
        // detectors is byte for byte the shape P17 wrote.
        ...(outcome.sensitive === true ? { sensitive: true } : {}),
        ...(outcome.labels !== undefined && outcome.labels.length > 0
          ? { labels: [...outcome.labels] }
          : {}),
      };
    } catch (error) {
      this.logger.error(
        `The moderation pipeline failed for media ${subject.mediaId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return {
        status: 'pending',
        pipeline: this.moderation.name,
        decidedAt: new Date().toISOString(),
        signals: [{ key: 'pipeline.unavailable', detail: 'The pipeline could not be run.' }],
      };
    }
  }

  /**
   * A moderator's decision from the console.
   *
   * Approval publishes if the owner type is public; rejection unpublishes,
   * which is why `published` is a stored column rather than a derivation — an
   * item can have been on the CDN and stop being.
   */
  async decide(
    mediaId: string,
    status: Extract<MediaStatus, 'approved' | 'rejected'>,
    moderatorId: string,
    note: string | undefined,
    sensitive?: boolean,
  ): Promise<MediaRow> {
    const row = await this.store.require(mediaId);
    /*
     * P85a: omitting `sensitive` keeps whatever the detectors concluded.
     *
     * Approving an item and un-blurring it are separate judgements, so
     * approving must not quietly clear a blur a detector set — a moderator who
     * decides a photograph is allowed here has not thereby decided everybody
     * should see it without being asked.
     */
    const nextSensitive = sensitive ?? row.sensitive;
    const verdict: ModerationVerdict = {
      status,
      pipeline: 'console',
      decidedAt: new Date().toISOString(),
      signals: [],
      decidedBy: moderatorId,
      ...(nextSensitive ? { sensitive: true } : {}),
      ...(note === undefined ? {} : { note }),
    };

    const publishable =
      status === 'approved' &&
      !nextSensitive &&
      (await this.publication.isPublicOwnerType(row.ownerType));
    const updated = { ...row, status, sensitive: nextSensitive, moderation: verdict };

    if (!publishable) {
      // Before the decision is written. `media_published_check` refuses a
      // rejected row that still says published, so recording the rejection
      // first failed on PostgreSQL for every published item (found in the
      // review of PR #93); and if this throws, the row keeps its old decision
      // and the moderator's retry repeats the whole unpublish. Run whatever
      // `published` says: an unpublish interrupted before its mark, or one by
      // a pod from before TASK-117f, can leave public copies behind (B2).
      await this.unpublishRow(updated);
    }
    await this.store.applyDecision(mediaId, status, verdict, nextSensitive);
    if (publishable) await this.publishRow(updated);

    await this.events.changed({
      mediaId,
      ownerType: row.ownerType,
      ownerId: row.ownerId,
      action: status === 'approved' ? 'approved' : 'rejected',
      actorId: moderatorId,
      actorType: 'admin',
    });
    return updated;
  }

  /* ------------------------------------------------------------ edit, delete */

  async update(principal: Principal, mediaId: string, changes: MediaUpdate): Promise<MediaRow> {
    const row = await this.requireManageable(principal, mediaId);
    await this.store.updateDetails(mediaId, changes);
    await this.events.changed({
      mediaId,
      ownerType: row.ownerType,
      ownerId: row.ownerId,
      action: 'updated',
      actorId: principal.id,
    });
    return { ...row, ...changes };
  }

  /**
   * Delete an item, and reach storage while doing it.
   *
   * Objects first, row second. The other order leaves objects nobody can find:
   * the keys are in `variants_json`, so a deleted row is a leak with no
   * inventory. This order can leave a row whose objects are gone, which is
   * visible, diagnosable and fixable.
   */
  async remove(principal: Principal, mediaId: string): Promise<void> {
    const row = await this.requireManageable(principal, mediaId);
    await this.deleteRowAndObjects(row);
    await this.events.changed({
      mediaId,
      ownerType: row.ownerType,
      ownerId: row.ownerId,
      action: 'deleted',
      actorId: principal.id,
    });
  }

  /**
   * The same sweep, for the moderation console and the erasure job.
   *
   * Swept again once the row is gone (prod review of PR #93, nit 3): a
   * moderator's unpublish running at the same moment can copy a variant back
   * into the private bucket after the first sweep, and with the row deleted
   * nothing would ever know that object was there.
   */
  async deleteRowAndObjects(row: MediaRow): Promise<void> {
    await this.publication.deleteObjects(row);
    await this.store.deleteReportsFor(row.id);
    await this.store.deleteRow(row.id);
    await this.publication.deleteObjects(row);
  }

  /**
   * Rewrite a gallery's order.
   *
   * The submitted list must be exactly the gallery's items — no more, no fewer.
   * A partial list is a stale client, and applying it would silently push
   * everything it omitted to the end.
   */
  async reorder(
    principal: Principal,
    ownerType: MediaOwnerType,
    ownerId: string,
    mediaIds: readonly string[],
  ): Promise<void> {
    if (!(await this.owners.canManage(ownerType, ownerId, principal))) {
      throw new MediaForbiddenError(ownerType);
    }

    const current = await this.store.gallery({
      ownerType,
      ownerId,
      limit: mediaIds.length + 1,
    });
    const currentIds = new Set(current.map((row) => row.id));
    const submitted = new Set(mediaIds);

    if (currentIds.size !== submitted.size || [...currentIds].some((id) => !submitted.has(id))) {
      throw new MediaReorderMismatchError(currentIds.size, submitted.size);
    }

    await this.store.reorder(ownerType, ownerId, mediaIds);
    await this.events.changed({
      mediaId: mediaIds[0] ?? ownerId,
      ownerType,
      ownerId,
      action: 'reordered',
      actorId: principal.id,
    });
  }

  /* ------------------------------------------------------------------ shared */

  /**
   * Put every variant in the public bucket and remember that we did.
   *
   * Copy, mark, then — only once `media.publish_moves_variants` is on — drop
   * the private copies (TASK-117f). A crash at any point leaves the row
   * readable from the bucket its `published` names: before the mark both
   * buckets hold the bytes and the row says private; after it, the public
   * copies exist. A retry repeats each step harmlessly.
   */
  async publishRow(row: MediaRow): Promise<void> {
    await this.publication.publish(row);
    await this.store.markPublished(row.id, true);
    row.published = true;
    if (await this.publication.movesVariants()) {
      await this.publication.dropPrivateCopies(row);
    }
  }

  /**
   * {@link publishRow} in reverse: copy back what the private bucket lacks,
   * delete the public copies, and only then mark the row private.
   *
   * Marked last (prod review of PR #93, B2), so a failure anywhere leaves the
   * row saying published, and the next decision retries the whole unpublish
   * rather than skipping it: the restore copies nothing the second time, and
   * the delete repeats.
   */
  async unpublishRow(row: MediaRow): Promise<void> {
    await this.publication.restorePrivateCopies(row);
    await this.publication.unpublish(row);
    if (row.published) await this.store.markPublished(row.id, false);
    row.published = false;
  }

  /**
   * The item, if this principal may change or delete it: a manager of the
   * gallery, or — since P50 — the person who uploaded it while they may still
   * contribute to it.
   */
  async requireManageable(principal: Principal, mediaId: string): Promise<MediaRow> {
    const row = await this.store.require(mediaId);
    const ownUpload =
      row.uploadedBy === principal.id &&
      (await this.owners.canContribute(row.ownerType, row.ownerId, principal));
    if (!ownUpload && !(await this.owners.canManage(row.ownerType, row.ownerId, principal))) {
      throw new MediaForbiddenError(row.ownerType);
    }
    return row;
  }

  /**
   * TASK-172 · q1273: the animated poster's caps, and its side — the ladder's
   * `medium` rung, which is what an event page draws a poster at.
   */
  private async posterLimits(variants: readonly VariantSpec[]): Promise<PosterLimits> {
    const [maxFrames, maxAnimatedPixels] = await Promise.all([
      this.config.get('media.max_animated_frames'),
      this.config.get('media.max_animated_pixels'),
    ]);
    const medium = variants.find((spec) => spec.name === 'medium') ?? variants.at(-1);
    return { maxFrames, maxAnimatedPixels, animatedSide: medium?.width ?? 640 };
  }

  async imagePipelineOptions(): Promise<{
    variants: readonly VariantSpec[];
    formats: readonly ImageFormat[];
    quality: number;
    maxDimension: number;
    maxInputPixels: number;
  }> {
    const [variants, formats, quality, maxDimension, maxInputPixels] = await Promise.all([
      this.config.get('media.image_variants'),
      this.config.get('media.image_formats'),
      this.config.get('media.image_quality'),
      this.config.get('media.max_image_dimension'),
      this.config.get('upload.max_image_pixels'),
    ]);
    return { variants, formats, quality, maxDimension, maxInputPixels };
  }

  private async assertUnderEntityLimit(
    ownerType: MediaOwnerType,
    ownerId: string,
    kind: MediaKind,
  ): Promise<void> {
    const limit = await this.config.get(
      kind === 'image'
        ? 'media.max_images_per_entity'
        : kind === 'video'
          ? 'media.max_videos_per_entity'
          : 'media.max_audio_per_entity',
    );
    if ((await this.store.countFor(ownerType, ownerId, kind)) >= limit) {
      throw new MediaLimitReachedError(kind, limit);
    }
  }

  private async discard(path: string): Promise<void> {
    try {
      await unlink(path);
    } catch (error) {
      // ENOENT means multer never wrote it, or something already cleaned up.
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') {
        this.logger.warn(`Could not remove the upload scratch file ${path}: ${String(error)}`);
      }
    }
  }
}

export class MediaReorderMismatchError extends Error {
  constructor(
    readonly expected: number,
    readonly received: number,
  ) {
    super(
      `A reorder must list every item in the gallery: ${expected} expected, ${received} submitted.`,
    );
    this.name = 'MediaReorderMismatchError';
  }
}

interface IngestContext {
  readonly principal: Principal;
  readonly request: IngestRequest;
  readonly file: MultipartFile;
  readonly sniffed: { readonly mime: string; readonly ext: string; readonly kind: MediaKind };
  readonly contentHash: string;
  readonly mediaId: string;
}

/**
 * The variant a detector is shown, chosen from the ones just rendered (P85a).
 *
 * `MEDIA_PIXELS.pickVariant`'s rule, and deliberately not that port: at this
 * point in the flow the row does not exist yet, so there is nothing for a
 * port that reads rows to find — while the bytes themselves are right here in
 * memory, already re-encoded and already stripped of their EXIF.
 *
 * Clamps rather than upscales: the widest rung at or below `maxWidth`, and
 * failing that the narrowest there is. A small upload simply has fewer rungs.
 */
function pickRendered(
  variants: readonly RenderedVariant[],
  maxWidth: number,
): ModerationPixels | null {
  if (variants.length === 0) return null;
  const ladder = variants.toSorted((left, right) => left.width - right.width);
  const chosen = ladder.findLast((variant) => variant.width <= maxWidth) ?? ladder[0];
  if (chosen === undefined) return null;
  return {
    data: chosen.body,
    mimeType: chosen.contentType,
    width: chosen.width,
    height: chosen.height,
  };
}

/** sha-256 of the uploaded bytes, streamed — the file may be half a gigabyte. */
async function hashFile(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}
