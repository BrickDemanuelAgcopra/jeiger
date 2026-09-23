/**
 * `REV-2`'s recommendation and `REV-3`'s recognition, as pure rules
 * (P85c · TASK-085c; ADR-101; feature map §16 rows 3 and 7).
 *
 * > "Recommended vs non-recommended reviews, fake-review detection, Review of
 * > the Day | See | — | Recommendation algorithm, risk scoring, selection
 * > logic"
 *
 * > "Reviewer recognition: Recognitions, Elite (Gold/Black), check-in badges,
 * > achievements, first-to-review; Super Organizer; Meetup+ badge; RPS badges"
 *
 * Three rules live here, and they live here for `rps-standings.ts`' reason:
 * `apps/api`'s nightly job applies them, the admin console explains them, and a
 * second copy could *decide differently* about a person's badge. What does not
 * live here is anything a vendor computes — there is none — or anything that
 * needs a database: every function below is total, deterministic and takes its
 * inputs as arguments, which is what makes the property tests possible.
 *
 * ## 1. Recommendation is a *negative* judgement, so it ships silent
 *
 * {@link reviewRecommendation} turns P85b's `fake_review` (and, if an operator
 * asks for them, `spam`, `scam` and `hate_harassment`) findings into
 * `reviews.recommended`. `review.recommendation_thresholds` ships **empty**,
 * which means **nothing is ever de-recommended** until somebody decides the
 * number — `moderation.thresholds`' posture and `trust.detector_thresholds`'
 * argument, for the same reason: a machine deciding that what somebody wrote
 * does not count is a policy decision, not an engineering default. A review
 * that nothing has assessed is recommended, which is what the column's comment
 * has said since P22.
 *
 * It is deliberately *not* one of `TS-2`'s actions and deliberately not the
 * detector's own doing: the detector files a case and annotates a queue
 * (ADR-100 §2, "two acts, and enforcement is not one of them"), and `content`
 * reads the same finding to decide how to *display* its own row. Nothing here
 * removes, hides, warns or restricts — a not-recommended review is still
 * published, still readable and still counted; it is filtered out of the
 * default list by `?recommended=true`, which P22 already built.
 *
 * ## 2. Recognition is a *positive* judgement, so it ships with numbers
 *
 * {@link recognitionBadges} is `decideRecognition`'s shape and takes its
 * posture from the two badge engines that came before it: `super_organizer`
 * (P50, `group.super_organizer_criteria`) and the three RPS badges (P64,
 * `rps.badge_thresholds`) both ship working defaults with hysteresis, because
 * awarding somebody a badge harms nobody and taking one back on a bad day is
 * the failure worth designing against. `review.elite_criteria` is the same
 * shape: a threshold to earn and a lower one to keep.
 *
 * ## 3. Review of the Day is a pool and an order, and only the pool has numbers
 *
 * P83e's rule, restated where it applies again. The **pool** is what the
 * feature's name promises — a recent, recommended, substantial review — and it
 * has working defaults. The **order** is `review.review_of_the_day.weights`,
 * every term zero, because a weight is an invented ordering and no document
 * states one. With nothing weighted the pick is a **seeded draw**
 * ({@link seededRank}, the day as the seed), never document order: "no weights"
 * must not mean "whichever row the planner returned first".
 */

import { z } from 'zod';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';
import { ReviewSchema } from './reviews.js';
import { POLICY_FINDING_KINDS, type PolicyFinding, type PolicyFindingKind } from './trust.js';

/*
 * ---------------------------------------------------------------------------
 * 1. Recommendation
 * ---------------------------------------------------------------------------
 */

/**
 * Confidence per finding kind at which a review stops being recommended.
 *
 * An open string key rather than `PolicyFindingKindSchema`, for
 * `TrustDetectorThresholdsSchema`'s reason: a row written for a kind a later
 * task adds must not make the whole config value unparseable. Unknown keys are
 * ignored by {@link reviewRecommendation}.
 */
export const ReviewRecommendationThresholdsSchema = z.record(
  z.string().min(1),
  z.number().min(0).max(1),
);
export type ReviewRecommendationThresholds = z.infer<typeof ReviewRecommendationThresholdsSchema>;

/**
 * What the thresholds concluded about one review, and why.
 *
 * `kind` and `score` are the record a moderator reads in the queue and an
 * author is owed if they ask. They are null on the recommended answer because
 * there is nothing to record: no detector said anything that reached a number
 * somebody set.
 */
export interface ReviewRecommendationVerdict {
  readonly recommended: boolean;
  /** The finding that decided it, or null when nothing did. */
  readonly kind: PolicyFindingKind | null;
  /** That finding's confidence, or null. */
  readonly score: number | null;
}

/** Nothing has assessed this review — the column's default and the honest state. */
export const REVIEW_RECOMMENDED: ReviewRecommendationVerdict = {
  recommended: true,
  kind: null,
  score: null,
};

/** Zero is set, and acts on everything; only an absent number is "no rule". */
function isSet(value: number | undefined): value is number {
  return typeof value === 'number' && !Number.isNaN(value);
}

/**
 * Whether **any** kind has a threshold — asked before a scan's findings are
 * even looked at, so "the operator has not decided" and "the operator decided
 * no" stay different states.
 */
export function reviewRecommendationActive(thresholds: ReviewRecommendationThresholds): boolean {
  return POLICY_FINDING_KINDS.some((kind) => isSet(thresholds[kind]));
}

/**
 * The recommendation rule. Pure, total and monotone in every confidence.
 *
 * Four things it refuses to do, each of which the shape invites:
 *
 * - A **kind with no threshold** decides nothing, even at 1.0. That is the
 *   whole of the shipped state: `review.recommendation_thresholds` is `{}`, so
 *   every review is recommended however a detector scored it.
 * - A **finding whose kind is not catalogued** is ignored. A model that invents
 *   a vocabulary has invented one nobody configured a number for.
 * - The **worst finding decides and is recorded**, with ties broken by
 *   `POLICY_FINDING_KINDS` order rather than by the order the scan happened to
 *   return them in — a verdict that depended on that would differ between two
 *   runs over the same text.
 * - It **never answers "not recommended" with no reason**: `recommended` is
 *   false exactly when `kind` is non-null, which the tests assert as a law.
 */
export function reviewRecommendation(
  findings: readonly PolicyFinding[],
  thresholds: ReviewRecommendationThresholds,
): ReviewRecommendationVerdict {
  let worst: ReviewRecommendationVerdict = REVIEW_RECOMMENDED;

  for (const kind of POLICY_FINDING_KINDS) {
    const threshold = thresholds[kind];
    if (!isSet(threshold)) continue;

    for (const finding of findings) {
      if (finding.kind !== kind) continue;
      if (finding.confidence < threshold) continue;
      if (worst.score !== null && worst.score >= finding.confidence) continue;
      worst = { recommended: false, kind, score: finding.confidence };
    }
  }

  return worst;
}

/*
 * ---------------------------------------------------------------------------
 * 2. Recognition — Elite and first-to-review
 * ---------------------------------------------------------------------------
 */

/**
 * The badges this engine owns.
 *
 * `satisfies readonly BadgeKey[]` is not written here because it would make
 * `badges.ts` and this file import one another; `badges.test.ts` asserts the
 * three are catalogued `awardedBy: 'earned'` instead.
 *
 * Feature map §16 also names "check-in badges" and "achievements". Neither is
 * here and neither is a badge key: there is no consumer check-in anywhere in
 * the platform (the restaurant kiosk's is a host marking a party arrived, and
 * RSVP check-in is TASK-086's), and "achievements" names no achievement. A
 * badge vocabulary is easier to grow than to shrink once it has been granted —
 * `badges.ts` says so — and PRD §12 q621 records both.
 */
export const RECOGNITION_BADGES = ['elite_gold', 'elite_black', 'first_to_review'] as const;
export type RecognitionBadge = (typeof RECOGNITION_BADGES)[number];

/** What one account did inside the Elite window. Every field is a count. */
export interface ReviewerActivity {
  /** Published reviews written inside the window. */
  readonly reviews: number;
  /** How many of them carry at least one photo or video. */
  readonly withPhotos: number;
  /** Σ `reviews.helpful_count` over them. */
  readonly helpfulVotes: number;
  /** How many of them the recommendation rule turned down. */
  readonly notRecommended: number;
}

export const EMPTY_REVIEWER_ACTIVITY: ReviewerActivity = {
  reviews: 0,
  withPhotos: 0,
  helpfulVotes: 0,
  notRecommended: 0,
};

/**
 * What the platform knows about one reviewer.
 *
 * The split is deliberate: Elite is about what somebody has been doing
 * *lately*, and first-to-review is about something they did once. A single
 * windowed count would quietly take the badge away a year later, which is not
 * what "first to review" means.
 */
export interface ReviewerStats {
  readonly recent: ReviewerActivity;
  /** Published reviews that were the first published review of their entity — lifetime. */
  readonly firstToReviewEver: number;
}

export const EMPTY_REVIEWER_STATS: ReviewerStats = {
  recent: EMPTY_REVIEWER_ACTIVITY,
  firstToReviewEver: 0,
};

/**
 * One Elite tier's rule.
 *
 * `keepReviews` is the hysteresis `group.super_organizer_criteria` established:
 * a tier you have to re-earn every night is a tier that flickers, and a badge
 * that flickers is worse than no badge. `SuperOrganizerCriteriaSchema` refuses
 * `revokeBelowScore > minScore` and this refuses the same shape, because a keep
 * threshold above the earn threshold describes a tier you lose the night after
 * you earn it — which is not a strict setting, it is a typo.
 */
export const EliteTierSchema = z
  .object({
    /** Reviews inside the window needed to earn the tier. */
    minReviews: z.int().min(1).max(10_000),
    /** Reviews inside the window needed to keep it once held. */
    keepReviews: z.int().min(0).max(10_000),
    /** How many of them must carry media. */
    minWithPhotos: z.int().min(0).max(10_000),
    /** Helpful votes those reviews have collected between them. */
    minHelpfulVotes: z.int().min(0).max(1_000_000),
    /**
     * How many not-recommended reviews inside the window still qualify.
     *
     * The one place `REV-2` and `REV-3` meet. Inert while
     * `review.recommendation_thresholds` is empty, because then nobody has any.
     */
    maxNotRecommended: z.int().min(0).max(10_000),
  })
  .strict()
  .refine((tier) => tier.keepReviews <= tier.minReviews, {
    message: 'keepReviews must not be above minReviews',
    path: ['keepReviews'],
  });
export type EliteTier = z.infer<typeof EliteTierSchema>;

export const ReviewEliteCriteriaSchema = z
  .object({
    /** How far back "lately" reaches. */
    windowDays: z.int().min(1).max(3_650),
    gold: EliteTierSchema,
    black: EliteTierSchema,
  })
  .strict();
export type ReviewEliteCriteria = z.infer<typeof ReviewEliteCriteriaSchema>;

/** Which of this engine’s badges the account holds now. `RecognitionState` is P50’s and is a different thing. */
export type RecognitionBadgeState = Readonly<Record<RecognitionBadge, boolean>>;

const meets = (activity: ReviewerActivity, tier: EliteTier, reviews: number): boolean =>
  activity.reviews >= reviews &&
  activity.withPhotos >= tier.minWithPhotos &&
  activity.helpfulVotes >= tier.minHelpfulVotes &&
  activity.notRecommended <= tier.maxNotRecommended;

/**
 * Whether the account holds each recognition after this run. Pure.
 *
 * **The two Elite tiers are exclusive.** A profile shows one Elite badge, not a
 * stack of them, so black earned is gold revoked — which is also what makes
 * "promoted to Elite Black" a thing that happens rather than a thing that
 * accumulates. Everything else about the tiers is independent: an account can
 * fall out of black and land in gold on the same night.
 *
 * Every other rule in this function is hysteresis, and it works the same way in
 * both directions: `minReviews` earns, `keepReviews` keeps, and the three
 * quality conditions apply to both because a tier kept on volume alone while
 * the reviews stopped being useful is not the tier the console describes.
 */
export function recognitionBadges(
  stats: ReviewerStats,
  criteria: ReviewEliteCriteria,
  held: RecognitionBadgeState,
): RecognitionBadgeState {
  const black =
    meets(stats.recent, criteria.black, criteria.black.minReviews) ||
    (held.elite_black && meets(stats.recent, criteria.black, criteria.black.keepReviews));

  const gold =
    !black &&
    (meets(stats.recent, criteria.gold, criteria.gold.minReviews) ||
      (held.elite_gold && meets(stats.recent, criteria.gold, criteria.gold.keepReviews)));

  return {
    elite_gold: gold,
    elite_black: black,
    first_to_review: stats.firstToReviewEver > 0,
  };
}

/*
 * ---------------------------------------------------------------------------
 * 3. Review of the Day
 * ---------------------------------------------------------------------------
 */

/** The terms an operator may weight. Named once, so the schema and the scorer agree. */
export const REVIEW_OF_THE_DAY_TERMS = ['helpful', 'length', 'recency', 'rating'] as const;
export type ReviewOfTheDayTerm = (typeof REVIEW_OF_THE_DAY_TERMS)[number];

export const ReviewOfTheDayWeightsSchema = z
  .object({
    /** Helpful votes, against the best in the day's pool. */
    helpful: z.number().min(0).max(100),
    /** How much was written, against the longest in the day's pool. */
    length: z.number().min(0).max(100),
    /** How recent it is inside the lookback window. */
    recency: z.number().min(0).max(100),
    /** The stars, against the configured scale. */
    rating: z.number().min(0).max(100),
  })
  .strict();
export type ReviewOfTheDayWeights = z.infer<typeof ReviewOfTheDayWeightsSchema>;

export const ReviewOfTheDayRulesSchema = z
  .object({
    /** How far back a review may have been written and still be eligible. */
    lookbackDays: z.int().min(1).max(365),
    /** Shortest body that may be picked. A rating with no words is never picked. */
    minLength: z.int().min(1).max(10_000),
    /** Lowest rating that may be picked. */
    minRating: z.int().min(1).max(10),
    minHelpfulVotes: z.int().min(0).max(1_000_000),
    /** Whether the pick must carry a photo or a video. */
    requireMedia: z.boolean(),
    weights: ReviewOfTheDayWeightsSchema,
  })
  .strict();
export type ReviewOfTheDayRules = z.infer<typeof ReviewOfTheDayRulesSchema>;

/** One row the selection may choose between. Everything the rule reads, and nothing else. */
export interface ReviewOfTheDayCandidate {
  readonly reviewId: string;
  readonly rating: number;
  /** Characters of body text; zero for a rating with no words. */
  readonly textLength: number;
  readonly helpfulVotes: number;
  readonly hasMedia: boolean;
  /** When it was written. */
  readonly createdAt: Date;
}

/**
 * Whether one candidate may be picked at all — the pool, restated as a
 * function so the store's `WHERE` clause has something to be checked against.
 *
 * `ReviewStore` applies the same predicate in SQL because a pool is a filter
 * and filtering is what an index is for; this function is applied **again** to
 * whatever comes back, so the pure rule always has the last word. The two
 * cannot disagree about the answer, only about how much work it took.
 *
 * `published` and `recommended` are not arguments: they are not tunable, the
 * store never selects anything else, and a boolean nobody can turn off does not
 * belong in a rules function.
 */
export function reviewOfTheDayEligible(
  candidate: ReviewOfTheDayCandidate,
  rules: ReviewOfTheDayRules,
  now: Date,
): boolean {
  const ageMs = now.getTime() - candidate.createdAt.getTime();
  if (!Number.isFinite(ageMs) || ageMs < 0) return false;
  if (ageMs > rules.lookbackDays * DAY_MS) return false;
  if (candidate.textLength < rules.minLength) return false;
  if (candidate.rating < rules.minRating) return false;
  if (candidate.helpfulVotes < rules.minHelpfulVotes) return false;
  if (rules.requireMedia && !candidate.hasMedia) return false;
  return true;
}

const DAY_MS = 86_400_000;

/**
 * A deterministic rank for one review on one day — FNV-1a over `day:reviewId`.
 *
 * Not `node:crypto`: `@jeiger/contracts`' barrel exports no Node builtin (P62),
 * and this needs to be unguessable by nobody. It needs only to be *stable* — the
 * same day picks the same review however many times the job runs — and *not
 * correlated with the id*, so two consecutive days do not both pick whoever
 * happens to sort first.
 */
export function seededRank(day: string, reviewId: string): number {
  let hash = 0x81_1c_9d_c5;
  const input = `${day}:${reviewId}`;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01_00_01_93) >>> 0;
  }
  return hash >>> 0;
}

/** The UTC day a pick belongs to, as `YYYY-MM-DD`. */
export function reviewDayKey(now: Date): string {
  return now.toISOString().slice(0, 10);
}

export interface ReviewOfTheDayPick {
  readonly reviewId: string;
  /** The weighted score, or null when nothing was weighted and the draw decided. */
  readonly score: number | null;
}

const ratio = (value: number, best: number): number => (best > 0 ? value / best : 0);

/**
 * The day's pick, or null when nothing is eligible.
 *
 * **Pool first, order second, and the order never reaches outside the pool.**
 * Turning `helpful` up reorders the eligible reviews; it can never make an
 * ineligible one eligible, which is the mistake P83e's shelves were built to
 * avoid.
 *
 * With every weight zero — the shipped state — the score is null and
 * {@link seededRank} draws. That is a real decision rather than a fallback: an
 * unweighted pick is not "the best review", it is "a good review", and saying
 * so in the return type stops a console claiming a ranking nobody configured.
 *
 * Every normalisation is against the day's own pool, so a quiet week still
 * picks somebody rather than scoring everyone zero, and the seed breaks ties —
 * two identical reviews must not be separated by their ids.
 */
export function pickReviewOfTheDay(
  candidates: readonly ReviewOfTheDayCandidate[],
  rules: ReviewOfTheDayRules,
  day: string,
  now: Date,
  scaleMax: number,
): ReviewOfTheDayPick | null {
  const pool = candidates.filter((candidate) => reviewOfTheDayEligible(candidate, rules, now));
  if (pool.length === 0) return null;

  const weights = rules.weights;
  const total = REVIEW_OF_THE_DAY_TERMS.reduce((sum, term) => sum + weights[term], 0);

  if (total === 0) {
    let drawn = pool[0] as ReviewOfTheDayCandidate;
    let best = seededRank(day, drawn.reviewId);
    for (const candidate of pool.slice(1)) {
      const rank = seededRank(day, candidate.reviewId);
      if (rank < best || (rank === best && candidate.reviewId < drawn.reviewId)) {
        drawn = candidate;
        best = rank;
      }
    }
    return { reviewId: drawn.reviewId, score: null };
  }

  const bestHelpful = Math.max(...pool.map((candidate) => candidate.helpfulVotes));
  const bestLength = Math.max(...pool.map((candidate) => candidate.textLength));
  const window = rules.lookbackDays * DAY_MS;

  let picked: ReviewOfTheDayCandidate | null = null;
  let pickedScore = -1;

  for (const candidate of pool) {
    const age = now.getTime() - candidate.createdAt.getTime();
    const terms: Readonly<Record<ReviewOfTheDayTerm, number>> = {
      helpful: ratio(candidate.helpfulVotes, bestHelpful),
      length: ratio(candidate.textLength, bestLength),
      recency: window > 0 ? Math.max(0, 1 - age / window) : 0,
      rating: scaleMax > 0 ? Math.min(1, candidate.rating / scaleMax) : 0,
    };
    let weighted = 0;
    for (const term of REVIEW_OF_THE_DAY_TERMS) weighted += weights[term] * terms[term];
    const score = weighted / total;

    if (picked === null || score > pickedScore) {
      picked = candidate;
      pickedScore = score;
      continue;
    }
    if (
      score === pickedScore &&
      seededRank(day, candidate.reviewId) < seededRank(day, picked.reviewId)
    ) {
      picked = candidate;
    }
  }

  /* c8 ignore next -- the pool is non-empty, so the loop always picks. */
  if (picked === null) return null;
  return { reviewId: picked.reviewId, score: Math.round(pickedScore * 1_000) / 1_000 };
}

/*
 * ---------------------------------------------------------------------------
 * Wire
 * ---------------------------------------------------------------------------
 */

/** What a reader is told about the day's review. */
export const ReviewOfTheDaySchema = z
  .object({
    /** The UTC day it was picked for, `YYYY-MM-DD`. */
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
    review: ReviewSchema,
    /** The weighted score, or null when the seeded draw decided (the shipped state). */
    score: z.number().nullable(),
    pickedAt: IsoDateTimeSchema,
  })
  .strict();
export type ReviewOfTheDay = z.infer<typeof ReviewOfTheDaySchema>;

/**
 * The recommendation record on one review, for the moderation queue.
 *
 * `decidedBy` is the administrator who overruled the engine, and it is the
 * whole of "a person's decision outranks the machine's": the nightly pass and
 * the scan both write `WHERE recommendation_decided_by IS NULL`, so a row a
 * moderator has touched is never moved again. `EARNED_BADGES` states the same
 * rule for badges, and P70 states it for verification.
 */
export const ReviewRecommendationSchema = z
  .object({
    recommended: z.boolean(),
    /** The finding kind that decided it, or null. */
    kind: z.string().nullable(),
    score: z.number().min(0).max(1).nullable(),
    decidedBy: IdSchema.nullable(),
    decidedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type ReviewRecommendation = z.infer<typeof ReviewRecommendationSchema>;

/**
 * A review as the **moderation queue** reads it (P85e).
 *
 * P85c added `recommendation` to `GET /admin/reviews` and to the two admin
 * decision routes, and wrote no wire schema for the result. `apps/admin` parses
 * that queue with `ReviewSchema`, which is `.strict()` — so from the moment
 * P85c shipped, every request to Content ▸ Reviews failed to parse and the
 * screen rendered "could not be read" instead of the queue.
 *
 * That is P51's rule for the fifth time, and the pattern is now unmistakable:
 * **a `.strict()` schema that nothing parses with has already drifted**, and
 * the only thing that finds it is being its first reader. The remedy is the
 * same one P85c applied to `updatedAt` — one definition, here, rather than a
 * shape restated in whichever app happens to read it next.
 *
 * The recommendation is admin-only on purpose: the finding kind and the
 * confidence that turned a review down never ride the consumer response,
 * because a score beside somebody's name is an accusation.
 */
export const AdminReviewSchema = ReviewSchema.extend({
  recommendation: ReviewRecommendationSchema,
}).strict();
export type AdminReview = z.infer<typeof AdminReviewSchema>;
