/**
 * SDK licensing (TASK-107c · `MON-4` "SDK licensing"; feature map §39 "Third-party
 * technology / SDK licensing (RPS game engine, matching engine, review engine
 * embedded in partner apps)": "SDK license manager, keys, usage metering,
 * revenue-share"; ADR-172).
 *
 * A **licensee** is a business `integration` partner (PRD §12 q1187). JEIGER
 * issues it **licences**: which engines, a per-minute rate limit its keys share,
 * and a term of UTC days (q1188). Its **keys** are `jsk_` bearer secrets, shown
 * once (q1189). Each key calls the **engine routes**, which compute over the
 * request body and nothing else (q1190), and every served call is **metered**
 * per licence, engine and day, then per month (q1191). Pricing, the
 * rev-share statement and the billing standing are TASK-107d (`sdk-billing.ts`).
 *
 * What lives here because a property test can hold it still:
 *
 * - the licence's machine and {@link sdkLicenceInForce};
 * - the three engines as pure functions over the caller's input —
 *   {@link judgeRpsMatch}, {@link rankForLicensee}, {@link aggregateRatings} —
 *   built on the functions JEIGER itself runs (`resolveCycle`,
 *   `rankCandidates`, `visibleAggregate`), so a licensee gets the engine and
 *   never a copy that drifted from it;
 * - the monthly rollup, {@link sdkUsageRollup}, recomputed from the daily rows.
 *
 * The caller states every rule an engine needs. JEIGER's own `rps.best_of`,
 * `dating.weights` and `review.min_reviews_for_display` are its product's
 * settings, not the licensee's, and are never read. The bounds below protect
 * memory and the request size (`256kb`), not a product decision.
 */

import { z } from 'zod';

import { CalendarDateSchema } from './business-hours.js';
import { DatingWeightsSchema, rankCandidates } from './dating.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';
import { RATING_CEILING, visibleAggregate } from './reviews.js';
import { SdkBillingStatusSchema } from './sdk-billing.js';
import {
  EMPTY_RPS_SCORE,
  RpsDoubleNoPickPolicySchema,
  RpsScoreSchema,
  RpsSeatSchema,
  matchWinner,
  resolveCycle,
  scoreAfter,
  type RpsScore,
  type RpsSeat,
} from './rps.js';
import {
  RpsCommitHashSchema,
  RpsHandSchema,
  RpsNonceSchema,
  type RpsHandKind,
} from './rps-view-state.js';

/*
 * ---------------------------------------------------------------------------
 * Engines
 * ---------------------------------------------------------------------------
 */

/** The three engines §39 names. A licence covers one or more. */
export const SDK_ENGINES = ['rps', 'matching', 'reviews'] as const;
export const SdkEngineSchema = z.enum(SDK_ENGINES);
export type SdkEngine = z.infer<typeof SdkEngineSchema>;

/** A licence's engines: at least one, each once, in catalogue order on the wire. */
export const SdkEnginesSchema = z
  .array(SdkEngineSchema)
  .min(1)
  .max(SDK_ENGINES.length)
  .refine((engines) => new Set(engines).size === engines.length, 'An engine is listed twice.');

/** The engines in catalogue order — what a store writes and the wire shows. */
export function sdkEnginesInOrder(engines: readonly SdkEngine[]): SdkEngine[] {
  return SDK_ENGINES.filter((engine) => engines.includes(engine));
}

/*
 * ---------------------------------------------------------------------------
 * Licences
 * ---------------------------------------------------------------------------
 */

/**
 * `draft` → `active` ⇄ `suspended`, and `ended` from any of them, for good.
 * Only an administrator moves a licence (q1188).
 */
export const SDK_LICENCE_STATES = ['draft', 'active', 'suspended', 'ended'] as const;
export const SdkLicenceStateSchema = z.enum(SDK_LICENCE_STATES);
export type SdkLicenceState = z.infer<typeof SdkLicenceStateSchema>;

export const SDK_LICENCE_ACTIONS = ['activate', 'suspend', 'reinstate', 'end'] as const;
export const SdkLicenceActionSchema = z.enum(SDK_LICENCE_ACTIONS);
export type SdkLicenceAction = z.infer<typeof SdkLicenceActionSchema>;

const SDK_LICENCE_TRANSITIONS: Readonly<
  Record<SdkLicenceState, Partial<Record<SdkLicenceAction, SdkLicenceState>>>
> = {
  draft: { activate: 'active', end: 'ended' },
  active: { suspend: 'suspended', end: 'ended' },
  suspended: { reinstate: 'active', end: 'ended' },
  ended: {},
};

/** The state an action moves a licence to, or `null` when it is not allowed from there. */
export function sdkLicenceTransition(
  from: SdkLicenceState,
  action: SdkLicenceAction,
): SdkLicenceState | null {
  return SDK_LICENCE_TRANSITIONS[from][action] ?? null;
}

/** Suspending or ending stops a licensee's calls at once, and it is told why. */
export const SDK_LICENCE_ACTIONS_NEEDING_REASON: readonly SdkLicenceAction[] = ['suspend', 'end'];

export function sdkLicenceActionNeedsReason(action: SdkLicenceAction): boolean {
  return SDK_LICENCE_ACTIONS_NEEDING_REASON.includes(action);
}

/** The most a licence may be allowed a minute — a bound on a typo, not a price. */
export const SDK_RATE_LIMIT_CEILING = 100_000;

/** The term: `endsOn` is the **last** day the licence is in force, and not before `startsOn`. */
function termHolds(term: { readonly startsOn: string; readonly endsOn: string | null }): boolean {
  return term.endsOn === null || term.endsOn >= term.startsOn;
}

const TERM_MESSAGE = { message: 'A licence cannot end before it starts.', path: ['endsOn'] };

/** What an administrator issues (q1188). Nothing here is a price — that is TASK-107d. */
export const SdkLicenceInputSchema = z
  .object({
    partnerId: IdSchema,
    name: z.string().trim().min(1).max(120),
    engines: SdkEnginesSchema,
    rateLimitPerMinute: z.int().min(1).max(SDK_RATE_LIMIT_CEILING),
    startsOn: CalendarDateSchema,
    endsOn: CalendarDateSchema.nullable(),
  })
  .strict()
  .refine(termHolds, TERM_MESSAGE);
export type SdkLicenceInput = z.infer<typeof SdkLicenceInputSchema>;

/** An update replaces the terms; the licensee never changes. An ended licence never changes. */
export const SdkLicenceUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    engines: SdkEnginesSchema,
    rateLimitPerMinute: z.int().min(1).max(SDK_RATE_LIMIT_CEILING),
    startsOn: CalendarDateSchema,
    endsOn: CalendarDateSchema.nullable(),
  })
  .strict()
  .refine(termHolds, TERM_MESSAGE);
export type SdkLicenceUpdate = z.infer<typeof SdkLicenceUpdateSchema>;

export const SdkLicenceTransitionSchema = z
  .object({ action: SdkLicenceActionSchema, reason: z.string().trim().min(1).max(1000).nullable() })
  .strict();
export type SdkLicenceTransition = z.infer<typeof SdkLicenceTransitionSchema>;

export const SdkLicenceSchema = z
  .object({
    id: IdSchema,
    partnerId: IdSchema,
    name: z.string(),
    engines: z.array(SdkEngineSchema),
    rateLimitPerMinute: z.int().min(1),
    startsOn: CalendarDateSchema,
    endsOn: CalendarDateSchema.nullable(),
    state: SdkLicenceStateSchema,
    stateReason: z.string().nullable(),
    /** {@link sdkLicenceInForce} at the moment of the read. */
    inForce: z.boolean(),
    /** TASK-107d: `past_due` while a bill has failed — its keys are refused until it is paid. */
    billingStatus: SdkBillingStatusSchema,
    /** TASK-107d: the member whose saved card the next bill is charged to. */
    payerUserId: IdSchema.nullable(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type SdkLicence = z.infer<typeof SdkLicenceSchema>;

export const SdkLicenceListSchema = z
  .object({ items: z.array(SdkLicenceSchema), nextAfter: IdSchema.nullable() })
  .strict();
export type SdkLicenceList = z.infer<typeof SdkLicenceListSchema>;

/** `YYYY-MM-DD` of an instant, in UTC — the day a term and a meter are counted in. */
export function sdkDayOf(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/**
 * Whether a licence's keys may be used at `now`: it is `active` and today (UTC)
 * lies inside its term, both ends included. A licence that is active but not
 * yet started, or past its last day, is not in force — nothing ends it, so
 * extending the term brings it back.
 */
export function sdkLicenceInForce(
  licence: {
    readonly state: SdkLicenceState;
    readonly startsOn: string;
    readonly endsOn: string | null;
  },
  now: Date,
): boolean {
  if (licence.state !== 'active') return false;
  const today = sdkDayOf(now);
  return licence.startsOn <= today && (licence.endsOn === null || today <= licence.endsOn);
}

/*
 * ---------------------------------------------------------------------------
 * Keys
 * ---------------------------------------------------------------------------
 */

/**
 * A licence key: `jsk_` + 43 base64url characters (ADR-054). Not `jk_`, so the
 * public API's gateway refuses it before any lookup and this one refuses an
 * API key the same way — the two doors are not interchangeable (ADR-172 §3).
 */
export const SDK_KEY_PREFIX = 'jsk_';

export const SDK_KEY_STATUSES = ['active', 'revoked'] as const;
export const SdkKeyStatusSchema = z.enum(SDK_KEY_STATUSES);
export type SdkKeyStatus = z.infer<typeof SdkKeyStatusSchema>;

const CidrSchema = z.union([z.cidrv4(), z.cidrv6()]);

export const SdkKeyInputSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    /** Empty admits every address; otherwise only these ranges. */
    allowedCidrs: z.array(CidrSchema).max(20),
  })
  .strict();
export type SdkKeyInput = z.infer<typeof SdkKeyInputSchema>;

export const SdkKeySchema = z
  .object({
    id: IdSchema,
    licenceId: IdSchema,
    name: z.string(),
    /** The first characters of the secret, for telling two apart on a screen. */
    prefix: z.string(),
    allowedCidrs: z.array(CidrSchema),
    status: SdkKeyStatusSchema,
    lastUsedAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
    revokedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type SdkKey = z.infer<typeof SdkKeySchema>;

/** The answer to minting: the only time the secret exists outside the licensee's hands. */
export const SdkKeyCreatedSchema = z.object({ key: SdkKeySchema, secret: z.string() }).strict();
export type SdkKeyCreated = z.infer<typeof SdkKeyCreatedSchema>;

export const SdkKeyListSchema = z.object({ items: z.array(SdkKeySchema) }).strict();
export type SdkKeyList = z.infer<typeof SdkKeyListSchema>;

/*
 * ---------------------------------------------------------------------------
 * Refusals
 * ---------------------------------------------------------------------------
 */

/**
 * The licence manager's refusals. `not_found` reaches the wire as 404,
 * `invalid` and `reason_required` as 400, `switched_off` as `can()`'s `flag`
 * (403), and every other reason as a 409 carrying it.
 */
export const SDK_REJECTIONS = [
  'not_found',
  'invalid',
  'invalid_transition',
  'reason_required',
  'switched_off',
  /** Not a live business `integration` partner (q1187). */
  'not_licensee',
  /** Activating or reinstating needs the licensee partner `active`. */
  'licensee_not_active',
  /** An ended licence never changes and mints no key. */
  'licence_ended',
  /** `sdk.keys_max_per_licence` live keys already. */
  'too_many_keys',
  'already_revoked',
  /* TASK-107d — billing (ADR-173). */
  /** Becoming the payer needs a saved card. */
  'no_payment_method',
  /** Only a member who manages billing at the business pays its licences. */
  'not_billing_member',
  /** Only a failed bill is paid by hand. */
  'not_payable',
  /** A month's statement is declared once. */
  'already_declared',
  /** The month has not ended, or the licence owes nothing for it. */
  'month_not_billable',
  'payments_frozen',
  'unknown_method',
  /** Payments are not configured here (503). */
  'payments_unavailable',
] as const;
export type SdkRejection = (typeof SDK_REJECTIONS)[number];

/**
 * Why the engine gateway refused a call (ADR-172 §6), in the order it asks.
 * `invalid_credential` is 401, `past_due` 402, `rate_limited` 429,
 * `unmetered` 503, every other one 403 (`switched_off` as `reason: flag`).
 * None of them is metered.
 */
export const SDK_GATEWAY_REFUSALS = [
  'switched_off',
  'invalid_credential',
  'licence_not_in_force',
  /** TASK-107d: a bill of the licence failed and is unpaid (ADR-173 §4). */
  'past_due',
  'licensee_not_active',
  'engine_not_licensed',
  'address_not_allowed',
  'rate_limited',
  'unmetered',
] as const;
export type SdkGatewayRefusal = (typeof SDK_GATEWAY_REFUSALS)[number];

/*
 * ---------------------------------------------------------------------------
 * The RPS engine — judging a match from commit-reveal cycles (PDD §9.1, §9.2)
 * ---------------------------------------------------------------------------
 */

/** The largest `bestOf` a call may name, and the most cycles one may send. */
export const SDK_RPS_MAX_BEST_OF = 99;
export const SDK_RPS_MAX_CYCLES = 300;

/** One seat's reveal: the commitment it made, and the pick and nonce it now shows. */
export const SdkRpsRevealSchema = z
  .object({ commit: RpsCommitHashSchema, pick: RpsHandSchema, nonce: RpsNonceSchema })
  .strict();
export type SdkRpsReveal = z.infer<typeof SdkRpsRevealSchema>;

/** A cycle as the licensee's app saw it close: each seat's reveal, or `null` for none. */
export const SdkRpsCycleInputSchema = z
  .object({ challenger: SdkRpsRevealSchema.nullable(), challengee: SdkRpsRevealSchema.nullable() })
  .strict();

export const SdkRpsMatchInputSchema = z
  .object({
    bestOf: z
      .int()
      .min(1)
      .max(SDK_RPS_MAX_BEST_OF)
      .refine((n) => n % 2 === 1, 'bestOf must be odd so a match cannot draw'),
    doubleNoPick: RpsDoubleNoPickPolicySchema,
    cycles: z.array(SdkRpsCycleInputSchema).min(1).max(SDK_RPS_MAX_CYCLES),
  })
  .strict();
export type SdkRpsMatchInput = z.infer<typeof SdkRpsMatchInputSchema>;

export const SDK_RPS_OUTCOMES = ['played', 'forfeit', 'replay', 'cancel', 'match_forfeit'] as const;
export const SDK_RPS_MATCH_STATUSES = ['running', 'decided', 'cancelled'] as const;

export const SdkRpsCycleResultSchema = z
  .object({
    cycleNo: z.int().min(1),
    /** The pick that counted: `null` for no reveal, or one that did not match its commit. */
    challengerPick: RpsHandSchema.nullable(),
    challengeePick: RpsHandSchema.nullable(),
    /** A reveal was sent and did not match its commitment, so it counted as no pick. */
    challengerForged: z.boolean(),
    challengeeForged: z.boolean(),
    outcome: z.enum(SDK_RPS_OUTCOMES),
    /** `null` on a draw, a replay or a cancel. */
    winner: RpsSeatSchema.nullable(),
  })
  .strict();
export type SdkRpsCycleResult = z.infer<typeof SdkRpsCycleResultSchema>;

export const SdkRpsMatchResultSchema = z
  .object({
    cycles: z.array(SdkRpsCycleResultSchema),
    score: RpsScoreSchema,
    status: z.enum(SDK_RPS_MATCH_STATUSES),
    winner: RpsSeatSchema.nullable(),
  })
  .strict();
export type SdkRpsMatchResult = z.infer<typeof SdkRpsMatchResultSchema>;

export type SdkRpsJudgement =
  | { readonly ok: true; readonly result: SdkRpsMatchResult }
  /** A cycle was sent after the match was already decided or cancelled. */
  | { readonly ok: false; readonly cycleNo: number };

/**
 * Judge a match, cycle by cycle, exactly as JEIGER's own game does
 * (`GameService`): a reveal that does not match its commitment is no pick; a
 * double no-pick follows the policy, `replay` once and then `cancel`;
 * `match_forfeit` ends the match for the challengee without scoring; otherwise
 * the score moves and the match is decided at `⌈bestOf / 2⌉` wins.
 *
 * `verify` is `verifyRpsReveal` (`@jeiger/contracts/crypto`), passed in so this
 * file needs no `node:crypto` (the barrel is browser-safe, P62).
 *
 * Sending a cycle after the end is refused rather than ignored: a client that
 * kept playing after a decision has a bug the answer should show.
 */
export function judgeRpsMatch(
  input: SdkRpsMatchInput,
  verify: (reveal: SdkRpsReveal) => boolean,
): SdkRpsJudgement {
  let score: RpsScore = EMPTY_RPS_SCORE;
  let status: (typeof SDK_RPS_MATCH_STATUSES)[number] = 'running';
  let winner: RpsSeat | null = null;
  let doubleNoPicks = 0;
  const cycles: SdkRpsCycleResult[] = [];

  for (const [index, cycle] of input.cycles.entries()) {
    const cycleNo = index + 1;
    if (status !== 'running') return { ok: false, cycleNo };

    const challengerPick = countedPick(cycle.challenger, verify);
    const challengeePick = countedPick(cycle.challengee, verify);

    const resolution = resolveCycle({
      challenger: challengerPick,
      challengee: challengeePick,
      policy: input.doubleNoPick,
      doubleNoPicksSoFar: doubleNoPicks,
    });
    if (resolution.reason === 'double_no_pick') doubleNoPicks += 1;

    if (resolution.kind === 'cancel') {
      status = 'cancelled';
    } else if (resolution.kind === 'match_forfeit') {
      status = 'decided';
      winner = resolution.winner;
    } else {
      score = scoreAfter(score, resolution);
      const taken = matchWinner(score, input.bestOf);
      if (taken !== null) {
        status = 'decided';
        winner = taken;
      }
    }

    cycles.push({
      cycleNo,
      challengerPick,
      challengeePick,
      challengerForged: cycle.challenger !== null && challengerPick === null,
      challengeeForged: cycle.challengee !== null && challengeePick === null,
      outcome: resolution.kind,
      winner: 'winner' in resolution ? resolution.winner : null,
    });
  }

  return { ok: true, result: { cycles, score, status, winner } };
}

/** The pick a seat's reveal counts as: its own when it matches its commitment, else none. */
function countedPick(
  reveal: SdkRpsReveal | null,
  verify: (reveal: SdkRpsReveal) => boolean,
): RpsHandKind | null {
  return reveal !== null && verify(reveal) ? reveal.pick : null;
}

/*
 * ---------------------------------------------------------------------------
 * The matching engine — ranking the caller's own pool (PDD §10)
 * ---------------------------------------------------------------------------
 */

export const SDK_MATCHING_MAX_CANDIDATES = 500;
export const SDK_MATCHING_MAX_INTERESTS = 50;

/** The licensee's own identifiers and catalogue keys — opaque strings to JEIGER. */
const OpaqueKeySchema = z.string().min(1).max(100);

export const SdkMatchingCandidateSchema = z
  .object({
    id: OpaqueKeySchema,
    /** Kilometres from the viewer, or `null` when the caller does not know. */
    distanceKm: z.number().min(0).max(40_100).nullable(),
    /** The candidate's last profile change: the recency term. */
    updatedAt: IsoDateTimeSchema,
    interests: z.array(OpaqueKeySchema).max(SDK_MATCHING_MAX_INTERESTS),
    verified: z.boolean(),
    priority: z.boolean(),
    likedYou: z.boolean(),
    spotlight: z.boolean().optional(),
  })
  .strict();
export type SdkMatchingCandidate = z.infer<typeof SdkMatchingCandidateSchema>;

export const SdkMatchingRankInputSchema = z
  .object({
    /** Any string; the same seed and pool always rank the same way. */
    seed: z.string().min(1).max(200),
    viewer: z
      .object({ interests: z.array(OpaqueKeySchema).max(SDK_MATCHING_MAX_INTERESTS * 2) })
      .strict(),
    weights: DatingWeightsSchema,
    spotlightMultiplier: z.number().min(1).max(100).optional(),
    candidates: z
      .array(SdkMatchingCandidateSchema)
      .max(SDK_MATCHING_MAX_CANDIDATES)
      .refine(
        (candidates) =>
          new Set(candidates.map((candidate) => candidate.id)).size === candidates.length,
        'A candidate id is listed twice.',
      ),
  })
  .strict();
export type SdkMatchingRankInput = z.infer<typeof SdkMatchingRankInputSchema>;

export const SdkMatchingRankResultSchema = z
  .object({
    ranked: z.array(
      z.object({ id: z.string(), score: z.number(), distanceKm: z.number().nullable() }).strict(),
    ),
  })
  .strict();
export type SdkMatchingRankResult = z.infer<typeof SdkMatchingRankResultSchema>;

/** `rankCandidates` over the caller's pool, under the caller's weights and seed. */
export function rankForLicensee(input: SdkMatchingRankInput): SdkMatchingRankResult {
  const ranked = rankCandidates(
    input.candidates.map((candidate) => ({
      userId: candidate.id,
      distanceKm: candidate.distanceKm,
      updatedAtMs: Date.parse(candidate.updatedAt),
      interests: candidate.interests,
      verified: candidate.verified,
      priority: candidate.priority,
      likedYou: candidate.likedYou,
      ...(candidate.spotlight === undefined ? {} : { spotlight: candidate.spotlight }),
    })),
    input.weights,
    input.seed,
    { interests: input.viewer.interests },
    input.spotlightMultiplier === undefined
      ? {}
      : { spotlightMultiplier: input.spotlightMultiplier },
  );
  return {
    ranked: ranked.map((entry) => ({
      id: entry.userId,
      score: entry.score,
      distanceKm: entry.distanceKm,
    })),
  };
}

/*
 * ---------------------------------------------------------------------------
 * The review engine — aggregating the caller's own ratings (`REV-1`, §16)
 * ---------------------------------------------------------------------------
 */

export const SDK_REVIEWS_MAX_RATINGS = 10_000;

export const SdkReviewAggregateInputSchema = z
  .object({
    /** The top of the caller's scale; ratings run from 1 to it. */
    scaleMax: z.int().min(2).max(RATING_CEILING),
    /** Below this many ratings the average is withheld (feature map §16). */
    minReviewsForDisplay: z.int().min(0).max(1_000),
    ratings: z.array(z.int().min(1).max(RATING_CEILING)).max(SDK_REVIEWS_MAX_RATINGS),
  })
  .strict()
  .refine((input) => input.ratings.every((rating) => rating <= input.scaleMax), {
    message: 'A rating is above the scale.',
    path: ['ratings'],
  });
export type SdkReviewAggregateInput = z.infer<typeof SdkReviewAggregateInputSchema>;

export const SdkReviewAggregateResultSchema = z
  .object({
    /** `null` below the display threshold; rounded to one decimal place. */
    rating: z.number().nullable(),
    reviewCount: z.int().min(0),
    displayed: z.boolean(),
    /** `histogram[i]` counts ratings of `i + 1`. */
    histogram: z.array(z.int().min(0)),
  })
  .strict();
export type SdkReviewAggregateResult = z.infer<typeof SdkReviewAggregateResultSchema>;

/** `visibleAggregate` over the caller's ratings, and the histogram a card draws. */
export function aggregateRatings(input: SdkReviewAggregateInput): SdkReviewAggregateResult {
  const histogram = Array.from({ length: input.scaleMax }, () => 0);
  let ratingSum = 0;
  for (const rating of input.ratings) {
    histogram[rating - 1] = (histogram[rating - 1] ?? 0) + 1;
    ratingSum += rating;
  }
  const visible = visibleAggregate(
    { reviewCount: input.ratings.length, ratingSum },
    input.minReviewsForDisplay,
  );
  return { ...visible, histogram };
}

/*
 * ---------------------------------------------------------------------------
 * Metering (q1191)
 * ---------------------------------------------------------------------------
 */

const MonthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/u);

export const SDK_USAGE_MONTH_STATUSES = ['open', 'closed'] as const;
export type SdkUsageMonthStatus = (typeof SDK_USAGE_MONTH_STATUSES)[number];

export const SdkUsageDaySchema = z
  .object({ day: CalendarDateSchema, engine: SdkEngineSchema, calls: z.int().min(0) })
  .strict();
export type SdkUsageDay = z.infer<typeof SdkUsageDaySchema>;

export const SdkUsageMonthSchema = z
  .object({
    engine: SdkEngineSchema,
    calls: z.int().min(0),
    status: z.enum(SDK_USAGE_MONTH_STATUSES),
    computedAt: IsoDateTimeSchema,
  })
  .strict();
export type SdkUsageMonth = z.infer<typeof SdkUsageMonthSchema>;

/** A month of one licence's usage: its days, and each engine's total once the rollup ran. */
export const SdkUsageReportSchema = z
  .object({
    licenceId: IdSchema,
    month: MonthSchema,
    days: z.array(SdkUsageDaySchema),
    /** Empty until the hourly rollup has computed this month. */
    months: z.array(SdkUsageMonthSchema),
  })
  .strict();
export type SdkUsageReport = z.infer<typeof SdkUsageReportSchema>;

export const SdkUsageQuerySchema = z.object({ month: MonthSchema }).strict();
export type SdkUsageQuery = z.infer<typeof SdkUsageQuerySchema>;

/**
 * A month's calls per engine, **recomputed** from every daily row — never added
 * to — so the hourly job, a re-run and a redelivered job write the same rows
 * (P64). Engines with no row are absent, not zero.
 */
export function sdkUsageRollup(
  days: readonly Pick<SdkUsageDay, 'engine' | 'calls'>[],
): { readonly engine: SdkEngine; readonly calls: number }[] {
  const totals = new Map<SdkEngine, number>();
  for (const day of days) totals.set(day.engine, (totals.get(day.engine) ?? 0) + day.calls);
  return SDK_ENGINES.filter((engine) => totals.has(engine)).map((engine) => ({
    engine,
    calls: totals.get(engine) ?? 0,
  }));
}
