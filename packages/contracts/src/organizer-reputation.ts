/**
 * Organizer reputation — the quality score, Super Organizer and Featured
 * Organizer (`GRP-4`; feature map §10 "Group quality / organizer reputation:
 * Super Organizer badge, verification, quality score, Featured Organizer" with
 * the Super Admin column "Scoring algorithm, thresholds, badge criteria,
 * revocation"; §16 "Super Organizer"; P50 · TASK-050; ADR-058).
 *
 * No document gives the algorithm, so this file *is* the algorithm, kept pure
 * and in one place so the API computes it, an admin console can preview it and
 * the property tests walk it without a database. Every number it uses is a
 * config row (`group.reputation_scoring`, `group.super_organizer_criteria`,
 * `group.featured_organizer_criteria`), and the shape of the formula is PRD §12
 * q294.
 *
 * ## The score
 *
 * Four components, each in `[0, 1]` or `null` when there is nothing to judge:
 *
 * | component | from | `null` when |
 * |---|---|---|
 * | `rating` | the average rating of the organizer's events and groups, as a fraction of each scale | fewer than `minRatings` ratings |
 * | `activity` | events held in the window, over `targets.eventsHeld`, capped at 1 | never |
 * | `reliability` | held ÷ (held + cancelled) | nothing held or cancelled |
 * | `community` | active members across the groups they run, over `targets.activeMembers`, capped | never |
 *
 * `score = round(100 × Σ wᵢ·cᵢ ÷ Σ wᵢ)` over the components that are not
 * `null`. Leaving an unanswerable component out — rather than scoring it zero —
 * is what stops a new organizer with no reviews yet being scored as a bad one;
 * the badge criteria require reviews, so the omission cannot earn a badge.
 *
 * ## The two recognitions
 *
 * **Super Organizer** is awarded at `minScore` with at least `minEventsHeld`
 * events and `minReviews` ratings, and kept until the score falls below
 * `revokeBelowScore`. The gap is hysteresis: an organizer at the threshold must
 * not gain and lose a badge every night as one review moves the average.
 * **Featured Organizer** is a placement recomputed each run — at `minScore`,
 * and a Super Organizer when `requiresSuperOrganizer` — with no hysteresis.
 *
 * **A suppressed organizer holds neither**, whatever the score: that is §10's
 * "revocation", an administrator's decision the nightly run must not undo.
 */

import { z } from 'zod';

import { IdSchema, IsoDateTimeSchema } from './primitives.js';

export const REPUTATION_COMPONENTS = ['rating', 'activity', 'reliability', 'community'] as const;
export type ReputationComponent = (typeof REPUTATION_COMPONENTS)[number];

const WeightSchema = z.number().min(0).max(100);

export const ReputationScoringSchema = z
  .object({
    /** How far back an event counts, in days. */
    windowDays: z.int().min(30).max(3_650),
    weights: z
      .object({
        rating: WeightSchema,
        activity: WeightSchema,
        reliability: WeightSchema,
        community: WeightSchema,
      })
      .strict()
      .refine((w) => w.rating + w.activity + w.reliability + w.community > 0, {
        message: 'At least one weight must be above zero.',
      }),
    targets: z
      .object({
        /** Events held in the window that earn a full activity component. */
        eventsHeld: z.int().min(1).max(10_000),
        /** Active members across one's groups that earn a full community component. */
        activeMembers: z.int().min(1).max(10_000_000),
      })
      .strict(),
    /** Ratings needed before `rating` counts at all. */
    minRatings: z.int().min(1).max(10_000),
  })
  .strict();
export type ReputationScoring = z.infer<typeof ReputationScoringSchema>;

export const SuperOrganizerCriteriaSchema = z
  .object({
    minScore: z.int().min(0).max(100),
    revokeBelowScore: z.int().min(0).max(100),
    minEventsHeld: z.int().min(0).max(10_000),
    minReviews: z.int().min(0).max(100_000),
  })
  .strict()
  .refine((c) => c.revokeBelowScore <= c.minScore, {
    message: 'revokeBelowScore cannot be above minScore.',
    path: ['revokeBelowScore'],
  });
export type SuperOrganizerCriteria = z.infer<typeof SuperOrganizerCriteriaSchema>;

export const FeaturedOrganizerCriteriaSchema = z
  .object({
    minScore: z.int().min(0).max(100),
    requiresSuperOrganizer: z.boolean(),
  })
  .strict();
export type FeaturedOrganizerCriteria = z.infer<typeof FeaturedOrganizerCriteriaSchema>;

/**
 * What the platform knows about one organizer, summed across the modules that
 * hold it. Every field is a count or a sum, so two sources add.
 */
export interface OrganizerSignals {
  readonly eventsHeld: number;
  readonly eventsCancelled: number;
  /** Σ (average rating ÷ scale max) × count, so sources on different scales add. */
  readonly ratingFractionSum: number;
  readonly ratingCount: number;
  readonly groupsRun: number;
  readonly activeMembers: number;
}

export const EMPTY_ORGANIZER_SIGNALS: OrganizerSignals = {
  eventsHeld: 0,
  eventsCancelled: 0,
  ratingFractionSum: 0,
  ratingCount: 0,
  groupsRun: 0,
  activeMembers: 0,
};

/** Add one source's signals to a running total. */
export function addOrganizerSignals(
  total: OrganizerSignals,
  source: Partial<OrganizerSignals>,
): OrganizerSignals {
  return {
    eventsHeld: total.eventsHeld + (source.eventsHeld ?? 0),
    eventsCancelled: total.eventsCancelled + (source.eventsCancelled ?? 0),
    ratingFractionSum: total.ratingFractionSum + (source.ratingFractionSum ?? 0),
    ratingCount: total.ratingCount + (source.ratingCount ?? 0),
    groupsRun: total.groupsRun + (source.groupsRun ?? 0),
    activeMembers: total.activeMembers + (source.activeMembers ?? 0),
  };
}

export type ReputationComponents = Readonly<Record<ReputationComponent, number | null>>;

export interface OrganizerScore {
  /** 0–100, an integer. */
  readonly score: number;
  readonly components: ReputationComponents;
}

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

/** The score, from the signals and the scoring rules. Pure. */
export function scoreOrganizer(
  signals: OrganizerSignals,
  scoring: ReputationScoring,
): OrganizerScore {
  const settled = signals.eventsHeld + signals.eventsCancelled;
  const components: ReputationComponents = {
    rating:
      signals.ratingCount > 0 && signals.ratingCount >= scoring.minRatings
        ? clamp01(signals.ratingFractionSum / signals.ratingCount)
        : null,
    activity: clamp01(signals.eventsHeld / scoring.targets.eventsHeld),
    reliability: settled > 0 ? clamp01(signals.eventsHeld / settled) : null,
    community: clamp01(signals.activeMembers / scoring.targets.activeMembers),
  };

  let weighted = 0;
  let weights = 0;
  for (const key of REPUTATION_COMPONENTS) {
    const value = components[key];
    if (value === null) continue;
    weighted += scoring.weights[key] * value;
    weights += scoring.weights[key];
  }
  const score = weights === 0 ? 0 : Math.round((100 * weighted) / weights);
  return { score: Math.min(100, Math.max(0, score)), components };
}

export interface RecognitionState {
  readonly superOrganizer: boolean;
  readonly featured: boolean;
  readonly suppressed: boolean;
}

export interface RecognitionCriteria {
  readonly superOrganizer: SuperOrganizerCriteria;
  readonly featured: FeaturedOrganizerCriteria;
}

/** Whether the organizer holds each recognition after this run. Pure. */
export function decideRecognition(
  scored: OrganizerScore,
  signals: OrganizerSignals,
  criteria: RecognitionCriteria,
  current: RecognitionState,
): { readonly superOrganizer: boolean; readonly featured: boolean } {
  if (current.suppressed) return { superOrganizer: false, featured: false };

  const rules = criteria.superOrganizer;
  const qualifies =
    scored.score >= rules.minScore &&
    signals.eventsHeld >= rules.minEventsHeld &&
    signals.ratingCount >= rules.minReviews;
  const keeps = current.superOrganizer && scored.score >= rules.revokeBelowScore;
  const superOrganizer = qualifies || keeps;

  const featured =
    scored.score >= criteria.featured.minScore &&
    (!criteria.featured.requiresSuperOrganizer || superOrganizer);

  return { superOrganizer, featured };
}

/* ------------------------------------------------------------------- wire */

/** What anybody may see: the recognitions, never the score (q295). */
export const OrganizerRecognitionSchema = z
  .object({
    userId: IdSchema,
    superOrganizer: z.boolean(),
    featured: z.boolean(),
  })
  .strict();
export type OrganizerRecognition = z.infer<typeof OrganizerRecognitionSchema>;

/** The Super Admin's row. */
export const AdminOrganizerReputationSchema = z
  .object({
    userId: IdSchema,
    score: z.int().min(0).max(100),
    components: z
      .object({
        rating: z.number().nullable(),
        activity: z.number().nullable(),
        reliability: z.number().nullable(),
        community: z.number().nullable(),
      })
      .strict(),
    eventsHeld: z.int().min(0),
    eventsCancelled: z.int().min(0),
    ratingCount: z.int().min(0),
    groupsRun: z.int().min(0),
    activeMembers: z.int().min(0),
    superOrganizer: z.boolean(),
    featured: z.boolean(),
    suppressed: z.boolean(),
    suppressedReason: z.string().nullable(),
    computedAt: IsoDateTimeSchema,
  })
  .strict();
export type AdminOrganizerReputation = z.infer<typeof AdminOrganizerReputationSchema>;
