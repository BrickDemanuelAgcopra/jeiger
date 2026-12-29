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
 * P85a added the detector vocabulary (`MEDIA_DETECTORS`) and the pure rule that
 * turns scores into an outcome. `ModerationSignal.key` stays an **open** string
 * even so, because the deterministic rules emit keys of their own — closing the
 * set would exclude the half that needs no model.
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
  /*
   * P90 · `CMS-1`. The images the CMS carries — a homepage band's picture, a
   * page's image block, a social card. The owner id is the CMS document; only
   * `permission.cms.manage` may attach, and it is public
   * (`media.public_owner_types`), because a published page is the most public
   * thing the platform serves. PRD §12 q730 records that an approved image is
   * on the CDN before the document that uses it is published.
   */
  'cms',
  /*
   * P100a · `NET-1`. Feature map §27 row 2: a Pro Network has a logo and a
   * header, and a logo has to be one of the owner's own photos (the P82 rule).
   * Claimed by `NetworkMediaOwnerContributor` (`permission.network.manage`).
   */
  'network',
  /*
   * TASK-282 · `EVT-26`, `BIZ-11`. Paying a venue by QR: the owner id is either
   * a business (its QR Ph code, which the venue's team attaches) or a venue
   * booking payment (the organizer's receipt, attached by its payer while it is
   * due). Never public: organizers who owe the venue see the QR, the payer and
   * the venue's team see a receipt — always through a short-lived signed URL.
   */
  'venue_payment',
  /*
   * TASK-295 · `BIZ-12` D. A permit's proof files (an FDA LTO, a CPR). The owner
   * id is the business, for a seller permit and a product certification alike;
   * its editors and catalogue managers attach. Never public: the business's own
   * team and administrators reviewing permits see them, always through a
   * short-lived signed URL, and the shopper's product page never carries one.
   */
  'permit',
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
export const MEDIA_VARIANT_NAMES = [
  'thumb',
  'small',
  'medium',
  'large',
  'poster',
  'mp4',
  // TASK-172 · q1273: an animated `poster` upload's animated WebP, square.
  'animated',
] as const;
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
    animated: MediaVariantSchema.optional(),
    /** P71: a voice note's one file. Audio has no dimensions, so it is its own shape. */
    audio: AudioVariantSchema.optional(),
  })
  .strict();
export type MediaVariants = z.infer<typeof MediaVariantsSchema>;

/**
 * The upload purposes a client may name. `voice` selects the audio allow-list;
 * `poster` (TASK-172 · q1273) crops square and keeps an animation.
 */
export const MEDIA_UPLOAD_PURPOSES = ['voice', 'poster'] as const;
export const MediaUploadPurposeSchema = z.enum(MEDIA_UPLOAD_PURPOSES);
export type MediaUploadPurpose = z.infer<typeof MediaUploadPurposeSchema>;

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
 *
 * Declared above the moderation schemas rather than below them since P85a,
 * because `ModerationVerdictSchema.labels` reads it at module-evaluation time
 * and a `const` is not hoisted.
 */
export const MediaLabelSchema = z
  .string()
  .min(1)
  .max(MEDIA_LABEL_MAX_LENGTH)
  .regex(/^[a-z0-9][a-z0-9_-]*$/u, 'Expected a lowercase label key');

/**
 * One thing the moderation pipeline noticed.
 *
 * `key` is open on purpose. P17 emits deterministic rule keys
 * (`format.unsupported`, `hash.previously_rejected`, …); P85a's detectors emit
 * the `MEDIA_DETECTORS` keys below with a `score` compared against the
 * `moderation.thresholds` and `moderation.blur_thresholds` config rows. Closing
 * the set would exclude the deterministic half.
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
    /** Which implementation decided — `rules-only`, `detectors` or `console`. */
    pipeline: z.string().min(1),
    decidedAt: IsoDateTimeSchema,
    signals: z.array(ModerationSignalSchema),
    /**
     * Whether the item is shown blurred (P85a's Private Detector).
     *
     * Optional because verdicts written before P85a exist in every database
     * that has ever accepted an upload, and a required field would make each
     * of them unparseable. Absent reads as `false`.
     */
    sensitive: z.boolean().optional(),
    /**
     * What the classifier saw — feature map §17's "food/dish classification".
     *
     * Kept beside the signals rather than on `media.label`, which is the
     * *owner's* word for their own picture. A machine's guess and a person's
     * caption are different claims and must not overwrite one another.
     */
    labels: z.array(MediaLabelSchema).max(16).optional(),
    /** Set when a human in the moderation console made the call. */
    decidedBy: IdSchema.optional(),
    note: z.string().max(2_000).optional(),
  })
  .strict();
export type ModerationVerdict = z.infer<typeof ModerationVerdictSchema>;

/**
 * The detectors `MED-1` names (feature map §17 row 4, §31 row 4) — P85a.
 *
 * Four are a model's judgement about what a picture shows; `stolen_photo` is
 * not, and is here anyway because it reaches the same two thresholds by the
 * same route. It is produced by an exact perceptual-hash match against an item
 * a **different** account uploaded (`perceptual-hash.ts`), so its score is
 * always 1 — a deterministic detector wearing a probabilistic interface, which
 * is worth stating because a reader will otherwise look for the model behind it.
 *
 * Menu Vision is deliberately absent: `menu_vision` is a catalogued flag and
 * feature key whose import is TASK-098's, and a key here would imply a decision
 * this pipeline makes about a menu photograph. It makes none.
 */
export const MEDIA_DETECTORS = [
  'nudity',
  'weapon',
  'qr_code',
  'celebrity',
  'stolen_photo',
] as const;
export const MediaDetectorSchema = z.enum(MEDIA_DETECTORS);
export type MediaDetector = z.infer<typeof MediaDetectorSchema>;

/**
 * Confidence per detector, as both `moderation.thresholds` (hold for a human)
 * and `moderation.blur_thresholds` (show blurred) are shaped.
 *
 * The key stays an open string rather than `MediaDetectorSchema` so that a row
 * written for a detector a later task adds does not make the whole config value
 * unparseable — the same reason `ModerationSignal.key` is open. Unknown keys are
 * ignored by the rule below.
 */
export const ModerationThresholdsSchema = z.record(z.string().min(1), z.number().min(0).max(1));
export type ModerationThresholds = z.infer<typeof ModerationThresholdsSchema>;

/**
 * Whether **any** threshold is set.
 *
 * When none is, the model is not asked at all — P71's rule for Review Before
 * Send, and a stronger statement than "the feature is off": a fresh deployment
 * sends no photograph anywhere, which matters here because unlike every earlier
 * `vision()` caller these are not the caller's own pictures.
 */
export function moderationThresholdsActive(
  thresholds: ModerationThresholds,
  blurThresholds: ModerationThresholds,
): boolean {
  return Object.values(thresholds).some(isSet) || Object.values(blurThresholds).some(isSet);
}

/** Zero is set, and acts on everything; only an absent number is "no rule". */
function isSet(value: number | undefined): boolean {
  return typeof value === 'number';
}

/** What the thresholds concluded about one item. */
export interface MediaModerationOutcome {
  /** Never `rejected`: nothing is decided by a machine until a person says so. */
  readonly status: Extract<MediaStatus, 'approved' | 'pending'>;
  readonly sensitive: boolean;
  readonly signals: readonly ModerationSignal[];
}

/**
 * The threshold rule. Pure, total and monotone in every score.
 *
 * Two acts, and rejection is not one of them. `thresholds` holds the item
 * `pending` so a moderator looks at it; `blurThresholds` marks it `sensitive`
 * so a viewer chooses before seeing it. **Nothing here ever rejects** — P70
 * settled that posture for identity verification ("nothing is decided by a
 * machine until an administrator says so") and a photograph is not a weaker
 * case than a selfie. `rejected` stays the console's and the previously-
 * rejected-bytes rule's.
 *
 * A score under both thresholds produces **no signal**. That is deliberate:
 * `moderation_json` is shown to a moderator and quoted in an appeal, and
 * recording that a model scored somebody's family photograph 0.02 for nudity
 * would make a permanent record of a judgement nobody acted on. The row says
 * what happened, not everything that was considered.
 *
 * The two acts are **independent**, so an item can be held without being
 * blurred — which is what an operator who set `moderation.thresholds` and left
 * `moderation.blur_thresholds` empty asked for. It is not a gap: a held item is
 * `pending` and therefore invisible to everyone but its owner and the console,
 * so the question only arises at the moment a moderator approves it, and that
 * decision carries its own `sensitive`.
 */
export function mediaModerationOutcome(
  scores: Readonly<Record<string, number>>,
  thresholds: ModerationThresholds,
  blurThresholds: ModerationThresholds,
): MediaModerationOutcome {
  const signals: ModerationSignal[] = [];
  let hold = false;
  let sensitive = false;

  for (const detector of MEDIA_DETECTORS) {
    const score = scores[detector];
    if (typeof score !== 'number' || Number.isNaN(score)) continue;

    const holdAt = thresholds[detector];
    const blurAt = blurThresholds[detector];
    const holds = typeof holdAt === 'number' && score >= holdAt;
    const blurs = typeof blurAt === 'number' && score >= blurAt;
    if (!holds && !blurs) continue;

    hold ||= holds;
    sensitive ||= blurs;
    signals.push({
      key: detector,
      score,
      detail: holds ? 'Held for review.' : 'Shown blurred until the viewer asks to see it.',
    });
  }

  return { status: hold ? 'pending' : 'approved', sensitive, signals };
}

/**
 * What the vision prompt is asked to answer: a score per detector and the
 * labels it saw.
 *
 * Parsed **loosely**, for `ModelReviewAnswerSchema`'s reason — a model or a
 * prompt revision that adds a field must not turn every upload into
 * "unavailable". `scores` is a record rather than named fields so that a prompt
 * answering only some detectors is valid; a detector with no score is simply
 * not considered.
 */
export const MediaVisionAnswerSchema = z.looseObject({
  scores: z.record(z.string().min(1), z.number().min(0).max(1)),
  labels: z.array(z.string().max(MEDIA_LABEL_MAX_LENGTH)).max(16).optional(),
});
export type MediaVisionAnswer = z.infer<typeof MediaVisionAnswerSchema>;

/**
 * Read the model's text answer; `null` for anything that is not the shape.
 *
 * `null` is the caller's "unavailable", and unavailable must never mean
 * "approved because the prose was unreadable" — the pipeline's own fail
 * direction decides that, not this function.
 */
export function parseMediaVisionAnswer(text: string): MediaVisionAnswer | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  const result = MediaVisionAnswerSchema.safeParse(parsed);
  return result.success ? result.data : null;
}

/**
 * The labels worth keeping from an answer — §17's "food/dish classification".
 *
 * A label the model invented in prose ("a lovely plate of pasta") is dropped
 * rather than stored: `MediaLabelSchema` is a key, and the vocabulary is the
 * Super Admin's. Dropping is the P84a rule — anything a model names that was
 * not offered reads exactly like something real.
 */
export function mediaLabelsFrom(answer: MediaVisionAnswer): readonly string[] {
  const kept: string[] = [];
  for (const label of answer.labels ?? []) {
    const normalised = label.trim().toLowerCase().replaceAll(/\s+/gu, '_');
    if (!MediaLabelSchema.safeParse(normalised).success) continue;
    if (!kept.includes(normalised)) kept.push(normalised);
  }
  return kept;
}

/** One `media` row as any surface sees it. */
export const MediaSchema = z
  .object({
    id: IdSchema,
    ownerType: MediaOwnerTypeSchema,
    ownerId: IdSchema,
    kind: MediaKindSchema,
    status: MediaStatusSchema,
    /**
     * Whether a viewer is shown this blurred until they ask to see it — the
     * Private Detector's outcome (`MED-1`; P85a).
     *
     * A column rather than something re-derived from `moderation_json` and the
     * live thresholds, because re-deriving would silently blur and unblur
     * everything already uploaded each time an operator moves a number. The
     * decision is made once, when the item is moderated, and stored — the same
     * rule as a cost share's fixed terms (P76) and a match's first-move rule
     * (P67).
     */
    sensitive: z.boolean(),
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
      // TASK-172: an animated poster's animated WebP; strict, so it must be listed here too.
      animated: MediaVariantLinkSchema.optional(),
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
    /**
     * Set or clear the blur (P85a).
     *
     * Separate from `status` because they are separate judgements: "this is
     * allowed here" and "somebody should choose before seeing it" have four
     * combinations and a moderator needs three of them. Omitted leaves whatever
     * the detectors concluded, so approving an item does not quietly unblur it.
     */
    sensitive: z.boolean().optional(),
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

/** A variant as a reader holds it: a public address or a signed one, never both. */
interface PlayableVariant {
  readonly url?: string | undefined;
  readonly signedUrl?: string | undefined;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
}

export interface PlayableVideo {
  readonly url: string;
  /** The poster frame, when the transcode produced one. */
  readonly posterUrl: string | undefined;
  readonly width: number | undefined;
  readonly height: number | undefined;
}

/**
 * The video a page may play from a media item, or `undefined`.
 *
 * Approved and not sensitive, with a transcoded `mp4`: a still can sit behind
 * a cover a reader lifts, a moving picture gets no such half-measure, and
 * `sensitive` absent reads as sensitive. One rule for the web and the phone
 * (TASK-325, TASK-328).
 */
export function playableVideoOf(media: {
  readonly status: string;
  readonly sensitive?: boolean | undefined;
  readonly variants: Readonly<Record<string, PlayableVariant | undefined>>;
}): PlayableVideo | undefined {
  if (media.status !== 'approved' || media.sensitive !== false) return undefined;
  const mp4 = media.variants['mp4'];
  const url = mp4?.url ?? mp4?.signedUrl;
  if (mp4 === undefined || url === undefined) return undefined;
  const poster = media.variants['poster'];
  return {
    url,
    posterUrl: poster?.url ?? poster?.signedUrl,
    width: mp4.width ?? poster?.width,
    height: mp4.height ?? poster?.height,
  };
}
