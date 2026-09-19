/**
 * The media vocabulary — photos and videos across every entity (`MED-1`).
 *
 * Feature map §17 gives one table for "Photos, Videos & Media" and it spans
 * every surface: a profile album, a business gallery, a product shot, a group
 * cover, an event cover and a review's photos are the same row with a different
 * owner. So this file fixes one shape and one closed set of owners rather than
 * six near-identical ones, which is also what lets `apps/web`'s gallery
 * component and the moderation console be written once.
 *
 * Three things here are deliberately *not* free-form, because each is a
 * boundary something else depends on:
 *
 *  - **`MEDIA_OWNER_TYPES`** is closed. `apps/api`'s `MediaOwnerRegistry` is
 *    keyed by it, and an owner type nobody has claimed denies every write —
 *    so an open string would mean an unowned entity silently accepting uploads.
 *  - **`MEDIA_STATUSES`** is the `pending | approved | rejected` triple the P17
 *    prompt names, and nothing may be served publicly except `approved`.
 *  - **`MediaVariantSchema`** describes one derived file. `variants_json` is a
 *    record of them keyed by variant name, because the set differs by kind (an
 *    image has a thumbnail ladder; a video has `mp4` and `poster`) and by
 *    deployment (`media.image_formats` and `media.image_variants` are config).
 *
 * What is *not* here: the AI detector vocabulary. `moderation_json` carries a
 * `ModerationVerdict` whose `signals` are open, because P85 owns the detectors
 * and naming them now would be inventing a requirement.
 */

import { z } from 'zod';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';

/**
 * What a media item hangs off.
 *
 * Every one is named by feature map §17's first row — "profile, business,
 * product, group cover, event cover, albums, review media" — and each is
 * claimed by the module that owns the entity: `profile` here (P17, an album is
 * the uploader's own), `business` and `product` in P19/P20, `group` in P42,
 * `event` in P43, `review` in P22.
 */
export const MEDIA_OWNER_TYPES = [
  'profile',
  'business',
  'product',
  'group',
  'event',
  'review',
  /*
   * P24 · `SOC-1`, `INB-1`. Feature map §19 row 4 lists "media" among the chat
   * extras and §24 lists "attachments" on a business thread, so a message
   * carries files and they have to hang off something.
   *
   * The owner is the **conversation**, not the message, and that is the whole
   * of the design: a client uploads before it sends, so at upload time the
   * message does not exist and cannot be the owner id. The conversation does,
   * and it is also the right answer to both of this registry's questions —
   * "may this principal attach" and "may this viewer look" are each "is a
   * participant", which is one lookup `modules/social` already makes.
   */
  'conversation',
  /*
   * P70 · `VER-1`. A selfie taken for photo verification. The owner id is the
   * account itself, only that account may attach one, and it is never public:
   * `media.public_owner_types` refuses this type in its schema, so the item is
   * only ever reached through a short-TTL signed URL — by its owner, and by a
   * reviewer holding `permission.verification.review`.
   */
  'verification',
  /*
   * P80 · `SVC-1`. The photos a consumer attaches to a Request-a-Quote project
   * (feature map §21 row 1). The owner id is the project; only its consumer may
   * attach, and only while it is a draft or open. Never public: the consumer and
   * the business team members holding a lead on it see them, through the
   * gallery's signed URLs (`media.public_owner_types` does not list it).
   */
  'service_project',
] as const;

export const MediaOwnerTypeSchema = z.enum(MEDIA_OWNER_TYPES);
export type MediaOwnerType = z.infer<typeof MediaOwnerTypeSchema>;

export function isMediaOwnerType(value: string): value is MediaOwnerType {
  return (MEDIA_OWNER_TYPES as readonly string[]).includes(value);
}

/**
 * Image, video or audio, and nothing else.
 *
 * Decided from the uploaded file's **magic bytes**, never from its extension or
 * its declared `Content-Type` (CLAUDE.md, Media & upload safety), so this is a
 * conclusion the server reached rather than a field a client sets.
 *
 * `audio` is P71's voice note (`SOC-2`). It is only ever produced by an upload
 * whose `purpose` is `voice`: recorders emit audio in containers that sniff as
 * video (`video/webm`, `video/mp4`), so the *purpose* chooses which allow-list
 * the bytes are checked against, and the transcode keeps the audio stream
 * alone (`-vn`) — nothing uploaded is ever served, here as everywhere.
 */
export const MEDIA_KINDS = ['image', 'video', 'audio'] as const;
export const MediaKindSchema = z.enum(MEDIA_KINDS);
export type MediaKind = z.infer<typeof MediaKindSchema>;

/**
 * Where a media item is in the moderation pipeline.
 *
 * `pending` is the state every upload starts in and the state a video stays in
 * until the transcode job has produced something to look at. Only `approved`
 * is served to anyone but the owner and the moderation console.
 */
export const MEDIA_STATUSES = ['pending', 'approved', 'rejected'] as const;
export const MediaStatusSchema = z.enum(MEDIA_STATUSES);
export type MediaStatus = z.infer<typeof MediaStatusSchema>;

/**
 * Feature map §17's "before/after" pairing.
 *
 * A nullable role rather than a boolean pair, so a gallery can render the two
 * side by side and a single photo can carry neither.
 */
export const BEFORE_AFTER_ROLES = ['before', 'after'] as const;
export const BeforeAfterRoleSchema = z.enum(BEFORE_AFTER_ROLES);
export type BeforeAfterRole = z.infer<typeof BeforeAfterRoleSchema>;

/**
 * The variant names the pipeline can produce.
 *
 * `original` is never in `variants_json`: the uploaded bytes live in the
 * private bucket as moderation evidence and are never served, so they have no
 * variant entry and therefore no code path that could hand one out.
 *
 * The image ladder is named rather than numbered because `media.image_variants`
 * is config — a deployment may drop `large` or change every width, and a client
 * that asked for "the 640px one" would break the first time it did.
 */
export const MEDIA_VARIANT_NAMES = ['thumb', 'small', 'medium', 'large', 'poster', 'mp4'] as const;
export const MediaVariantNameSchema = z.enum(MEDIA_VARIANT_NAMES);
export type MediaVariantName = z.infer<typeof MediaVariantNameSchema>;

/** The variants an image gets, in ascending width. Order is the ladder. */
export const IMAGE_VARIANT_NAMES = ['thumb', 'small', 'medium', 'large'] as const;
/** The variants a transcoded video gets. */
export const VIDEO_VARIANT_NAMES = ['mp4', 'poster'] as const;

/**
 * One derived file in object storage.
 *
 * `key` is the object key, not a URL: a URL is minted per request — a short-TTL
 * signed one for a private item, a CDN one for an approved public item — and
 * storing either would mean serving a link that outlived its expiry or leaked
 * an unapproved object.
 */
export const MediaVariantSchema = z
  .object({
    name: MediaVariantNameSchema,
    key: z.string().min(1),
    /** The IANA type the bytes actually are, after re-encoding. */
    contentType: z.string().min(1),
    bytes: z.int().nonnegative(),
    width: z.int().positive(),
    height: z.int().positive(),
    /** Videos only. */
    durationSeconds: z.number().positive().optional(),
  })
  .strict();
export type MediaVariant = z.infer<typeof MediaVariantSchema>;

/**
 * The one variant a voice note gets (P71 · `SOC-2`): AAC in an MP4 container
 * (`audio/mp4`), which every browser and phone JEIGER targets plays. Its own
 * shape rather than an optional width on `MediaVariantSchema`, so an image's
 * dimensions stay required everywhere they are read.
 */
export const AUDIO_VARIANT_NAME = 'audio' as const;
export const AudioVariantSchema = z
  .object({
    name: z.literal(AUDIO_VARIANT_NAME),
    key: z.string().min(1),
    contentType: z.string().min(1),
    bytes: z.int().nonnegative(),
    durationSeconds: z.number().positive(),
  })
  .strict();
export type AudioVariant = z.infer<typeof AudioVariantSchema>;

/**
 * `variants_json` — the produced files, keyed by variant name.
 *
 * `partialRecord`, not `record`: the set is *never* complete. An image has no
 * `mp4` and a video has no `thumb`; a pending video has nothing at all until
 * the transcode finishes; and a small upload produces fewer rungs than a large
 * one, because the ladder clamps rather than upscales. A total record would
 * make every one of those a type error at the only place that builds it.
 */
export const MediaVariantsSchema = z
  .object({
    thumb: MediaVariantSchema.optional(),
    small: MediaVariantSchema.optional(),
    medium: MediaVariantSchema.optional(),
    large: MediaVariantSchema.optional(),
    poster: MediaVariantSchema.optional(),
    mp4: MediaVariantSchema.optional(),
    /** P71: a voice note's one file. Audio has no dimensions, so it is its own shape. */
    audio: AudioVariantSchema.optional(),
  })
  .strict();
export type MediaVariants = z.infer<typeof MediaVariantsSchema>;

/** The upload purposes a client may name. `voice` selects the audio allow-list. */
export const MEDIA_UPLOAD_PURPOSES = ['voice'] as const;
export const MediaUploadPurposeSchema = z.enum(MEDIA_UPLOAD_PURPOSES);
export type MediaUploadPurpose = z.infer<typeof MediaUploadPurposeSchema>;

/**
 * One thing the moderation pipeline noticed.
 *
 * `key` is open on purpose. P17 emits deterministic rule keys
 * (`format.unsupported`, `hash.previously_rejected`, …); P85's detectors will
 * emit `nudity`, `weapon`, `qr_code`, `celebrity` with a `score` compared
 * against the `moderation.thresholds` config row. Closing the set now would
 * either exclude P85's or invent its vocabulary.
 */
export const ModerationSignalSchema = z
  .object({
    key: z.string().min(1),
    /** 0…1 where a detector produced one; absent for a deterministic rule. */
    score: z.number().min(0).max(1).optional(),
    detail: z.string().optional(),
  })
  .strict();
export type ModerationSignal = z.infer<typeof ModerationSignalSchema>;

/**
 * `moderation_json` — what the pipeline concluded and why.
 *
 * The reason is kept whatever the outcome, because "why was this rejected?" is
 * the first question an appeal asks and reconstructing it from logs is not an
 * answer.
 */
export const ModerationVerdictSchema = z
  .object({
    status: MediaStatusSchema,
    /** Which implementation decided — `rules-only` until P85 binds detectors. */
    pipeline: z.string().min(1),
    decidedAt: IsoDateTimeSchema,
    signals: z.array(ModerationSignalSchema),
    /** Set when a human in the moderation console made the call. */
    decidedBy: IdSchema.optional(),
    note: z.string().max(2_000).optional(),
  })
  .strict();
export type ModerationVerdict = z.infer<typeof ModerationVerdictSchema>;

/** Captions and labels are user-visible text; the bounds are what the column holds. */
export const MEDIA_CAPTION_MAX_LENGTH = 500;
export const MEDIA_LABEL_MAX_LENGTH = 60;

/**
 * A label as feature map §17's "labels/categories" column asks for.
 *
 * A key-shaped string rather than an enum: §17 puts the label vocabulary in the
 * Super Admin column and names no values, so inventing a closed list here would
 * ship a product decision. PRD §12 records the question; a later prompt can
 * bind this to a content catalogue without changing the wire shape.
 */
export const MediaLabelSchema = z
  .string()
  .min(1)
  .max(MEDIA_LABEL_MAX_LENGTH)
  .regex(/^[a-z0-9][a-z0-9_-]*$/u, 'Expected a lowercase label key');

/** One `media` row as any surface sees it. */
export const MediaSchema = z
  .object({
    id: IdSchema,
    ownerType: MediaOwnerTypeSchema,
    ownerId: IdSchema,
    kind: MediaKindSchema,
    status: MediaStatusSchema,
    variants: MediaVariantsSchema,
    caption: z.string().max(MEDIA_CAPTION_MAX_LENGTH).nullable(),
    label: MediaLabelSchema.nullable(),
    beforeAfter: BeforeAfterRoleSchema.nullable(),
    position: z.int().nonnegative(),
    viewCount: z.int().nonnegative(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type Media = z.infer<typeof MediaSchema>;

/**
 * A variant with somewhere to fetch it from.
 *
 * Exactly one of the two is set, and which one is the whole of the public/
 * private distinction: `url` is the CDN path of an approved item whose owner
 * type is public; `signedUrl` is a short-TTL bearer URL for everything else.
 * A client renders whichever it was given and never constructs either.
 */
export const MediaVariantLinkSchema = MediaVariantSchema.extend({
  url: z.url().optional(),
  signedUrl: z.url().optional(),
  /** Present with `signedUrl`, so a client knows when to re-fetch the item. */
  expiresAt: IsoDateTimeSchema.optional(),
}).strict();
export type MediaVariantLink = z.infer<typeof MediaVariantLinkSchema>;

/** The audio variant with somewhere to fetch it from — the same exactly-one rule. */
export const AudioVariantLinkSchema = AudioVariantSchema.extend({
  url: z.url().optional(),
  signedUrl: z.url().optional(),
  expiresAt: IsoDateTimeSchema.optional(),
}).strict();
export type AudioVariantLink = z.infer<typeof AudioVariantLinkSchema>;

/** What `GET /media/:id` and every gallery route return. */
export const MediaViewSchema = MediaSchema.extend({
  variants: z
    .object({
      thumb: MediaVariantLinkSchema.optional(),
      small: MediaVariantLinkSchema.optional(),
      medium: MediaVariantLinkSchema.optional(),
      large: MediaVariantLinkSchema.optional(),
      poster: MediaVariantLinkSchema.optional(),
      mp4: MediaVariantLinkSchema.optional(),
      audio: AudioVariantLinkSchema.optional(),
    })
    .strict(),
}).strict();
export type MediaView = z.infer<typeof MediaViewSchema>;

/**
 * The non-file half of a multipart upload.
 *
 * `kind` is absent by design — it is read from the bytes. So is `position`: a
 * new item goes last, and moving it is the reorder endpoint's job, which is the
 * only place the whole ordering is visible at once.
 */
export const MediaUploadSchema = z
  .object({
    ownerType: MediaOwnerTypeSchema,
    ownerId: IdSchema,
    caption: z.string().max(MEDIA_CAPTION_MAX_LENGTH).optional(),
    label: MediaLabelSchema.optional(),
    beforeAfter: BeforeAfterRoleSchema.optional(),
    /** P71: `voice` checks the bytes against the audio allow-list instead. */
    purpose: MediaUploadPurposeSchema.optional(),
  })
  .strict();
export type MediaUpload = z.infer<typeof MediaUploadSchema>;

/**
 * What an owner may change after the fact.
 *
 * The three editable fields and nothing else: status is the moderation
 * pipeline's, position is the reorder endpoint's, and the variants are the
 * pipeline's output. `null` clears a field, which is why each is nullable
 * rather than merely optional.
 */
export const MediaUpdateSchema = z
  .object({
    caption: z.string().max(MEDIA_CAPTION_MAX_LENGTH).nullable().optional(),
    label: MediaLabelSchema.nullable().optional(),
    beforeAfter: BeforeAfterRoleSchema.nullable().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'Nothing to update.');
export type MediaUpdate = z.infer<typeof MediaUpdateSchema>;

/**
 * A reorder: the complete ordering, not a pair of indices.
 *
 * Sending the whole list makes the operation idempotent and lets the server
 * reject a partial one — a "move item 3 to index 1" API cannot tell a stale
 * client from a concurrent edit, and silently reorders somebody else's gallery.
 */
export const MediaReorderSchema = z
  .object({
    mediaIds: z.array(IdSchema).min(1).max(500),
  })
  .strict()
  .refine(
    (value) => new Set(value.mediaIds).size === value.mediaIds.length,
    'An id may appear once.',
  );
export type MediaReorder = z.infer<typeof MediaReorderSchema>;

/**
 * A report of a media item (feature map §17, "Report image/video").
 *
 * `reason` is a key rather than an enum for the reason `MediaLabelSchema` is:
 * the vocabulary is the `report_reasons` content catalogue, which P16 shipped
 * **empty** because no document names a single reason. P25 owns the taxonomy
 * and the case that opens from this.
 */
export const MediaReportSchema = z
  .object({
    reason: z
      .string()
      .min(1)
      .max(60)
      .regex(/^[a-z0-9][a-z0-9_]*$/u, 'Expected a report-reason key'),
    detail: z.string().max(2_000).optional(),
  })
  .strict();
export type MediaReport = z.infer<typeof MediaReportSchema>;

/** A moderator's decision in the console. A rejection must say why. */
export const MediaDecisionSchema = z
  .object({
    status: z.enum(['approved', 'rejected']),
    note: z.string().max(2_000).optional(),
  })
  .strict()
  .refine(
    (value) => value.status !== 'rejected' || (value.note?.trim().length ?? 0) > 0,
    'A rejection must carry a note.',
  );
export type MediaDecision = z.infer<typeof MediaDecisionSchema>;

/**
 * How a gallery is ordered (feature map §17, "Gallery browse … popular photos,
 * slideshow").
 *
 * `position` is the owner's arrangement and is what the gallery and the
 * slideshow use; `popular` is the §17 "popular photos" ranking.
 */
export const GALLERY_ORDERS = ['position', 'popular', 'recent'] as const;
export const GalleryOrderSchema = z.enum(GALLERY_ORDERS);
export type GalleryOrder = z.infer<typeof GalleryOrderSchema>;
