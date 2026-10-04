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
import { InstantMatchRulesSchema } from './instant-match.js';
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
  /**
   * Inside a live Spotlight window (P68, `DATE-5`). Optional so a pool built
   * before P68 ranks exactly as it did.
   */
  readonly spotlight?: boolean;
  /**
   * TASK-092g · the multiplier the live window was bought at, when it came from
   * a boost pack with its own terms (feature map §39 "Boost SKUs,
   * duration/multiplier"). Absent: the viewer's region's `spotlightMultiplier`.
   */
  readonly spotlightMultiplier?: number;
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

/** Options the ranking takes beyond the weights (P68). */
export interface RankingOptions {
  /**
   * `dating.spotlight_multiplier`: a spotlighted candidate scores
   * `(1 + score) × multiplier`. The `1 +` is what lets a boost lift somebody
   * out of a pool that scores zero — which, with the shipped weights, is most
   * of it. Absent or 1, nothing changes.
   */
  readonly spotlightMultiplier?: number;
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
  options: RankingOptions = {},
): RankedCandidate[] {
  if (candidates.length === 0) return [];
  const multiplier = options.spotlightMultiplier ?? 1;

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

    const base =
      weights.priority * (candidate.priority ? 1 : 0) +
      weights.likedYou * (candidate.likedYou ? 1 : 0) +
      weights.proximity * proximity +
      weights.recency * recency +
      weights.sharedInterests * Math.min(1, shared) +
      weights.verified * (candidate.verified ? 1 : 0);
    const own = candidate.spotlightMultiplier ?? multiplier;
    const score = candidate.spotlight === true && own !== 1 ? (1 + base) * own : base;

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
 * P68 adds `superswipe` and `note`: each is a like with a signal attached, and
 * the log records which, so `AUTH-8`'s trail says what was sent.
 */
export const SWIPE_LOG_KINDS = ['like', 'pass', 'backtrack', 'superswipe', 'note'] as const;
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

/*
 * ---------------------------------------------------------------------------
 * Matches — P67 · `DATE-4` (PDD §10 "Match timers"; feature map §15 row 5)
 *
 * Everything three processes must agree about lives here as pure functions:
 * who moves first (`firstMoveDecision`), whether an Opening Move lifts that
 * (`firstMoveBypass`), whether a message may go into the chat right now
 * (`matchChatDecision`), whether an extend or a rematch is possible
 * (`extendDecision`, `rematchDecision`) and the timer arithmetic. The API
 * locks, re-reads, asks, writes; the clients draw the answer they are sent.
 * ---------------------------------------------------------------------------
 */

/**
 * A match is `active` (the timer runs, or the first move was made), `expired`
 * (nobody moved in time — rematch reopens it) or `unmatched` (terminal).
 */
export const MATCH_STATUSES = ['active', 'expired', 'unmatched'] as const;
export const MatchStatusSchema = z.enum(MATCH_STATUSES);
export type MatchStatus = z.infer<typeof MatchStatusSchema>;

/**
 * How a match came to exist (P87c · `EVT-10`; ADR-108).
 *
 * `mutual_like` is P67's: two live likes, re-verified through `DATING_LIKES`.
 * `event_qr` is a code shown at an event and scanned by another attendee —
 * and it writes **no** `dating_swipes` row, because nobody liked anybody. The
 * column exists so that the difference is recorded rather than inferred: a
 * relation whose origin is unwritten is one somebody will later guess at.
 * `bee` (P105b · `DATE-7`; ADR-161) is a Bee proposal both people accepted —
 * no like either, and the proposal row names the match it made.
 */
export const MATCH_ORIGINS = ['mutual_like', 'event_qr', 'bee'] as const;
export const MatchOriginSchema = z.enum(MATCH_ORIGINS);
export type MatchOrigin = z.infer<typeof MatchOriginSchema>;

/**
 * The profile answers the first-move rule reads, whatever their visibility —
 * rule *inputs*, never displayed, the `PEOPLE_FILTER_INPUT_FIELD_KEYS`
 * argument. `orientation` is a sensitive field; it leaves the profile module
 * only as the input to a boolean decision.
 */
export const MATCH_RULE_INPUT_FIELD_KEYS = ['gender', 'orientation', 'opening_moves'] as const;

/** The two sides of a pair in one order, so `UNIQUE (user_a, user_b)` holds. */
export function matchPairOf(
  a: string,
  b: string,
): { readonly userA: string; readonly userB: string } {
  if (a === b) throw new Error('a match needs two different people');
  return a < b ? { userA: a, userB: b } : { userA: b, userB: a };
}

/*
 * ------------------------------------------------------- first-move rules
 */

const OptionKeySchema = z.string().trim().min(1).max(200);

/**
 * Who a side of a rule is: a party matches when its gender is one of
 * `genders` (when given) *and* one of its orientations is in `orientations`
 * (when given). A selector must name at least one list — one that named
 * neither would match everyone and turn every match into a one-way rule.
 */
export const MatchPartySelectorSchema = z
  .object({
    genders: z.array(OptionKeySchema).min(1).max(50).optional(),
    orientations: z.array(OptionKeySchema).min(1).max(50).optional(),
  })
  .strict()
  .refine((selector) => selector.genders !== undefined || selector.orientations !== undefined, {
    message: 'a party selector names genders, orientations or both',
  });
export type MatchPartySelector = z.infer<typeof MatchPartySelectorSchema>;

/** "When `mover` matches one person and `other` the other, `mover` moves first." */
export const MatchFirstMoveRuleSchema = z
  .object({ mover: MatchPartySelectorSchema, other: MatchPartySelectorSchema })
  .strict();
export type MatchFirstMoveRule = z.infer<typeof MatchFirstMoveRuleSchema>;

/**
 * `match.first_move_rules`. Ships **empty** — either party may move first —
 * because the `gender` and `orientation` option lists ship empty for an
 * administrator to write (PRD §12 q41, q370), and a rule written here against
 * keys nobody has chosen yet would match nobody. Feature map §15 names the
 * dimensions ("gender/orientation/nonbinary") and no rule; nonbinary is the
 * case no rule lists, which is why an unlisted gender falls through to
 * "either" rather than to a refusal.
 */
export const MatchFirstMoveRulesSchema = z
  .object({ rules: z.array(MatchFirstMoveRuleSchema).max(50) })
  .strict();
export type MatchFirstMoveRules = z.infer<typeof MatchFirstMoveRulesSchema>;

export const DEFAULT_MATCH_FIRST_MOVE_RULES: MatchFirstMoveRules = Object.freeze({ rules: [] });

/** What the rule reads about one person. */
export interface MatchPartyFacts {
  readonly gender: string | undefined;
  readonly orientations: readonly string[];
}

export function partyMatchesSelector(
  party: MatchPartyFacts,
  selector: MatchPartySelector,
): boolean {
  if (
    selector.genders !== undefined &&
    (party.gender === undefined || !selector.genders.includes(party.gender))
  ) {
    return false;
  }
  if (selector.orientations !== undefined) {
    const wanted: readonly string[] = selector.orientations;
    if (!party.orientations.some((key) => wanted.includes(key))) return false;
  }
  return true;
}

/**
 * Who moves first: `'a'`, `'b'`, or `null` for either.
 *
 * A rule fires in both directions; when the rules make *both* people the
 * mover (a symmetric pair, or two rules that disagree) the answer is `null`,
 * because a rule that names both sides has named nobody. No rule, or a person
 * of an unlisted gender (nonbinary under a binary rule), is `null` too.
 */
export function firstMoveDecision(
  a: MatchPartyFacts,
  b: MatchPartyFacts,
  rules: MatchFirstMoveRules,
): 'a' | 'b' | null {
  let aMoves = false;
  let bMoves = false;
  for (const rule of rules.rules) {
    if (partyMatchesSelector(a, rule.mover) && partyMatchesSelector(b, rule.other)) aMoves = true;
    if (partyMatchesSelector(b, rule.mover) && partyMatchesSelector(a, rule.other)) bMoves = true;
  }
  if (aMoves === bMoves) return null;
  return aMoves ? 'a' : 'b';
}

/**
 * The Opening-Move bypass (feature map §15): when the person who must move
 * first has set an Opening Move on their profile, the other person may answer
 * it — so either may write. The timer is untouched. `openingMovesOn` is the
 * `opening_moves` flag resolved for the mover, because a region where the
 * feature is off has no Opening Moves to answer.
 */
export function firstMoveBypass(input: {
  readonly mover: 'a' | 'b' | null;
  readonly moverHasOpeningMove: boolean;
  readonly openingMovesOn: boolean;
}): boolean {
  return input.mover !== null && input.openingMovesOn && input.moverHasOpeningMove;
}

/*
 * ------------------------------------------------- the row as rules read it
 */

/** The match row, as every decision table below reads it. Instants are ISO strings. */
export interface MatchRelation {
  readonly status: MatchStatus;
  readonly userA: string;
  readonly userB: string;
  /** Who must write first, or `null` for either. Fixed at creation. */
  readonly firstMover: string | null;
  readonly firstMoveBypass: boolean;
  readonly firstMessageAt: string | null;
  readonly expiresAt: string;
  /** Set while a party's Date Mode is off and `dating.mode_off_effects.pauseMatchTimers` holds. */
  readonly pausedAt: string | null;
  readonly extendCount: number;
}

/** Is the first-move window open — nobody has written, the clock runs, and it has not run out? */
export function matchTimerRunning(match: MatchRelation, now: Date): boolean {
  return (
    match.status === 'active' &&
    match.firstMessageAt === null &&
    match.pausedAt === null &&
    now.getTime() < Date.parse(match.expiresAt)
  );
}

/** A deadline the job has not yet acted on: the column decides, the job is a mirror (P58). */
export function matchTimerLapsed(match: MatchRelation, now: Date): boolean {
  return (
    match.status === 'active' &&
    match.firstMessageAt === null &&
    match.pausedAt === null &&
    now.getTime() >= Date.parse(match.expiresAt)
  );
}

/*
 * ------------------------------------------------------------ the chat gate
 */

export const MATCH_CHAT_LOCK_REASONS = ['first_move', 'expired', 'unmatched', 'mode_off'] as const;
export const MatchChatLockReasonSchema = z.enum(MATCH_CHAT_LOCK_REASONS);
export type MatchChatLockReason = z.infer<typeof MatchChatLockReasonSchema>;

export type MatchChatDecision =
  { readonly allowed: true } | { readonly allowed: false; readonly reason: MatchChatLockReason };

/**
 * May `senderId` write into this match's conversation right now?
 *
 * In order: an unmatched or expired match is closed; a deadline that has
 * passed is `expired` even before the job flips the row; a paused match is
 * `mode_off` unless `dating.mode_off_effects.chatsWritable`; and while nobody
 * has written, only the mover may — unless the Opening-Move bypass holds or
 * there is no mover. Once the first message exists, both may write.
 */
export function matchChatDecision(
  match: MatchRelation,
  senderId: string,
  now: Date,
  effects: { readonly chatsWritable: boolean },
): MatchChatDecision {
  if (match.status === 'unmatched') return { allowed: false, reason: 'unmatched' };
  if (match.status === 'expired' || matchTimerLapsed(match, now)) {
    return { allowed: false, reason: 'expired' };
  }
  if (match.pausedAt !== null && !effects.chatsWritable) {
    return { allowed: false, reason: 'mode_off' };
  }
  if (
    match.firstMessageAt === null &&
    match.firstMover !== null &&
    !match.firstMoveBypass &&
    senderId !== match.firstMover
  ) {
    return { allowed: false, reason: 'first_move' };
  }
  return { allowed: true };
}

/*
 * ------------------------------------------------------- extend and rematch
 */

export const MATCH_EXTEND_REFUSALS = [
  'not_active',
  'already_moved',
  'expired',
  'paused',
  'limit_reached',
] as const;
export const MatchExtendRefusalSchema = z.enum(MATCH_EXTEND_REFUSALS);
export type MatchExtendRefusal = z.infer<typeof MatchExtendRefusalSchema>;
export type ExtendDecision = 'extend' | MatchExtendRefusal;

/**
 * Feature map §15: "extend (+72h, limit)". An extend adds `hours` to a
 * running first-move window, at most `limit` times per match. A match that
 * has been written to has nothing to extend; a paused one waits for Date Mode.
 */
export function extendDecision(match: MatchRelation, limit: number, now: Date): ExtendDecision {
  if (match.status !== 'active') return 'not_active';
  if (match.firstMessageAt !== null) return 'already_moved';
  if (match.pausedAt !== null) return 'paused';
  if (now.getTime() >= Date.parse(match.expiresAt)) return 'expired';
  if (match.extendCount >= limit) return 'limit_reached';
  return 'extend';
}

export const MATCH_REMATCH_REFUSALS = ['not_expired', 'unmatched'] as const;
export const MatchRematchRefusalSchema = z.enum(MATCH_REMATCH_REFUSALS);
export type MatchRematchRefusal = z.infer<typeof MatchRematchRefusalSchema>;
export type RematchDecision = 'rematch' | MatchRematchRefusal;

/** Rematch reopens an **expired** match with a fresh window. An unmatched pair is closed for good. */
export function rematchDecision(match: MatchRelation): RematchDecision {
  if (match.status === 'unmatched') return 'unmatched';
  if (match.status !== 'expired') return 'not_expired';
  return 'rematch';
}

/*
 * ---------------------------------------------------------- timer arithmetic
 */

const MS_PER_HOUR = 60 * 60 * 1_000;

/** `from + hours` — the first-move window, from creation or a rematch. */
export function matchExpiresAt(from: Date, hours: number): Date {
  return new Date(from.getTime() + hours * MS_PER_HOUR);
}

/** An extend adds to the deadline itself (+72h), not to "now". */
export function extendedExpiresAt(expiresAt: Date, hours: number): Date {
  return new Date(expiresAt.getTime() + hours * MS_PER_HOUR);
}

/** Resuming shifts the deadline by exactly the time it stood still. */
export function resumedExpiresAt(expiresAt: Date, pausedAt: Date, now: Date): Date {
  return new Date(expiresAt.getTime() + Math.max(0, now.getTime() - pausedAt.getTime()));
}

/**
 * When the "expiring match" notice fires: `noticeHours` before the deadline,
 * or `null` when that instant is already behind `now` (a short window after a
 * long notice sends nothing rather than something instantly stale).
 */
export function matchExpiringNoticeAt(
  expiresAt: Date,
  noticeHours: number,
  now: Date,
): Date | null {
  const fireAt = new Date(expiresAt.getTime() - noticeHours * MS_PER_HOUR);
  return fireAt.getTime() > now.getTime() ? fireAt : null;
}

/*
 * --------------------------------------------------------------- wire shapes
 */

export const MATCH_FIRST_MOVERS = ['you', 'them', 'either'] as const;
export const MatchFirstMoverSchema = z.enum(MATCH_FIRST_MOVERS);
export type MatchFirstMover = z.infer<typeof MatchFirstMoverSchema>;

/** One match as the viewer sees it — never the other person's rule inputs. */
export const DatingMatchSchema = z
  .object({
    id: IdSchema,
    otherUserId: IdSchema,
    status: MatchStatusSchema,
    conversationId: IdSchema.nullable(),
    firstMove: z
      .object({
        mover: MatchFirstMoverSchema,
        /** The Opening-Move bypass: either may write although `mover` names somebody. */
        bypass: z.boolean(),
        madeAt: IsoDateTimeSchema.nullable(),
      })
      .strict(),
    expiresAt: IsoDateTimeSchema,
    pausedAt: IsoDateTimeSchema.nullable(),
    extend: z
      .object({
        count: z.int().min(0),
        /** `match.extend_limit`, or `null` while no administrator has set it (extends are refused). */
        limit: z.int().positive().nullable(),
        hours: z.int().positive(),
        /** `can('dating.extend')` without spending, and the decision table. */
        allowed: z.boolean(),
        reason: z.string().optional(),
      })
      .strict(),
    rematch: z
      .object({
        count: z.int().min(0),
        allowed: z.boolean(),
        reason: z.string().optional(),
      })
      .strict(),
    chat: z
      .object({
        writable: z.boolean(),
        lock: MatchChatLockReasonSchema.nullable(),
      })
      .strict(),
    /**
     * P71 · `DATE-7`: the other person is snoozed — feature map §15's "Away
     * status". `statusKey` is a `snooze_statuses` catalogue key (the client
     * renders its label) or `null`; `until` is `null` for an indefinite
     * snooze. Their Incognito is never shown: that would disclose it.
     */
    counterpartAway: z
      .object({
        statusKey: z.string().max(80).nullable(),
        until: IsoDateTimeSchema.nullable(),
      })
      .strict()
      .nullable(),
    /**
     * P87c · `EVT-10`: how this match was made, and — for `event_qr` — which
     * event the two people were at. The event id alone: what the event *is*
     * is the event module's to answer, and a name frozen here would be the
     * one that goes stale.
     */
    origin: MatchOriginSchema,
    originEventId: IdSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type DatingMatch = z.infer<typeof DatingMatchSchema>;

/**
 * P87c · `EVT-10`: what a scan of an event dating code answers — the match,
 * as its own side of it reads, and whether this call is what made it.
 *
 * `created: false` is a pair that was already matched. The code is spent
 * either way, and re-presenting the same code from the same phone answers the
 * same row rather than a 409, so a retried request is not a lost match.
 */
export const InstantMatchResultSchema = z
  .object({ match: DatingMatchSchema, created: z.boolean() })
  .strict();
export type InstantMatchResult = z.infer<typeof InstantMatchResultSchema>;

export const DatingMatchPageSchema = z
  .object({
    items: z.array(DatingMatchSchema),
    nextCursor: z.string().nullable(),
  })
  .strict();
export type DatingMatchPage = z.infer<typeof DatingMatchPageSchema>;

/** Unmatch, optionally filing a report on the other person in the same act (feature map §15 "unmatch"). */
export const DatingUnmatchRequestSchema = z
  .object({
    report: z
      .object({
        /** A `report_reasons` catalogue key. */
        reason: z.string().trim().min(1).max(120),
        note: z.string().trim().max(2000).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type DatingUnmatchRequest = z.infer<typeof DatingUnmatchRequestSchema>;

export const DatingUnmatchResultSchema = z
  .object({
    matchId: IdSchema,
    unmatchedAt: IsoDateTimeSchema,
    /** Whether the report was filed; `false` with a `report` means trust could not take it and the unmatch stands. */
    reported: z.boolean(),
  })
  .strict();
export type DatingUnmatchResult = z.infer<typeof DatingUnmatchResultSchema>;

/**
 * `GET /admin/dating/match-rules` — feature map §15's "Rules engine,
 * `match.default_expiry_hours`, `match.extend_hours`, `match.extend_limit`,
 * entitlements" as one explained view; nothing is edited here.
 */
export const AdminDatingMatchRulesSchema = z
  .object({
    timers: z
      .object({
        defaultExpiryHours: z.int().positive(),
        extendHours: z.int().positive(),
        extendLimit: z
          .object({
            key: z.literal('match.extend_limit'),
            configured: z.boolean(),
            rows: z.array(AdminDatingConfigRowSchema),
          })
          .strict(),
        expiringNoticeHours: z
          .object({
            key: z.literal('match.expiring_notice_hours'),
            configured: z.boolean(),
            rows: z.array(AdminDatingConfigRowSchema),
          })
          .strict(),
        pausedWhenModeOff: z.boolean(),
        chatsWritableWhenModeOff: z.boolean(),
        editor: z.literal('/admin/config'),
      })
      .strict(),
    firstMove: z
      .object({
        key: z.literal('match.first_move_rules'),
        rules: MatchFirstMoveRulesSchema,
        inputs: z.array(z.enum(MATCH_RULE_INPUT_FIELD_KEYS)),
        openingMovesFlag: z.literal('opening_moves'),
        editor: z.literal('/admin/config'),
        flagEditor: z.literal('/admin/flags'),
      })
      .strict(),
    grants: z
      .object({
        extend: z.literal('dating.extend'),
        rematch: z.literal('dating.rematch'),
        editor: z.literal('/admin/plans'),
      })
      .strict(),
    /**
     * P87c · `EVT-10`: Instant Match at an event, **explained rather than
     * edited**. §40 gives it no node of its own, so it sits on Dating ▸
     * Matching Rules beside the other way a match comes to exist — and every
     * figure is a row somebody else's screen owns (P85e's rule).
     *
     * `rules` is the resolved `dating.instant_match_rules` value: it always
     * has one, because the window and the kind list are restrictions and no
     * row would mean no restriction. What keeps the feature closed is
     * `flagKey`, which ships off.
     */
    instantMatch: z
      .object({
        key: z.literal('dating.instant_match_rules'),
        rules: InstantMatchRulesSchema,
        rows: z.array(AdminDatingConfigRowSchema),
        flagKey: z.literal('instant_match'),
        /** No feature key: §29 sells no tier of it (PRD §12 q543). */
        featureKey: z.null(),
        editor: z.literal('/admin/config'),
        flagEditor: z.literal('/admin/flags'),
      })
      .strict(),
  })
  .strict();
export type AdminDatingMatchRules = z.infer<typeof AdminDatingMatchRulesSchema>;

/**
 * Where a dating notification lands (P67): the match chat. One template,
 * so the copy in `apps/api` and the routes in the two clients cannot spell
 * it differently — the `RPS_PLAY_DEEP_LINK_TEMPLATE` arrangement.
 */
export const MATCH_CHAT_DEEP_LINK_TEMPLATE = '/messages/{{conversationId}}';

/*
 * ---------------------------------------------------------------------------
 * Liked You, Notes, SuperSwipe, Spotlight, Discover — P68 · `DATE-5`, `DATE-3`
 * (feature map §15 rows 4, 6–9; ADR-076)
 *
 * A SuperSwipe and a Note are **likes with something attached**: each writes
 * the pair's `dating_swipes` like (so P67 matches on it exactly as on a plain
 * like) and a `dating_like_signals` row that says which. What they spend is a
 * wallet credit (`wallet.ts`), never a daily like.
 * ---------------------------------------------------------------------------
 */

/** What a like can carry. A plain like carries nothing and has no signal row. */
export const DATING_LIKE_SIGNALS = ['superswipe', 'note'] as const;
export const DatingLikeSignalSchema = z.enum(DATING_LIKE_SIGNALS);
export type DatingLikeSignal = z.infer<typeof DatingLikeSignalSchema>;

/** Feature map §15: a Note is "on photo/prompt" — what it answers. */
export const DATING_NOTE_ANCHOR_KINDS = ['photo', 'prompt'] as const;
export const DatingNoteAnchorSchema = z
  .object({
    kind: z.enum(DATING_NOTE_ANCHOR_KINDS),
    /** The photo's media id or the prompt's key, as the profile page rendered it. */
    id: z.string().trim().min(1).max(100),
  })
  .strict();
export type DatingNoteAnchor = z.infer<typeof DatingNoteAnchorSchema>;

/**
 * The longest Note any configuration could allow. The live limit is
 * `messaging.note_max_length` (150, feature map §15) and is checked by the
 * API; this bound only stops a body no config row could admit.
 */
export const DATING_NOTE_HARD_MAX = 1_000;

/** `POST /me/dating/superswipes`. */
export const DatingSuperSwipeRequestSchema = z.object({ targetId: IdSchema }).strict();
export type DatingSuperSwipeRequest = z.infer<typeof DatingSuperSwipeRequestSchema>;

/** `POST /me/dating/notes`. */
export const DatingNoteRequestSchema = z
  .object({
    targetId: IdSchema,
    text: z.string().trim().min(1).max(DATING_NOTE_HARD_MAX),
    anchor: DatingNoteAnchorSchema.nullable().default(null),
  })
  .strict();
export type DatingNoteRequest = z.infer<typeof DatingNoteRequestSchema>;

/**
 * What a spend reports back — `WalletSpendSummarySchema`'s shape, restated so
 * this file does not import the wallet (the wallet test asserts they agree).
 */
export const DatingSpentSchema = z
  .object({
    kind: z.enum(['superswipe', 'spotlight', 'note']),
    from: z.enum(['unlimited', 'grant', 'purchase', 'adjustment']),
    available: z.int().nonnegative().nullable(),
  })
  .strict();

export const DatingSignalResultSchema = z
  .object({
    targetId: IdSchema,
    signal: z.enum(['superswipe', 'note']),
    sentAt: IsoDateTimeSchema,
    /** The target holds a live like on the sender; P67 turns it into a match. */
    mutual: z.boolean(),
    /** `false` when the same signal was already on the pair — nothing was spent. */
    recorded: z.boolean(),
    /** `null` when nothing was spent (`recorded: false`). */
    spent: DatingSpentSchema.nullable(),
  })
  .strict();
export type DatingSignalResult = z.infer<typeof DatingSignalResultSchema>;

/** What a signal does to a pair given what is there now — the `swipeDecision` shape. */
export const DATING_SIGNAL_DECISIONS = [
  'write',
  'idempotent',
  'already_liked',
  'already_swiped',
] as const;
export type DatingSignalDecision = (typeof DATING_SIGNAL_DECISIONS)[number];

/**
 * - nothing, or an undone pass → **write** the like and the signal;
 * - a live like carrying the same signal → **idempotent**: spend nothing;
 * - a live like with no signal, or the other signal → **already_liked**: a
 *   SuperSwipe or a Note *is* the like, not an upgrade of one already sent —
 *   the recipient may already have seen that like in Liked You, and a credit
 *   that re-ordered it afterwards would sell queue position (PRD §12 q392);
 * - a live pass → **already_swiped**: only Backtrack reopens a pair.
 */
export function signalDecision(
  current: SwipeRelation | null,
  currentSignal: DatingLikeSignal | null,
  requested: DatingLikeSignal,
): DatingSignalDecision {
  if (current === null || current.undoneAt !== null) return 'write';
  if (current.action === 'pass') return 'already_swiped';
  return currentSignal === requested ? 'idempotent' : 'already_liked';
}

/*
 * ---------------------------------------------------------------------------
 * Liked You — blurred for Free, full for `dating.liked_you.full`
 * ---------------------------------------------------------------------------
 */

/**
 * Notes and SuperSwipes before plain likes (feature map §15 "Notes &
 * SuperSwipes prioritized"). The two signals share one tier — no document
 * ranks one above the other (PRD §12 q393).
 */
export function likedYouTier(signal: DatingLikeSignal | null): 0 | 1 {
  return signal === null ? 1 : 0;
}

export interface LikedYouOrderable {
  readonly likerId: string;
  readonly signal: DatingLikeSignal | null;
  readonly likedAt: string;
}

/** Tier, then newest first, then the id — a total order, so a cursor is exact. */
export function likedYouOrder<T extends LikedYouOrderable>(items: readonly T[]): T[] {
  return items.toSorted(compareLikedYou);
}

export function compareLikedYou(a: LikedYouOrderable, b: LikedYouOrderable): number {
  const tier = likedYouTier(a.signal) - likedYouTier(b.signal);
  if (tier !== 0) return tier;
  const at = Date.parse(b.likedAt) - Date.parse(a.likedAt);
  if (at !== 0) return at;
  return a.likerId < b.likerId ? -1 : a.likerId > b.likerId ? 1 : 0;
}

/** `GET /me/dating/liked-you` query: the basic filters (feature map §15 "filters"). */
export const DatingLikedYouQuerySchema = z
  .object({
    minAge: z.coerce.number().int().min(18).max(120).optional(),
    maxAge: z.coerce.number().int().min(18).max(120).optional(),
    maxDistanceKm: z.coerce.number().int().min(1).max(20_000).optional(),
    verifiedOnly: z.stringbool().optional(),
    signal: DatingLikeSignalSchema.optional(),
    cursor: z.string().min(1).max(500).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
  })
  .strict();
export type DatingLikedYouQuery = z.infer<typeof DatingLikedYouQuerySchema>;

/** One person, fully shown — `dating.liked_you.full`. */
export const DatingLikedYouFullItemSchema = z
  .object({
    userId: IdSchema,
    displayName: z.string().nullable(),
    age: z.int().nonnegative().nullable(),
    distanceKm: z.number().nonnegative().nullable(),
    verified: z.boolean(),
    signal: DatingLikeSignalSchema.nullable(),
    note: z
      .object({ text: z.string(), anchor: DatingNoteAnchorSchema.nullable() })
      .strict()
      .nullable(),
    likedAt: IsoDateTimeSchema,
  })
  .strict();
export type DatingLikedYouFullItem = z.infer<typeof DatingLikedYouFullItemSchema>;

/**
 * One person, blurred — everything a Free account's grid can draw and nothing
 * that identifies anyone: no id, no name, no age, no distance, no Note text.
 * The blur is the *absence* of the facts, not an image filter a client could
 * undo (PRD §12 q394).
 */
export const DatingLikedYouBlurredItemSchema = z
  .object({
    signal: DatingLikeSignalSchema.nullable(),
    likedAt: IsoDateTimeSchema,
  })
  .strict();
export type DatingLikedYouBlurredItem = z.infer<typeof DatingLikedYouBlurredItemSchema>;

export const DatingLikedYouFullPageSchema = z
  .object({
    mode: z.literal('full'),
    total: z.int().nonnegative(),
    items: z.array(DatingLikedYouFullItemSchema),
    nextCursor: z.string().nullable(),
  })
  .strict();

export const DatingLikedYouBlurredPageSchema = z
  .object({
    mode: z.literal('blurred'),
    total: z.int().nonnegative(),
    items: z.array(DatingLikedYouBlurredItemSchema),
    /** A blurred grid never pages: the first page and the upgrade prompt. */
    nextCursor: z.null(),
    /** `can('dating.liked_you.full')`'s reason, so the client knows which prompt to draw. */
    reason: z.enum(['flag', 'geo', 'mode', 'plan', 'role', 'quota']),
  })
  .strict();

export const DatingLikedYouPageSchema = z.discriminatedUnion('mode', [
  DatingLikedYouFullPageSchema,
  DatingLikedYouBlurredPageSchema,
]);
export type DatingLikedYouPage = z.infer<typeof DatingLikedYouPageSchema>;

/** Where a full page resumes: the last item's sort key. */
export const DatingLikedYouCursorSchema = z
  .object({
    tier: z.int().min(0).max(1),
    likedAt: IsoDateTimeSchema,
    after: IdSchema,
  })
  .strict();
export type DatingLikedYouCursor = z.infer<typeof DatingLikedYouCursorSchema>;

/*
 * ---------------------------------------------------------------------------
 * Spotlight
 * ---------------------------------------------------------------------------
 */

/** `POST /me/dating/spotlight` — the window the credit bought. */
export const DatingSpotlightResultSchema = z
  .object({
    startsAt: IsoDateTimeSchema,
    endsAt: IsoDateTimeSchema,
    multiplier: z.number().positive(),
    spent: DatingSpentSchema,
  })
  .strict();
export type DatingSpotlightResult = z.infer<typeof DatingSpotlightResultSchema>;

/** `GET /me/dating/spotlight` — the window running or queued, if any. */
export const DatingSpotlightStatusSchema = z
  .object({
    active: z.boolean(),
    startsAt: IsoDateTimeSchema.nullable(),
    endsAt: IsoDateTimeSchema.nullable(),
    configured: z.boolean(),
  })
  .strict();
export type DatingSpotlightStatus = z.infer<typeof DatingSpotlightStatusSchema>;

/**
 * A Spotlight used while one is running starts when the running one ends, so
 * a second credit buys a second window rather than overlapping the first
 * (PRD §12 q395).
 */
export function spotlightWindow(
  latestEndsAt: Date | null,
  now: Date,
  minutes: number,
): { startsAt: Date; endsAt: Date } {
  const startsAt =
    latestEndsAt !== null && latestEndsAt.getTime() > now.getTime() ? latestEndsAt : now;
  return { startsAt, endsAt: new Date(startsAt.getTime() + minutes * 60_000) };
}

/*
 * ---------------------------------------------------------------------------
 * Discover — the daily "Recommended for You" set (`DATE-3`)
 * ---------------------------------------------------------------------------
 */

const HH_MM = /^([01]\d|2[0-3]):([0-5]\d)$/u;
const pad2 = (value: number): string => String(value).padStart(2, '0');

/** Shift a `YYYY-MM-DD` by whole days, in calendar arithmetic. */
export function shiftLocalDate(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const shifted = new Date(Date.UTC(year, month - 1, day + days));
  return `${String(shifted.getUTCFullYear())}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`;
}

/**
 * Which Discover day an instant falls in: the local date of the most recent
 * `discover.refresh_time`. Before 09:00 local it is still yesterday's set —
 * "daily refresh (09:00)" is when the set changes, not midnight.
 *
 * `local` is the instant read in the refresh zone (`isoToZonedLocal`), handed
 * in so this rule has no zone machinery of its own and the test can sweep DST
 * against the real reader.
 */
export function discoverDayOf(
  local: { readonly date: string; readonly time: string },
  refreshTime: string,
): string {
  if (!HH_MM.test(refreshTime)) throw new RangeError(`Not an HH:mm time: ${refreshTime}`);
  return local.time >= refreshTime ? local.date : shiftLocalDate(local.date, -1);
}

/** One recommendation. */
export const DatingDiscoverItemSchema = z
  .object({
    userId: IdSchema,
    distanceKm: z.number().nonnegative().nullable(),
    /** Still actionable: nothing sent to them since the set was drawn. */
    open: z.boolean(),
  })
  .strict();
export type DatingDiscoverItem = z.infer<typeof DatingDiscoverItemSchema>;

/** `GET /me/dating/discover`. */
export const DatingDiscoverPageSchema = z
  .object({
    /** The Discover day, `YYYY-MM-DD` in the refresh zone. */
    day: z.iso.date(),
    refreshesAt: IsoDateTimeSchema,
    items: z.array(DatingDiscoverItemSchema),
    reason: z.enum(['no_location']).nullable(),
  })
  .strict();
export type DatingDiscoverPage = z.infer<typeof DatingDiscoverPageSchema>;

/**
 * `GET /admin/dating/consumable-rules` — feature map §15's admin column for
 * rows 4 and 6–9, explained: the keys, the flags, the grants and where each
 * is edited. Nothing is edited here (the P66 view's shape).
 */
export const AdminDatingConsumableRulesSchema = z
  .object({
    notes: z
      .object({
        maxLength: z.int().positive(),
        grant: z.literal('dating.note'),
        editor: z.literal('/admin/config'),
      })
      .strict(),
    superswipe: z.object({ grant: z.literal('dating.superswipe') }).strict(),
    spotlight: z
      .object({
        grant: z.literal('dating.spotlight'),
        minutes: z.int().positive().nullable(),
        multiplier: z.number().positive().nullable(),
        configured: z.boolean(),
        editor: z.literal('/admin/config'),
      })
      .strict(),
    likedYou: z
      .object({ flag: z.literal('liked_you'), full: z.literal('dating.liked_you.full') })
      .strict(),
    discover: z
      .object({
        flag: z.literal('discover'),
        recommendedCount: z.int().positive(),
        refreshTime: z.string(),
        refreshCron: z.string(),
        weights: DatingWeightsSchema,
        editor: z.literal('/admin/config'),
      })
      .strict(),
    grantsEditor: z.literal('/admin/plans'),
    catalogueEditor: z.literal('/admin/consumables'),
    flagsEditor: z.literal('/admin/flags'),
  })
  .strict();
export type AdminDatingConsumableRules = z.infer<typeof AdminDatingConsumableRulesSchema>;

/** Where the SuperSwipe notice lands (P68): the Liked You grid, which decides what the recipient may see. */
export const LIKED_YOU_DEEP_LINK = '/dating/liked-you';
