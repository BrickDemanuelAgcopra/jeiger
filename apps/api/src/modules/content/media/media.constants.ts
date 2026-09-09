/**
 * The media pipeline's fixed numbers — the ones that are *not* product rules.
 *
 * CLAUDE.md puts every product rule in the `config` table, and the sizes,
 * formats, durations and bitrates this module enforces are all there
 * (`media.*`, `upload.*`). What is here is the other kind of number: a
 * resource-exhaustion bound, a protocol constant, an audit action name. The
 * distinction is the same one `argon2.constants.ts` and the throttle buckets
 * draw — an administrator tunes a product rule; nobody tunes a ceiling that
 * exists so one request cannot take the process down.
 */

import type { MediaOwnerType } from '@jeiger/contracts';

/**
 * The absolute ceiling multer enforces while the bytes are still arriving.
 *
 * It is **not** `upload.max_video_bytes`, and the two are not redundant.
 * Multer's limit is fixed when the interceptor is constructed, so it cannot see
 * a config row; and it is the only limit that can stop a body *before* it is
 * written to disk. So this is the hard bound — one gigabyte, comfortably above
 * the 512 MB default so an administrator can raise the product rule without a
 * deploy — and `MediaService` enforces the config value on the landed file.
 *
 * A request over this gets 413 from Nest's `transformException`, having written
 * at most this much to the scratch directory.
 */
export const UPLOAD_HARD_CEILING_BYTES = 1_024 * 1_024 * 1_024;

/** One file per request. A multipart body with two is a client bug, not a batch. */
export const UPLOAD_MAX_FILES = 1;

/**
 * How many leading bytes the magic-byte sniff reads.
 *
 * `file-type` documents 4100 as the most any of its detectors needs. Reading
 * the whole file to identify it would mean loading a 512 MB video into memory
 * to find out it is a video.
 */
export const MAGIC_BYTE_SAMPLE_SIZE = 4_100;

/** The queue this module drains, and the one job name on it. */
export const MEDIA_QUEUE = 'media' as const;
export const TRANSCODE_JOB = 'media.transcode';

/**
 * Object-key prefix. Everything this module writes lives under it, in both
 * buckets, which is what makes an erasure sweep and an ops audit a prefix
 * listing rather than a table join.
 */
export const MEDIA_KEY_PREFIX = 'media';

/**
 * `admin_audit` actions (P07). Dotted verbs, so the audit row, the log line and
 * the domain event all say the same word.
 */
export const MEDIA_AUDIT_ACTIONS = {
  approve: 'media.approve',
  reject: 'media.reject',
  delete: 'media.delete',
} as const;

/** `admin_audit.entity_type` for every row this module writes. */
export const MEDIA_AUDIT_ENTITY_TYPE = 'media';

/**
 * How many media items one gallery request may return.
 *
 * A ceiling rather than a page size: `media.max_images_per_entity` already
 * bounds what one entity can hold, so this only matters if that config row is
 * raised to something a single response should not carry.
 */
export const GALLERY_MAX_PAGE_SIZE = 100;

/**
 * The owner type this module claims itself.
 *
 * Every other one belongs to the module that owns the entity (P19 `business`,
 * P20 `product`, P22 `review`, P42 `group`, P43 `event`) and is registered by
 * it. `profile` is claimed here because a profile album's owner *is* the
 * uploader — the rule is `ownerId === principal.id` and needs no table — which
 * is what makes this module usable and testable before P18 exists.
 */
export const SELF_OWNED_OWNER_TYPE: MediaOwnerType = 'profile';
