/**
 * Reviews, ratings and their aggregates (`REV-1`, feature map §16).
 *
 * Three things in this file are decisions rather than transcription, and each
 * is stated here so a reader does not have to reconstruct it from the schemas.
 *
 * **One review per person per entity.** `UNIQUE (entity_type, entity_id,
 * user_id)` in the migration, and a second submission is an edit rather than a
 * second row. That is what makes the aggregate an average over *people* — the
 * number a card renders — instead of an average over submissions, which one
 * enthusiastic reviewer can move on their own. It also gives the P20 masonry
 * card's `rate` action somewhere to land: tapping four stars twice is a person
 * changing their mind, not two opinions.
 *
 * **A rating may stand without words.** `text` is nullable, and
 * `review.min_length` is checked only when text is present. `HOME-3`'s card
 * action sends a bare star, and the alternatives are both worse: refusing it
 * makes the masonry's star icon dead until somebody opens a form, and giving
 * stars their own table produces two averages of the same thing — which PRD §12
 * question 62 already ruled out, because "two averages computed in two places
 * would eventually disagree in public".
 *
 * **The threshold is a function, not a rule three surfaces re-implement.**
 * Feature map §16 asks for a "minimum-threshold before display"; `REV-1` owns
 * it. {@link visibleAggregate} is that rule, exported so the API, the web card
 * and the mobile card cannot disagree about whether a business with two
 * five-star reviews shows a five.
 */

import { z } from 'zod';
import type { ContentCatalog } from './content-catalogs.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';

/**
 * What may be reviewed.
 *
 * `REV-1` verbatim: "businesses, products, events, groups". Wider than
 * `COLLECTION_ENTITY_TYPES` by exactly one — a group is something you belong
 * to and can have an opinion about, and feature map §16's last-but-two row
 * asks for a "Group average rating" specifically.
 *
 * Each type is claimed by the module that owns the entity, through
 * `ContentSubjectRegistry` in `apps/api`. A type nobody has claimed refuses
 * every review, which is what stops a review being written against an id whose
 * visibility and ownership nothing can answer for.
 */
export const REVIEW_ENTITY_TYPES = ['business', 'product', 'event', 'group'] as const;
export const ReviewEntityTypeSchema = z.enum(REVIEW_ENTITY_TYPES);
export type ReviewEntityType = z.infer<typeof ReviewEntityTypeSchema>;

export function isReviewEntityType(value: string): value is ReviewEntityType {
  return (REVIEW_ENTITY_TYPES as readonly string[]).includes(value);
}

/**
 * Where a review is in its life.
 *
 * `published` is the ordinary state — reviews are not held for moderation by
 * default, because `review.review_required` is the posture switch and defaults
 * off, the same argument `product.review_required` and
 * `moderation.media_review_required` both make. `pending` is what that switch
 * produces and what an appealed removal returns to. `removed` is a moderator's
 * decision and keeps the row: the aggregate must be recomputed without it, and
 * a deleted row would leave nothing for `TS-1`'s appeal to point at.
 *
 * A review the *author* deletes is a real delete, not this. Somebody
 * withdrawing their own opinion is not a moderation outcome, and keeping the
 * text would be keeping personal data they asked to be rid of.
 */
export const REVIEW_STATUSES = ['published', 'pending', 'removed'] as const;
export const ReviewStatusSchema = z.enum(REVIEW_STATUSES);
export type ReviewStatus = z.infer<typeof ReviewStatusSchema>;

/** The one status the public sees and the aggregate counts. */
export const PUBLIC_REVIEW_STATUSES: readonly ReviewStatus[] = ['published'];

/**
 * Sorting — feature map §16 row 2, "default/recency/highest/lowest", verbatim.
 *
 * `default` is deliberately its own value rather than an alias for one of the
 * other three: the Super Admin column owns the "Ranking algorithm", so what
 * `default` *means* is allowed to change without every stored client
 * preference changing with it. Today it is helpful votes then recency, which
 * is the only ordering the documents' words support.
 */
export const REVIEW_SORTS = ['default', 'recency', 'highest', 'lowest'] as const;
export const ReviewSortSchema = z.enum(REVIEW_SORTS);
export type ReviewSort = z.infer<typeof ReviewSortSchema>;

/**
 * A reply's audience — feature map §16, "Public reply / private reply".
 *
 * A `public` reply is part of the review thread everyone reads. A `private` one
 * is a message from the owner to the reviewer, and is readable by exactly those
 * two plus a moderator working the queue. It is *not* a DM: `SOC-1`'s
 * conversations are P24's, and threading an owner's reply into an inbox that
 * does not exist yet would be inventing a requirement.
 */
export const REPLY_VISIBILITIES = ['public', 'private'] as const;
export const ReplyVisibilitySchema = z.enum(REPLY_VISIBILITIES);
export type ReplyVisibility = z.infer<typeof ReplyVisibilitySchema>;

/**
 * The "what people liked / went wrong" taxonomy (feature map §16, last row but
 * two).
 *
 * These are the two `CONTENT_CATALOGS` a review's tags are drawn from, so the
 * vocabulary is administrator content and the *shape* is code — the split
 * `notification_templates` and every other catalogue already make. Both ship
 * empty: no design document names a single category, and seeding "Great music"
 * would be writing product copy and shipping it as behaviour.
 *
 * The feature map assigns the row to group and event reviews. That is enforced
 * by {@link FEEDBACK_ELIGIBLE_ENTITY_TYPES} rather than by a comment.
 */
export const REVIEW_FEEDBACK_KINDS = ['liked', 'went_wrong'] as const;
export const ReviewFeedbackKindSchema = z.enum(REVIEW_FEEDBACK_KINDS);
export type ReviewFeedbackKind = z.infer<typeof ReviewFeedbackKindSchema>;

/**
 * The catalogue each kind reads. Keeps the two names in one place.
 *
 * Typed as `ContentCatalog`, so a kind whose catalogue is not in
 * `CONTENT_CATALOGS` is a compile error rather than a tag an administrator
 * could never define a vocabulary for.
 */
export const REVIEW_FEEDBACK_CATALOGS: Readonly<Record<ReviewFeedbackKind, ContentCatalog>> = {
  liked: 'review_liked',
  went_wrong: 'review_went_wrong',
};

/**
 * Which reviews may carry feedback tags.
 *
 * Feature map §16 puts the taxonomy on the row about group averages and event
 * analytics; a business or product review gets stars, words and photos. Wider
 * would be inventing a requirement, and the two catalogues are empty anyway, so
 * this costs nothing to widen later.
 */
export const FEEDBACK_ELIGIBLE_ENTITY_TYPES: readonly ReviewEntityType[] = ['event', 'group'];

/*
 * ---------------------------------------------------------------------------
 * Bounds
 * ---------------------------------------------------------------------------
 */

/**
 * The absolute bounds a payload may not exceed, whatever the configuration says.
 *
 * `review.rating_scale_max`, `review.min_length` and `review.max_length` are
 * config rows an administrator sets; these are the ceilings the *schema* holds,
 * so a misconfigured row cannot become a way to write a megabyte into a column
 * or a rating of 400 into an aggregate. The migration's `CHECK` is written from
 * these, not from the configured values — a `CHECK` cannot be re-evaluated when
 * a config row changes, and one that lagged behind would refuse legal writes.
 */
export const RATING_FLOOR = 1;
export const RATING_CEILING = 10;
/** The scale `REV-1` states, and the default of `review.rating_scale_max`. */
export const DEFAULT_RATING_SCALE_MAX = 5;
export const REVIEW_TEXT_CEILING = 10_000;
export const REPLY_TEXT_CEILING = 5_000;

export const RatingSchema = z.int().min(RATING_FLOOR).max(RATING_CEILING);
export type Rating = z.infer<typeof RatingSchema>;

/*
 * ---------------------------------------------------------------------------
 * Shapes
 * ---------------------------------------------------------------------------
 */

export const ReviewEntityRefSchema = z
  .object({
    entityType: ReviewEntityTypeSchema,
    entityId: IdSchema,
  })
  .strict();
export type ReviewEntityRef = z.infer<typeof ReviewEntityRefSchema>;

/** One tag on one review. */
export const ReviewFeedbackTagSchema = z
  .object({
    kind: ReviewFeedbackKindSchema,
    /** A `catalog_items.key` in the matching catalogue. */
    key: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .regex(/^[a-z0-9][a-z0-9_-]*$/u, 'Expected a catalogue key'),
  })
  .strict();
export type ReviewFeedbackTag = z.infer<typeof ReviewFeedbackTagSchema>;

export const ReviewReplySchema = z
  .object({
    id: IdSchema,
    reviewId: IdSchema,
    authorId: IdSchema,
    visibility: ReplyVisibilitySchema,
    body: z.string().trim().min(1).max(REPLY_TEXT_CEILING),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
    editedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type ReviewReply = z.infer<typeof ReviewReplySchema>;

/*
 * ---------------------------------------------------------------------------
 * Sport-specific review criteria — TASK-243h (`REV-4`; PRD §12 q1350, ADR-181 §5)
 * ---------------------------------------------------------------------------
 *
 * A review of a golf course or a bowling center may rate what the research
 * names for that sport, beside the one overall star rating. Which criteria a
 * writer may rate is the booking's answer, never the writer's: a finished
 * booking at the venue (organized or attended) opens the sport's whole set and
 * is "played"; a cancelled one opens only the service criteria, so somebody
 * who never played can still say how they were treated without being marked
 * as having played. The criteria are the **venue's**: an organizer is reviewed
 * as an event or a group, which never takes them.
 */

/** Every criterion either sport rates; the vocabulary `review_criteria_ratings` CHECKs. */
export const REVIEW_CRITERIA = [
  'course_condition',
  'greens',
  'pace_of_play',
  'facilities',
  'lanes_equipment',
  'scoring',
  'cleanliness',
  'atmosphere',
  'staff',
  'booking_accuracy',
  'value',
] as const;
export const ReviewCriterionSchema = z.enum(REVIEW_CRITERIA);
export type ReviewCriterion = z.infer<typeof ReviewCriterionSchema>;

/** Golf: the research's seven, in its order. */
export const GOLF_REVIEW_CRITERIA = [
  'course_condition',
  'greens',
  'pace_of_play',
  'staff',
  'facilities',
  'booking_accuracy',
  'value',
] as const satisfies readonly ReviewCriterion[];

/** Bowling: the research's seven, in its order. */
export const BOWLING_REVIEW_CRITERIA = [
  'lanes_equipment',
  'scoring',
  'cleanliness',
  'staff',
  'atmosphere',
  'booking_accuracy',
  'value',
] as const satisfies readonly ReviewCriterion[];

/** What a writer whose booking was cancelled may still rate: how they were served. */
export const SERVICE_REVIEW_CRITERIA = [
  'staff',
  'booking_accuracy',
] as const satisfies readonly ReviewCriterion[];

/** The seeded venue types (`VENUE_TYPE_SEED_GOLF_BOWLING`) that carry criteria. */
export const VENUE_REVIEW_CRITERIA: Readonly<Record<string, readonly ReviewCriterion[]>> = {
  'golf-course': GOLF_REVIEW_CRITERIA,
  'bowling-center': BOWLING_REVIEW_CRITERIA,
};

/**
 * The criteria a writer may rate: the venue type's whole set when the booking
 * was played, its service criteria when it was cancelled, none for a type
 * without a set (or no type).
 */
export function reviewCriteriaFor(
  venueTypeKey: string | null | undefined,
  played: boolean,
): readonly ReviewCriterion[] {
  const set = venueTypeKey == null ? undefined : VENUE_REVIEW_CRITERIA[venueTypeKey];
  if (set === undefined) return [];
  if (played) return set;
  return set.filter((key) => (SERVICE_REVIEW_CRITERIA as readonly string[]).includes(key));
}

export const ReviewCriterionRatingSchema = z
  .object({ key: ReviewCriterionSchema, rating: RatingSchema })
  .strict();
export type ReviewCriterionRating = z.infer<typeof ReviewCriterionRatingSchema>;

/** `GET /reviews/business/:id/criteria`: what the asking writer may rate here. */
export const ReviewCriteriaEligibilitySchema = z
  .object({
    criteria: z.array(ReviewCriterionSchema),
    /** True when a finished booking verifies the writer; false for service feedback only. */
    played: z.boolean(),
  })
  .strict();
export type ReviewCriteriaEligibility = z.infer<typeof ReviewCriteriaEligibilitySchema>;

/**
 * Why these ratings may not be written, or null: each key once, each one a
 * criterion this writer may rate.
 */
export function reviewCriteriaRefusal(
  ratings: readonly { readonly key: string }[],
  allowed: readonly string[],
): string | null {
  const seen = new Set<string>();
  for (const { key } of ratings) {
    if (seen.has(key)) return `“${key}” is rated twice.`;
    seen.add(key);
    if (!allowed.includes(key)) return `“${key}” is not something you can rate here.`;
  }
  return null;
}

export const ReviewSchema = z
  .object({
    id: IdSchema,
    entityType: ReviewEntityTypeSchema,
    entityId: IdSchema,
    userId: IdSchema,
    rating: RatingSchema,
    /** Null for a rating with no words — see the file header. */
    text: z.string().trim().max(REVIEW_TEXT_CEILING).nullable(),
    /** `MED-1` media ids whose owner is `(review, this id)`, in display order. */
    mediaIds: z.array(IdSchema),
    status: ReviewStatusSchema,
    /**
     * `REV-2`'s recommended/not-recommended split, defaulting to **true**.
     *
     * The P22 prompt says `recommended bool default true`, and P85 owns the
     * fake-review detector that may set it false. Until then every review is
     * recommended, which is the honest state: nothing has assessed it.
     */
    recommended: z.boolean(),
    helpfulCount: z.int().nonnegative(),
    feedback: z.array(ReviewFeedbackTagSchema),
    /** Replies the asking principal may see — public ones, plus their own private thread. */
    replies: z.array(ReviewReplySchema),
    /** Whether the asking principal has already voted this review helpful. */
    votedHelpful: z.boolean().optional(),
    /** TASK-241g (`REV-4`): booked through JEIGER and the booking ended. Absent: flag off. */
    verifiedBooking: z.boolean().optional(),
    /** TASK-243h (`REV-4`): the sport's criteria the writer rated. Absent: flag off. */
    criteria: z.array(ReviewCriterionRatingSchema).optional(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
    editedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type Review = z.infer<typeof ReviewSchema>;

/**
 * Writing one.
 *
 * The entity is a path parameter rather than a body field, so a review is
 * always written *at* something. `text` and `mediaIds` are optional; `rating`
 * is not, because a review with no rating is a comment and feature map §16's
 * first row is "1–5 star rating **+** written review".
 */
export const ReviewWriteSchema = z
  .object({
    rating: RatingSchema,
    text: z.string().trim().max(REVIEW_TEXT_CEILING).nullish(),
    mediaIds: z.array(IdSchema).max(50).optional(),
    feedback: z.array(ReviewFeedbackTagSchema).max(50).optional(),
    /** TASK-243h: replaces the rated criteria when sent; left out, they are kept. */
    criteria: z.array(ReviewCriterionRatingSchema).max(REVIEW_CRITERIA.length).optional(),
  })
  .strict();
export type ReviewWrite = z.infer<typeof ReviewWriteSchema>;

export const ReviewReplyWriteSchema = z
  .object({
    visibility: ReplyVisibilitySchema,
    body: z.string().trim().min(1).max(REPLY_TEXT_CEILING),
  })
  .strict();
export type ReviewReplyWrite = z.infer<typeof ReviewReplyWriteSchema>;

/** Editing a reply keeps its audience: a private note cannot become public later. */
export const ReviewReplyUpdateSchema = z
  .object({
    body: z.string().trim().min(1).max(REPLY_TEXT_CEILING),
  })
  .strict();
export type ReviewReplyUpdate = z.infer<typeof ReviewReplyUpdateSchema>;

/**
 * Reporting a review or a reply — feature map §16's "Report review / response".
 *
 * `reason` is a `report_reasons` catalogue key and deliberately not an enum,
 * for the reason `media_reports.reason` records.
 */
export const ReviewReportSchema = z
  .object({
    reason: z.string().trim().min(1).max(100),
    detail: z.string().trim().max(2_000).nullish(),
  })
  .strict();
export type ReviewReport = z.infer<typeof ReviewReportSchema>;

/**
 * Listing reviews — feature map §16 row 2's "sorting … filters".
 *
 * `minRating`/`maxRating` rather than an exact rating, so "3 stars and up" and
 * "1 star only" are the same parameter pair. `hasText` is the filter that makes
 * a rating-only row optional company: a reader who wants prose asks for it.
 */
export const ReviewQuerySchema = z
  .object({
    sort: ReviewSortSchema.optional(),
    minRating: RatingSchema.optional(),
    maxRating: RatingSchema.optional(),
    hasText: z.boolean().optional(),
    hasMedia: z.boolean().optional(),
    recommended: z.boolean().optional(),
    /**
     * TASK-241g (`REV-4`): only reviews labelled "Verified booking" — Amazon's
     * "Verified purchase" filter: a choice the reader makes, never a default.
     * Ignored while `reviews_verified_booking` is off.
     */
    verifiedOnly: z.boolean().optional(),
    /** A `review_liked` / `review_went_wrong` catalogue key. */
    feedbackKey: z.string().trim().min(1).max(100).optional(),
    /*
     * Offset paging, not a cursor, and deliberately.
     *
     * `REVIEW_SORTS` offers `highest` and `lowest`, whose key is a rating with
     * five distinct values — a keyset cursor over that has to carry the
     * tiebreaker and still cannot skip cheaply, while a review list is a page
     * or two deep in practice. The masonry is where a cursor earns its keep,
     * because its ordering is a score and its list is unbounded.
     */
    offset: z.int().min(0).optional(),
    limit: z.int().min(1).max(100).optional(),
  })
  .strict()
  .refine(
    (query) =>
      query.minRating == null || query.maxRating == null || query.minRating <= query.maxRating,
    {
      message: 'minRating must not exceed maxRating',
      path: ['minRating'],
    },
  );
export type ReviewQuery = z.infer<typeof ReviewQuerySchema>;

/*
 * ---------------------------------------------------------------------------
 * Aggregates
 * ---------------------------------------------------------------------------
 */

/**
 * The materialised numbers for one entity.
 *
 * `ratingSum` and `reviewCount` rather than a stored average, because an
 * average is lossy: adding a review to a stored mean needs the count anyway,
 * and recomputing from the sum is exact where repeatedly re-averaging a
 * rounded number is not. The histogram is feature map §16's review analytics —
 * "how many ones" is a question no average can answer.
 */
export const ReviewAggregateSchema = z
  .object({
    entityType: ReviewEntityTypeSchema,
    entityId: IdSchema,
    reviewCount: z.int().nonnegative(),
    ratingSum: z.int().nonnegative(),
    /** Counts for ratings 1..`review.rating_scale_max`, index 0 being a rating of 1. */
    histogram: z.array(z.int().nonnegative()),
    recommendedCount: z.int().nonnegative(),
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type ReviewAggregate = z.infer<typeof ReviewAggregateSchema>;

/**
 * What a card renders — the aggregate after the display threshold.
 *
 * `rating` is `null` below the threshold and `reviewCount` is **still the
 * honest number**. Hiding both would make "no reviews yet" and "two reviews,
 * not enough to average" look identical, and the second is a thing a reader
 * should be able to act on.
 */
export const VisibleAggregateSchema = z
  .object({
    rating: z.number().min(0).max(RATING_CEILING).nullable(),
    reviewCount: z.int().nonnegative(),
    /** False when the count is below `review.min_reviews_for_display`. */
    displayed: z.boolean(),
  })
  .strict();
export type VisibleAggregate = z.infer<typeof VisibleAggregateSchema>;

/** An entity nobody has reviewed. The shape a lookup answers with rather than `null`. */
export const EMPTY_AGGREGATE: VisibleAggregate = { rating: null, reviewCount: 0, displayed: false };

/**
 * Apply feature map §16's minimum-threshold-before-display rule.
 *
 * One function, exported, because the API, the web card and the mobile card all
 * have to reach the same answer — and because "hidden below threshold" is an
 * acceptance criterion, which is easier to assert about a pure function than
 * about three renderers.
 *
 * Rounded to one decimal place: a card shows `4.3`, and returning
 * `4.333333333333333` would leave every surface rounding it its own way.
 *
 * @param threshold `review.min_reviews_for_display`. A threshold of 0 or 1
 * displays every entity that has any review at all; an entity with none is
 * never displayed, whatever the threshold, because there is nothing to average.
 */
export function visibleAggregate(
  aggregate: Pick<ReviewAggregate, 'reviewCount' | 'ratingSum'> | null | undefined,
  threshold: number,
): VisibleAggregate {
  if (aggregate == null || aggregate.reviewCount <= 0) return EMPTY_AGGREGATE;

  const displayed = aggregate.reviewCount >= Math.max(threshold, 1);
  if (!displayed) return { rating: null, reviewCount: aggregate.reviewCount, displayed: false };

  return {
    rating: Math.round((aggregate.ratingSum / aggregate.reviewCount) * 10) / 10,
    reviewCount: aggregate.reviewCount,
    displayed: true,
  };
}

/**
 * The empty histogram for a scale, so a fresh row and a recomputed one have the
 * same shape.
 */
export function emptyHistogram(scaleMax: number): number[] {
  return Array.from({ length: scaleMax }, () => 0);
}
