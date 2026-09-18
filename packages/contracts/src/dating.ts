/**
 * The dating candidate engine's rules (`DATE-2`; PDD §10; P65 · TASK-065;
 * ADR-073).
 *
 * What lives here is what must be *the same* in two places, or what must be
 * *reasoned about* with no database:
 *
 *  - **`rankCandidates`** — PDD §10's "ranking service applies weighted
 *    scoring (`dating.weights`), Premium+ priority and fast-track likes". A
 *    pure function over a pool, a weight set and a seed, so the API's page and
 *    a test's expectation are one computation, and so "same seed → same order"
 *    (the task's acceptance) is a property rather than a hope.
 *  - **`DatingWeightsSchema`** — the closed vocabulary of ranking terms. The
 *    config catalogue validates `dating.weights` with it; an open
 *    `Record<string, number>` would let an operator write a term nothing reads.
 *  - **The birth-day arithmetic** — the people document stores a birthdate as
 *    whole days since the epoch and an age filter is translated into a range on
 *    that number *at query time*, so a stored age never drifts past a birthday.
 *    The document builder writes one side and the query builder reads the
 *    other; a derivation living in either would be a filter that is off by one
 *    year the first time they disagree with `ageInYears`.
 *  - **The people document's own field names** (`PEOPLE_FIELDS`) — the leaves
 *    under `attributes.{terms,number,bool}` that are not profile-field keys.
 *  - **The wire shapes** of `/me/dating/filters`, `/me/dating/candidates` and
 *    `/me/dating/swipes`.
 *  - **The two swipe decision tables** (P66, `DATE-1`): `swipeDecision` and
 *    `backtrackDecision`, which the API applies under a lock and a client
 *    applies to decide what to draw.
 *
 * ## What ranking does not read
 *
 * No demographic term. `SENSITIVE_PROFILE_FIELD_KEYS` are forced
 * `recSignal: false` in the field catalogue and the six terms here are the
 * six PDD §10 and feature map §15 name or imply: two entitlements, distance,
 * recency, shared interests, verification. A weight for "ethnicity" cannot be
 * written because the schema has no such key.
 *
 * ## No node builtin
 *
 * The tiebreak hash is FNV-1a in plain arithmetic: this file is in the barrel
 * a browser imports, and P62 recorded what `node:crypto` there costs.
 */

import { z } from 'zod';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';
import { TaxonomyKeySchema } from './taxonomy.js';

/*
 * ---------------------------------------------------------------------------
 * Ranking terms and weights
 * ---------------------------------------------------------------------------
 */

/**
 * The six ranking terms, in the order `dating.weights` lists them.
 *
 * | term | 0–1 value | source |
 * | --- | --- | --- |
 * | `priority` | the candidate holds `fast_track` | PDD §10 "Premium+ priority" |
 * | `likedYou` | the candidate already liked the viewer | PDD §10 "fast-track likes" (P66 supplies the set) |
 * | `proximity` | nearest in the pool → 1, farthest → 0 | feature map §15 "location" |
 * | `recency` | most recently updated in the pool → 1 | feature map §15 "preferences" (a live profile) |
 * | `sharedInterests` | shared ÷ the viewer's interest count | feature map §15 "similar interests" |
 * | `verified` | a verification badge | feature map §15 "verified" |
 */
export const DATING_RANKING_TERMS = [
  'priority',
  'likedYou',
  'proximity',
  'recency',
  'sharedInterests',
  'verified',
] as const;
export type DatingRankingTerm = (typeof DATING_RANKING_TERMS)[number];

/** `dating.weights` — one non-negative number per term, every term present. */
export const DatingWeightsSchema = z
  .object({
    priority: z.number().min(0).max(1_000),
    likedYou: z.number().min(0).max(1_000),
    proximity: z.number().min(0).max(1_000),
    recency: z.number().min(0).max(1_000),
    sharedInterests: z.number().min(0).max(1_000),
    verified: z.number().min(0).max(1_000),
  })
  .strict();
export type DatingWeights = z.infer<typeof DatingWeightsSchema>;

/**
 * The shipped weights: the two terms PDD §10 *names* at one, the four levers
 * at zero.
 *
 * This is the `feed.masonry_weights` argument (ADR-030) applied to the one
 * other ranking a document states an ordering for. PDD §10 says the ranking
 * applies "Premium+ priority and fast-track likes" — those two are not
 * optional levers, they are the stated behaviour — and says nothing about how
 * much distance or recency should count, so those ship inert and an operator
 * turns them up. Inside each priority tier the order is the seeded tiebreak,
 * which is what a pool with no other signal *should* be: a stable shuffle.
 */
export const DEFAULT_DATING_WEIGHTS: DatingWeights = Object.freeze({
  priority: 1,
  likedYou: 1,
  proximity: 0,
  recency: 0,
  sharedInterests: 0,
  verified: 0,
});

/*
 * ---------------------------------------------------------------------------
 * The pool and its order
 * ---------------------------------------------------------------------------
 */

/** One candidate as retrieval hands it to ranking — facts, no scores. */
export interface RankableCandidate {
  readonly userId: string;
  /** Kilometres from the viewer; `null` when the index gave no distance. */
  readonly distanceKm: number | null;
  /** Milliseconds since the epoch of the candidate's last profile write. */
  readonly updatedAtMs: number;
  /** Catalogue keys of the candidate's public interests. */
  readonly interests: readonly string[];
  readonly verified: boolean;
  /** Holds `fast_track` (Premium+ priority). */
  readonly priority: boolean;
  /** Already liked the viewer (fast-track likes). */
  readonly likedYou: boolean;
}

export interface RankedCandidate {
  readonly userId: string;
  readonly distanceKm: number | null;
  readonly score: number;
}

export interface RankingViewer {
  /** The viewer's own interest keys, whatever their visibility. */
  readonly interests: readonly string[];
}

/**
 * The seed a viewer's ordering is drawn from: their id and the UTC day.
 *
 * Nothing secret and nothing to store — the masonry feed mints a random
 * per-region seed in Redis because two viewers must *share* an ordering; a
 * dating viewer has their own, and a value the server can recompute is one a
 * lost cache cannot change. A cursor carries the seed it was issued under, so
 * a page that spans midnight keeps its ordering.
 */
export function candidateSeed(viewerId: string, utcDay: string): string {
  return `${utcDay}:${viewerId}`;
}

/** FNV-1a, 32-bit, over a UTF-16 string. Deterministic, dependency-free. */
export function tiebreakHash(seed: string, userId: string): number {
  const text = `${seed}:${userId}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

/**
 * Score and order a pool.
 *
 * `score = Σ weight[t] · term[t]`, every term in `[0, 1]`. `proximity` and
 * `recency` are min–max normalised *inside the pool* — nearest 1, farthest 0;
 * a pool where everybody is equidistant scores 1 for all — so no half-life or
 * radius constant has to be invented for them. `sharedInterests` is the share
 * of the viewer's interests the candidate also lists (0 when the viewer lists
 * none). The three booleans are 0 or 1.
 *
 * Order: score descending, then `tiebreakHash(seed, userId)` ascending, then
 * `userId` ascending — a total order, so the result is a permutation of the
 * input that depends on nothing but the input, the weights and the seed.
 */
export function rankCandidates(
  candidates: readonly RankableCandidate[],
  weights: DatingWeights,
  seed: string,
  viewer: RankingViewer,
): RankedCandidate[] {
  if (candidates.length === 0) return [];

  const distances = candidates
    .map((candidate) => candidate.distanceKm)
    .filter((value): value is number => value !== null && Number.isFinite(value));
  const distanceScale = minMax(distances);
  const timeScale = minMax(candidates.map((candidate) => candidate.updatedAtMs));
  const viewerInterests = new Set(viewer.interests);

  const scored = candidates.map((candidate) => {
    const proximity =
      candidate.distanceKm === null || !Number.isFinite(candidate.distanceKm)
        ? 0
        : distanceScale.span <= 0
          ? 1
          : 1 - normalise(candidate.distanceKm, distanceScale);
    const recency = normalise(candidate.updatedAtMs, timeScale);
    const shared =
      viewerInterests.size === 0
        ? 0
        : candidate.interests.filter((key) => viewerInterests.has(key)).length /
          viewerInterests.size;

    const score =
      weights.priority * (candidate.priority ? 1 : 0) +
      weights.likedYou * (candidate.likedYou ? 1 : 0) +
      weights.proximity * proximity +
      weights.recency * recency +
      weights.sharedInterests * Math.min(1, shared) +
      weights.verified * (candidate.verified ? 1 : 0);

    return {
      userId: candidate.userId,
      distanceKm: candidate.distanceKm,
      score,
      tiebreak: tiebreakHash(seed, candidate.userId),
    };
  });

  scored.sort((a, b) => {
    if (a.score !== b.score) return b.score - a.score;
    if (a.tiebreak !== b.tiebreak) return a.tiebreak - b.tiebreak;
    return a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0;
  });

  return scored.map(({ userId, distanceKm, score }) => ({ userId, distanceKm, score }));
}

interface Scale {
  readonly min: number;
  readonly span: number;
}

function minMax(values: readonly number[]): Scale {
  if (values.length === 0) return { min: 0, span: 0 };
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return { min, span: max - min };
}

/** 0 at the minimum, 1 at the maximum; 1 for every member of a flat pool. */
function normalise(value: number, scale: Scale): number {
  if (scale.span <= 0) return 1;
  return Math.min(1, Math.max(0, (value - scale.min) / scale.span));
}

/*
 * ---------------------------------------------------------------------------
 * Birthdates as days
 * ---------------------------------------------------------------------------
 */

const MS_PER_DAY = 86_400_000;

/** `YYYY-MM-DD` → whole days since 1970-01-01 UTC; `undefined` for a bad date. */
export function birthDaysOf(isoDate: string): number | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(isoDate);
  if (match === null) return undefined;
  const [, y, m, d] = match;
  const year = Number(y);
  const month = Number(m);
  const day = Number(d);
  const ms = Date.UTC(year, month - 1, day);
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return undefined;
  }
  return Math.floor(ms / MS_PER_DAY);
}

/**
 * The same calendar date `years` earlier, clamped to the month's last day —
 * so 29 February minus one year is 28 February, which is the reading
 * `ageInYears` (modules/profile) takes: a leap-day birthday falls on the 28th
 * in a common year for the purpose of "has it passed yet".
 */
function shiftYears(now: Date, years: number): number {
  const year = now.getUTCFullYear() - years;
  const month = now.getUTCMonth();
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const day = Math.min(now.getUTCDate(), lastDay);
  return Math.floor(Date.UTC(year, month, day) / MS_PER_DAY);
}

/** The bounds on `birth_days` an age band translates to. Both optional. */
export interface BirthDaysRange {
  /** Born on or before this day ⇔ at least `min` years old. */
  readonly lte?: number;
  /** Born after this day ⇔ at most `max` years old. */
  readonly gt?: number;
}

/**
 * `age ≥ min` ⇔ `birthDays ≤ today − min years`; `age ≤ max` ⇔
 * `birthDays > today − (max + 1) years`. Agrees with `ageInYears` on every
 * date, leap days included — the contracts test sweeps it.
 */
export function birthDaysRangeForAges(
  ages: { readonly min?: number | null; readonly max?: number | null },
  now: Date,
): BirthDaysRange {
  const range: { lte?: number; gt?: number } = {};
  if (ages.min !== undefined && ages.min !== null) range.lte = shiftYears(now, ages.min);
  if (ages.max !== undefined && ages.max !== null) range.gt = shiftYears(now, ages.max + 1);
  return range;
}

/** Whole years lived, from days since the epoch. The inverse the tests use. */
export function ageFromBirthDays(birthDays: number, now: Date): number {
  const born = new Date(birthDays * MS_PER_DAY);
  let years = now.getUTCFullYear() - born.getUTCFullYear();
  const monthDelta = now.getUTCMonth() - born.getUTCMonth();
  if (monthDelta < 0 || (monthDelta === 0 && now.getUTCDate() < born.getUTCDate())) years -= 1;
  return years;
}

/*
 * ---------------------------------------------------------------------------
 * The people document's own leaves
 * ---------------------------------------------------------------------------
 */

/**
 * Leaves under `attributes.*` that are not profile-field keys.
 *
 * Every profile-field answer is indexed under its own key
 * (`attributes.terms.gender`, `attributes.number.height`, …). These five are
 * the engine's own inputs and are named here so the document builder and the
 * query builder cannot spell them differently. Snake case, like a field key,
 * so they cannot collide with the `[a-z0-9_]` catalogue either — no seeded
 * field is called any of these.
 */
export const PEOPLE_FIELDS = {
  /** `number` — the birthdate as days since the epoch (`birthDaysOf`). */
  birthDays: 'birth_days',
  /** `terms` — the candidate's own `who_i_want_to_date` answer. */
  seeking: 'seeking',
  /** `number` — the candidate's own age filter, lower bound. */
  prefAgeMin: 'pref_age_min',
  /** `number` — the candidate's own age filter, upper bound. */
  prefAgeMax: 'pref_age_max',
  /** `bool` — holds `fast_track`. */
  priority: 'priority',
} as const;

/**
 * The two profile fields indexed **whatever their visibility**, because they
 * are filter inputs rather than displayed values: the age gate and the
 * candidate's own seeking answer. Every other answer enters the document only
 * when public. PRD §12 q366; ADR-073 §3.
 */
export const PEOPLE_FILTER_INPUT_FIELD_KEYS = ['birthdate', 'who_i_want_to_date'] as const;

/** The badge keys that make a candidate "verified" to the engine (`VER-1`). */
export const PEOPLE_VERIFIED_BADGE_KEYS = ['photo_verified', 'id_verified'] as const;

/*
 * ---------------------------------------------------------------------------
 * Wire shapes
 * ---------------------------------------------------------------------------
 */

const AgeYearsSchema = z.int().min(0).max(120);

/**
 * Feature map §15's basic filters, less the two that are profile answers
 * rather than preferences (gender is `who_i_want_to_date`; "similar interests"
 * compares against the viewer's own `interests`) — plus the relaxation switch.
 */
export const DatingBasicFiltersSchema = z
  .object({
    ageMin: AgeYearsSchema.nullable(),
    ageMax: AgeYearsSchema.nullable(),
    /** `null` means the region's `search.default_radius_km`. */
    distanceKm: z.int().min(1).max(20_000).nullable(),
    verifiedOnly: z.boolean(),
    /** Option keys of the `languages` field; empty means no language filter. */
    languages: z.array(TaxonomyKeySchema).max(50),
    /** At least one interest in common with the viewer. */
    similarInterests: z.boolean(),
    /** Feature map §15: "show others if I run out". */
    showOthersWhenExhausted: z.boolean(),
  })
  .strict()
  .refine(
    (value) => value.ageMin === null || value.ageMax === null || value.ageMin <= value.ageMax,
    { message: 'ageMin must not exceed ageMax', path: ['ageMin'] },
  );
export type DatingBasicFilters = z.infer<typeof DatingBasicFiltersSchema>;

export const DEFAULT_DATING_BASIC_FILTERS: DatingBasicFilters = Object.freeze({
  ageMin: null,
  ageMax: null,
  distanceKm: null,
  verifiedOnly: false,
  languages: [],
  similarInterests: false,
  showOthersWhenExhausted: false,
});

/** A range on a `number` field (height, in the field's own unit). */
export const DatingNumberRangeSchema = z
  .object({
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
  })
  .strict()
  .refine((value) => value.min !== undefined || value.max !== undefined, {
    message: 'a range needs at least one bound',
  })
  .refine((value) => value.min === undefined || value.max === undefined || value.min <= value.max, {
    message: 'min must not exceed max',
    path: ['min'],
  });

/**
 * One advanced filter: option keys for a select field, a range for a number
 * field. Which shape a key takes is the *field's* type, resolved server-side
 * against the catalogue — the same rule `AttributeFilterValueSchema` follows.
 */
export const DatingAdvancedFilterValueSchema = z.union([
  z.array(TaxonomyKeySchema).min(1).max(50),
  DatingNumberRangeSchema,
]);
export type DatingAdvancedFilterValue = z.infer<typeof DatingAdvancedFilterValueSchema>;

/** Keyed by profile-field key. Empty object = no advanced filters. */
export const DatingAdvancedFiltersSchema = z.record(
  TaxonomyKeySchema,
  DatingAdvancedFilterValueSchema,
);
export type DatingAdvancedFilters = z.infer<typeof DatingAdvancedFiltersSchema>;

/** Which entitlement a filter sits behind. */
export const DATING_FILTER_TIERS = ['basic', 'advanced', 'ethnicity'] as const;
export const DatingFilterTierSchema = z.enum(DATING_FILTER_TIERS);
export type DatingFilterTier = z.infer<typeof DatingFilterTierSchema>;

/** One filterable field as the settings screen renders it. */
export const DatingFilterFieldSchema = z
  .object({
    key: TaxonomyKeySchema,
    label: z.string(),
    type: z.enum(['single_select', 'multi_select', 'number']),
    tier: DatingFilterTierSchema,
    unit: z.string().nullable(),
    /** Inline options, or `null` for a number field or a catalogue-backed one. */
    options: z.array(z.object({ key: TaxonomyKeySchema, label: z.string() }).strict()).nullable(),
  })
  .strict();
export type DatingFilterField = z.infer<typeof DatingFilterFieldSchema>;

/** A `can()` answer, as the screen shows it beside a locked tier. */
export const DatingFilterAccessSchema = z
  .object({
    allowed: z.boolean(),
    reason: z.enum(['flag', 'geo', 'mode', 'plan', 'role', 'quota']).optional(),
    upgradePath: z.string().optional(),
  })
  .strict();
export type DatingFilterAccess = z.infer<typeof DatingFilterAccessSchema>;

/** `GET /me/dating/filters`. */
export const DatingFiltersViewSchema = z
  .object({
    basic: DatingBasicFiltersSchema,
    advanced: DatingAdvancedFiltersSchema,
    /** The viewer's `who_i_want_to_date` answer — edited on the profile, shown here. */
    seeking: z.array(TaxonomyKeySchema),
    fields: z.array(DatingFilterFieldSchema),
    access: z
      .object({
        advanced: DatingFilterAccessSchema,
        ethnicity: DatingFilterAccessSchema,
      })
      .strict(),
  })
  .strict();
export type DatingFiltersView = z.infer<typeof DatingFiltersViewSchema>;

/** One row of a candidate page. Ids only — P66's swipe card hydrates it. */
export const DatingCandidateSchema = z
  .object({
    userId: IdSchema,
    distanceKm: z.number().nonnegative().nullable(),
    /** Outside the viewer's basic/advanced filters, shown because they ran out. */
    relaxed: z.boolean(),
  })
  .strict();
export type DatingCandidate = z.infer<typeof DatingCandidateSchema>;

/** Why a page is empty when it is not simply exhausted. */
export const DATING_CANDIDATE_PAGE_REASONS = ['no_location'] as const;

/** `GET /me/dating/candidates`. */
export const DatingCandidatePageSchema = z
  .object({
    items: z.array(DatingCandidateSchema),
    nextCursor: z.string().nullable(),
    reason: z.enum(DATING_CANDIDATE_PAGE_REASONS).nullable(),
  })
  .strict();
export type DatingCandidatePage = z.infer<typeof DatingCandidatePageSchema>;

/** The cursor's payload — a seed and the last id served under it. */
export const DatingCandidateCursorSchema = z
  .object({
    seed: z.string().min(1).max(200),
    after: IdSchema,
  })
  .strict();
export type DatingCandidateCursor = z.infer<typeof DatingCandidateCursorSchema>;

/*
 * ---------------------------------------------------------------------------
 * Swipes, the like quota and Backtrack (`DATE-1`; P66 · TASK-066; ADR-074)
 * ---------------------------------------------------------------------------
 *
 * Two decision tables live here because two surfaces apply them: the API
 * decides under a row lock and the client decides what to draw (a greyed
 * Backtrack button, a card that will not take a second like). A rule the web
 * and the phone could restate differently is a rule that belongs in contracts.
 */

/** What a person does to a card: like (right) or pass (left). */
export const SWIPE_ACTIONS = ['like', 'pass'] as const;
export const SwipeActionSchema = z.enum(SWIPE_ACTIONS);
export type SwipeAction = z.infer<typeof SwipeActionSchema>;

/**
 * What the append-only log records: the two swipes, and a backtrack. The
 * PostgreSQL state row only ever holds a swipe — a backtrack is an
 * `undone_at` on it — so the log is the only place a backtrack is a row.
 */
export const SWIPE_LOG_KINDS = ['like', 'pass', 'backtrack'] as const;
export const SwipeLogKindSchema = z.enum(SWIPE_LOG_KINDS);
export type SwipeLogKind = z.infer<typeof SwipeLogKindSchema>;

/**
 * The counter name of the daily like quota inside `QuotaService`.
 *
 * Not a feature key: the ceiling is `dating.daily_like_quota` (a plan-scoped
 * config row) and the bypass is `dating.likes.unlimited` (a boolean grant), so
 * there is no `quota`-kind cell for likes in the matrix. The Redis key is
 * `quota:v1:{userId}:dating.likes:d<day>` — PDD §5.1's `like_quota:{userId}`
 * with the period in the key, which is what makes the reset a key that does
 * not exist yet rather than a job.
 */
export const LIKE_QUOTA_COUNTER_KEY = 'dating.likes';

/** The state row the two decision tables read: the live relation, or nothing. */
export interface SwipeRelation {
  readonly action: SwipeAction;
  /** Set when a pass was backtracked; a like is never undone. */
  readonly undoneAt: string | null;
}

/** What a swipe does to the pair — one of the three is not a refusal at all. */
export const SWIPE_DECISIONS = ['write', 'idempotent', 'already_swiped'] as const;
export type SwipeDecision = (typeof SWIPE_DECISIONS)[number];

/**
 * What a swipe does to the pair `(actor, target)` given what is there now.
 *
 * - nothing, or an undone pass → **write** (a backtrack reopened the pair);
 * - the same live action → **idempotent**: answer what is there, spend nothing;
 * - the other live action → **already_swiped**: only Backtrack reopens a pair.
 *   A like written over a live pass would make Backtrack pointless, and a pass
 *   written over a live like would silently withdraw something P67 may have
 *   matched on.
 */
export function swipeDecision(
  current: SwipeRelation | null,
  requested: SwipeAction,
): SwipeDecision {
  if (current === null || current.undoneAt !== null) return 'write';
  return current.action === requested ? 'idempotent' : 'already_swiped';
}

/** Why a backtrack is refused. */
export const DATING_BACKTRACK_REFUSALS = ['nothing_to_undo', 'last_swipe_was_like'] as const;
export const DatingBacktrackRefusalSchema = z.enum(DATING_BACKTRACK_REFUSALS);
export type DatingBacktrackRefusal = z.infer<typeof DatingBacktrackRefusalSchema>;

export type BacktrackDecision = 'undo' | DatingBacktrackRefusal;

/**
 * Feature map §15: "Backtrack (undo left only)". The row handed in is the
 * actor's **most recent swipe of any kind**, undone or not:
 *
 * - none → `nothing_to_undo`;
 * - a like → `last_swipe_was_like` (a like may already have been matched on);
 * - a pass already undone → `nothing_to_undo` — no chaining: the swipe before
 *   it was not "the last pass" when it was made, and widening this later
 *   breaks nothing (PRD §12 q374);
 * - a live pass → `undo`.
 */
export function backtrackDecision(latest: SwipeRelation | null): BacktrackDecision {
  if (latest === null) return 'nothing_to_undo';
  if (latest.action === 'like') return 'last_swipe_was_like';
  if (latest.undoneAt !== null) return 'nothing_to_undo';
  return 'undo';
}

/*
 * ---------------------------------------------------------------------------
 * Wire shapes — `/me/dating/swipes`, `/admin/dating/feed-rules`
 * ---------------------------------------------------------------------------
 */

/**
 * The like quota as a screen shows it. `unlimited` is the
 * `dating.likes.unlimited` grant; the three figures are `null` under it
 * because nothing is counted. `unlimited: false` with a `null` limit means
 * the ceiling is not configured (`dating.daily_like_quota` has no row): a
 * pass still works, a like is refused.
 */
export const DatingLikeQuotaSchema = z
  .object({
    unlimited: z.boolean(),
    limit: z.int().nonnegative().nullable(),
    remaining: z.int().nonnegative().nullable(),
    resetsAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type DatingLikeQuota = z.infer<typeof DatingLikeQuotaSchema>;

/** `POST /me/dating/swipes`. */
export const DatingSwipeRequestSchema = z
  .object({
    targetId: IdSchema,
    action: SwipeActionSchema,
  })
  .strict();
export type DatingSwipeRequest = z.infer<typeof DatingSwipeRequestSchema>;

export const DatingSwipeResultSchema = z
  .object({
    targetId: IdSchema,
    action: SwipeActionSchema,
    swipedAt: IsoDateTimeSchema,
    /** The target holds a live like on the actor. P67 turns this into a match. */
    mutual: z.boolean(),
    /** `false` when the same swipe was already on the row — nothing was spent. */
    recorded: z.boolean(),
    likes: DatingLikeQuotaSchema,
  })
  .strict();
export type DatingSwipeResult = z.infer<typeof DatingSwipeResultSchema>;

/** `POST /me/dating/swipes/backtrack`. The client puts this card back on top. */
export const DatingBacktrackResultSchema = z
  .object({
    targetId: IdSchema,
    undoneAt: IsoDateTimeSchema,
  })
  .strict();
export type DatingBacktrackResult = z.infer<typeof DatingBacktrackResultSchema>;

/** The pass Backtrack would undo right now, if any. */
export const DatingUndoablePassSchema = z
  .object({
    targetId: IdSchema,
    swipedAt: IsoDateTimeSchema,
  })
  .strict();
export type DatingUndoablePass = z.infer<typeof DatingUndoablePassSchema>;

/** `GET /me/dating/swipes`. */
export const DatingSwipeStatusSchema = z
  .object({
    likes: DatingLikeQuotaSchema,
    backtrack: z
      .object({
        /** `can('dating.backtrack')`, peeked. */
        allowed: z.boolean(),
        reason: z.enum(['flag', 'geo', 'mode', 'plan', 'role', 'quota']).optional(),
        undoable: DatingUndoablePassSchema.nullable(),
      })
      .strict(),
  })
  .strict();
export type DatingSwipeStatus = z.infer<typeof DatingSwipeStatusSchema>;

/** One stored row of a config key, as the admin feed-rules view lists it. */
export const AdminDatingConfigRowSchema = z
  .object({
    scope: z.string().min(1),
    value: z.unknown(),
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type AdminDatingConfigRow = z.infer<typeof AdminDatingConfigRowSchema>;

/**
 * `GET /admin/dating/feed-rules` — feature map §15's "Feed config, quota
 * manager, reset scheduler, entitlements" as one explained view. Nothing here
 * is edited here: a rule is a `/admin/config` row and a grant is a
 * `/admin/plans` cell, and the view names which.
 */
export const AdminDatingFeedRulesSchema = z
  .object({
    likeQuota: z
      .object({
        key: z.literal('dating.daily_like_quota'),
        /** False until an administrator writes a row: likes are refused until then. */
        configured: z.boolean(),
        rows: z.array(AdminDatingConfigRowSchema),
        counterKey: z.literal(LIKE_QUOTA_COUNTER_KEY),
        editor: z.literal('/admin/config'),
      })
      .strict(),
    reset: z
      .object({
        timeZone: z.string().min(1),
        resetCron: z.string().min(1),
        reconcileCron: z.string().min(1),
        editor: z.literal('/admin/config'),
      })
      .strict(),
    grants: z
      .object({
        unlimitedLikes: z.literal('dating.likes.unlimited'),
        backtrack: z.literal('dating.backtrack'),
        editor: z.literal('/admin/plans'),
      })
      .strict(),
    engine: z
      .object({
        weights: DatingWeightsSchema,
        poolSize: z.int().positive(),
        cacheSeconds: z.int().positive(),
        hiddenWhenModeOff: z.boolean(),
        editor: z.literal('/admin/config'),
      })
      .strict(),
  })
  .strict();
export type AdminDatingFeedRules = z.infer<typeof AdminDatingFeedRulesSchema>;
