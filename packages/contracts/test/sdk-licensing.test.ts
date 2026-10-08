/**
 * SDK licensing (TASK-107c · `MON-4`; ADR-172). Property-tested:
 *
 * - a licence is in force exactly on the days of its term while `active`,
 *   both ends included, and `ended` is final;
 * - the RPS judge is JEIGER's game: a forged reveal counts exactly as no pick,
 *   the score is the cycles won (never a match forfeit), a decided match has a
 *   winner with a majority of `bestOf` or a forfeit, a running one has neither,
 *   and a cycle after the end is refused at that cycle;
 * - the matching engine is a permutation of the caller's pool that does not
 *   depend on the order it was sent in, and is `rankCandidates`;
 * - a rating aggregate's histogram counts every rating, and the average shows
 *   exactly when the threshold is met;
 * - the monthly rollup per engine is the sum of the days, whatever their order.
 */

import { randomBytes } from 'node:crypto';

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  API_KEY_PREFIX,
  CONFIG_KEYS,
  DEFAULT_DATING_WEIGHTS,
  RPS_DOUBLE_NO_PICK_POLICIES,
  RPS_HANDS,
  SDK_ENGINES,
  SDK_KEY_PREFIX,
  SDK_LICENCE_ACTIONS,
  SDK_LICENCE_STATES,
  SdkLicenceInputSchema,
  SdkLicenceUpdateSchema,
  SdkMatchingRankInputSchema,
  SdkReviewAggregateInputSchema,
  SdkRpsMatchInputSchema,
  aggregateRatings,
  flagKeyDefinition,
  judgeRpsMatch,
  looksLikeApiSecret,
  rankCandidates,
  rankForLicensee,
  sdkLicenceActionNeedsReason,
  sdkLicenceInForce,
  sdkLicenceTransition,
  sdkUsageRollup,
  winsNeeded,
  type RpsHandKind,
  type SdkEngine,
  type SdkLicenceState,
  type SdkMatchingCandidate,
  type SdkRpsCycleResult,
  type SdkRpsMatchInput,
  type SdkRpsReveal,
} from '../src/index.js';
import { rpsCommitHash, verifyRpsReveal } from '../src/rps-crypto.js';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 1);
const dayOf = (offset: number): string => new Date(T0 + offset * DAY).toISOString().slice(0, 10);

describe('the licence machine', () => {
  it('moves draft → active ⇄ suspended, ends from anywhere, and never leaves ended', () => {
    const table = Object.fromEntries(
      SDK_LICENCE_STATES.map((state) => [
        state,
        Object.fromEntries(
          SDK_LICENCE_ACTIONS.map((action) => [action, sdkLicenceTransition(state, action)]),
        ),
      ]),
    );
    expect(table).toEqual({
      draft: { activate: 'active', suspend: null, reinstate: null, end: 'ended' },
      active: { activate: null, suspend: 'suspended', reinstate: null, end: 'ended' },
      suspended: { activate: null, suspend: null, reinstate: 'active', end: 'ended' },
      ended: { activate: null, suspend: null, reinstate: null, end: null },
    });
    expect(SDK_LICENCE_ACTIONS.filter(sdkLicenceActionNeedsReason)).toEqual(['suspend', 'end']);
  });

  it('is in force exactly on the days of its term while active', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<SdkLicenceState>(...SDK_LICENCE_STATES),
        fc.integer({ min: 0, max: 400 }),
        fc.option(fc.integer({ min: 0, max: 400 }), { nil: null }),
        fc.integer({ min: -10, max: 900 }),
        fc.integer({ min: 0, max: DAY - 1 }),
        (state, start, length, at, withinDay) => {
          const startsOn = dayOf(start);
          const endsOn = length === null ? null : dayOf(start + length);
          const now = new Date(T0 + at * DAY + withinDay);
          const expected =
            state === 'active' && at >= start && (length === null || at <= start + length);
          expect(sdkLicenceInForce({ state, startsOn, endsOn }, now)).toBe(expected);
        },
      ),
      { numRuns: 2000 },
    );
  });

  it('refuses a term that ends before it starts, a repeated engine and no engine', () => {
    const base = {
      partnerId: '0d0d0d0d-0000-4000-8000-000000000001',
      name: 'Arcade',
      engines: ['rps'],
      rateLimitPerMinute: 60,
      startsOn: '2026-10-08',
      endsOn: '2026-10-08',
    };
    expect(SdkLicenceInputSchema.safeParse(base).success).toBe(true);
    expect(SdkLicenceInputSchema.safeParse({ ...base, endsOn: '2026-10-07' }).success).toBe(false);
    expect(SdkLicenceInputSchema.safeParse({ ...base, engines: ['rps', 'rps'] }).success).toBe(
      false,
    );
    expect(SdkLicenceInputSchema.safeParse({ ...base, engines: [] }).success).toBe(false);
    expect(SdkLicenceInputSchema.safeParse({ ...base, rateLimitPerMinute: 0 }).success).toBe(false);
    const { partnerId: _partner, ...update } = base;
    expect(SdkLicenceUpdateSchema.safeParse(update).success).toBe(true);
    expect(SdkLicenceUpdateSchema.safeParse(base).success).toBe(false);
  });
});

describe('licence keys', () => {
  it('can never pass for a public API key, nor one for it', () => {
    const sdkKey = `${SDK_KEY_PREFIX}${randomBytes(32).toString('base64url')}`;
    const apiKey = `${API_KEY_PREFIX}${randomBytes(32).toString('base64url')}`;
    expect(looksLikeApiSecret(sdkKey, SDK_KEY_PREFIX)).toBe(true);
    expect(looksLikeApiSecret(sdkKey, API_KEY_PREFIX)).toBe(false);
    expect(looksLikeApiSecret(apiKey, SDK_KEY_PREFIX)).toBe(false);
  });
});

/* ------------------------------------------------------------------ RPS */

function reveal(pick: RpsHandKind, nonce = randomBytes(16).toString('hex')): SdkRpsReveal {
  return { commit: rpsCommitHash(pick, nonce), pick, nonce };
}

/** A reveal of `shown` against a commitment to another hand — what a cheat sends. */
function forged(shown: RpsHandKind): SdkRpsReveal {
  const committed = RPS_HANDS.find((hand) => hand !== shown) ?? 'rock';
  const nonce = randomBytes(16).toString('hex');
  return { commit: rpsCommitHash(committed, nonce), pick: shown, nonce };
}

type Seat =
  { readonly kind: 'none' } | { readonly kind: 'honest' | 'forged'; readonly pick: RpsHandKind };

const seatArb: fc.Arbitrary<Seat> = fc.oneof(
  { weight: 1, arbitrary: fc.constant<Seat>({ kind: 'none' }) },
  {
    weight: 6,
    arbitrary: fc.constantFrom(...RPS_HANDS).map((pick): Seat => ({ kind: 'honest', pick })),
  },
  {
    weight: 1,
    arbitrary: fc.constantFrom(...RPS_HANDS).map((pick): Seat => ({ kind: 'forged', pick })),
  },
);

function wire(seat: Seat): SdkRpsReveal | null {
  if (seat.kind === 'none') return null;
  return seat.kind === 'honest' ? reveal(seat.pick) : forged(seat.pick);
}

const matchArb = fc.record({
  bestOf: fc.integer({ min: 0, max: 4 }).map((n) => 2 * n + 1),
  policy: fc.constantFrom(...RPS_DOUBLE_NO_PICK_POLICIES),
  seats: fc.array(fc.tuple(seatArb, seatArb), { minLength: 1, maxLength: 20 }),
});

type Match = typeof matchArb extends fc.Arbitrary<infer T> ? T : never;

function inputOf(
  match: Match,
  mapSeat: (seat: Seat) => SdkRpsReveal | null = wire,
): SdkRpsMatchInput {
  return {
    bestOf: match.bestOf,
    doubleNoPick: match.policy,
    cycles: match.seats.map(([challenger, challengee]) => ({
      challenger: mapSeat(challenger),
      challengee: mapSeat(challengee),
    })),
  };
}

/** A judgement's cycles without the two forged flags — what a forged reveal must not change. */
function strip(
  cycles: readonly SdkRpsCycleResult[],
): Omit<SdkRpsCycleResult, 'challengerForged' | 'challengeeForged'>[] {
  return cycles.map(({ challengerForged: _a, challengeeForged: _b, ...rest }) => rest);
}

describe('the RPS engine', () => {
  it('judges an honest best of three the way the game does', () => {
    const judged = judgeRpsMatch(
      {
        bestOf: 3,
        doubleNoPick: 'replay',
        cycles: [
          { challenger: reveal('rock'), challengee: reveal('scissors') },
          { challenger: reveal('paper'), challengee: reveal('paper') },
          { challenger: reveal('rock'), challengee: reveal('paper') },
          { challenger: reveal('scissors'), challengee: reveal('paper') },
        ],
      },
      verifyRpsReveal,
    );
    expect(judged.ok).toBe(true);
    if (!judged.ok) return;
    expect(judged.result.cycles.map((cycle) => [cycle.outcome, cycle.winner])).toEqual([
      ['played', 'challenger'],
      ['played', null],
      ['played', 'challengee'],
      ['played', 'challenger'],
    ]);
    expect(judged.result).toMatchObject({
      score: { challenger: 2, challengee: 1 },
      status: 'decided',
      winner: 'challenger',
    });
  });

  it('replays a double no-pick once, then cancels; match_forfeit ends it unscored', () => {
    const empty = { challenger: null, challengee: null };
    const replayed = judgeRpsMatch(
      { bestOf: 3, doubleNoPick: 'replay', cycles: [empty, empty] },
      verifyRpsReveal,
    );
    expect(replayed.ok && replayed.result.cycles.map((cycle) => cycle.outcome)).toEqual([
      'replay',
      'cancel',
    ]);
    expect(replayed.ok && replayed.result.status).toBe('cancelled');

    const forfeited = judgeRpsMatch(
      { bestOf: 5, doubleNoPick: 'challengee_wins', cycles: [empty] },
      verifyRpsReveal,
    );
    expect(forfeited.ok && forfeited.result).toMatchObject({
      score: { challenger: 0, challengee: 0 },
      status: 'decided',
      winner: 'challengee',
    });
  });

  it('refuses a cycle sent after the match was decided, naming it', () => {
    const judged = judgeRpsMatch(
      {
        bestOf: 1,
        doubleNoPick: 'replay',
        cycles: [
          { challenger: reveal('rock'), challengee: null },
          { challenger: reveal('rock'), challengee: reveal('paper') },
        ],
      },
      verifyRpsReveal,
    );
    expect(judged).toEqual({ ok: false, cycleNo: 2 });
  });

  it('counts a forged reveal exactly as no pick, and flags it', () => {
    fc.assert(
      fc.property(matchArb, (match) => {
        const asSent = judgeRpsMatch(inputOf(match), verifyRpsReveal);
        const asNone = judgeRpsMatch(
          inputOf(match, (seat) => (seat.kind === 'honest' ? reveal(seat.pick) : null)),
          verifyRpsReveal,
        );
        expect(asSent.ok).toBe(asNone.ok);
        if (!asSent.ok || !asNone.ok) {
          expect(asSent).toEqual(asNone);
          return;
        }
        expect(strip(asSent.result.cycles)).toEqual(strip(asNone.result.cycles));
        expect({ ...asSent.result, cycles: [] }).toEqual({ ...asNone.result, cycles: [] });
        for (const [index, cycle] of asSent.result.cycles.entries()) {
          const [challenger, challengee] = match.seats[index]!;
          expect(cycle.challengerForged).toBe(challenger.kind === 'forged');
          expect(cycle.challengeeForged).toBe(challengee.kind === 'forged');
        }
      }),
      { numRuns: 500 },
    );
  });

  it('scores the cycles won, decides at a majority or a forfeit, and stops there', () => {
    fc.assert(
      fc.property(matchArb, (match) => {
        const input = inputOf(match);
        expect(SdkRpsMatchInputSchema.safeParse(input).success).toBe(true);
        const judged = judgeRpsMatch(input, verifyRpsReveal);
        if (!judged.ok) {
          // Refused exactly one past the end: the prefix up to it is accepted and finished.
          const prefix = judgeRpsMatch(
            { ...input, cycles: input.cycles.slice(0, judged.cycleNo - 1) },
            verifyRpsReveal,
          );
          expect(prefix.ok && prefix.result.status).not.toBe('running');
          return;
        }
        const { cycles, score, status, winner } = judged.result;
        expect(cycles).toHaveLength(input.cycles.length);
        const won = (seat: 'challenger' | 'challengee') =>
          cycles.filter(
            (cycle) =>
              (cycle.outcome === 'played' || cycle.outcome === 'forfeit') && cycle.winner === seat,
          ).length;
        expect(score).toEqual({ challenger: won('challenger'), challengee: won('challengee') });
        const needed = winsNeeded(match.bestOf);
        const last = cycles.at(-1)!;
        if (status === 'running') {
          expect(winner).toBeNull();
          expect(Math.max(score.challenger, score.challengee)).toBeLessThan(needed);
        } else if (status === 'cancelled') {
          expect(winner).toBeNull();
          expect(last.outcome).toBe('cancel');
        } else {
          expect(winner).not.toBeNull();
          expect(last.outcome === 'match_forfeit' || score[winner!] === needed).toBe(true);
        }
        // Only the last cycle may have ended the match.
        expect(
          cycles
            .slice(0, -1)
            .some((cycle) => cycle.outcome === 'cancel' || cycle.outcome === 'match_forfeit'),
        ).toBe(false);
      }),
      { numRuns: 1000 },
    );
  });
});

/* -------------------------------------------------------------- matching */

const candidateArb: fc.Arbitrary<SdkMatchingCandidate> = fc.record({
  id: fc.string({ minLength: 1, maxLength: 8 }),
  distanceKm: fc.option(fc.double({ min: 0, max: 500, noNaN: true }), { nil: null }),
  updatedAt: fc.integer({ min: T0, max: T0 + 365 * DAY }).map((ms) => new Date(ms).toISOString()),
  interests: fc.uniqueArray(fc.constantFrom('a', 'b', 'c', 'd', 'e'), { maxLength: 5 }),
  verified: fc.boolean(),
  priority: fc.boolean(),
  likedYou: fc.boolean(),
  spotlight: fc.option(fc.boolean(), { nil: undefined }),
});

const poolArb = fc.uniqueArray(candidateArb, {
  maxLength: 30,
  selector: (candidate) => candidate.id,
});

describe('the matching engine', () => {
  it('is rankCandidates over the caller’s pool, a permutation that ignores the order it came in', () => {
    fc.assert(
      fc.property(
        poolArb,
        fc.string({ minLength: 1, maxLength: 20 }),
        fc.uniqueArray(fc.constantFrom('a', 'b', 'c', 'd', 'e'), { maxLength: 5 }),
        (pool, seed, interests) => {
          const input = {
            seed,
            viewer: { interests },
            weights: DEFAULT_DATING_WEIGHTS,
            candidates: pool.map((candidate) =>
              candidate.spotlight === undefined
                ? (({ spotlight: _s, ...rest }) => rest)(candidate)
                : candidate,
            ),
          };
          expect(SdkMatchingRankInputSchema.safeParse(input).success).toBe(true);
          const ranked = rankForLicensee(input).ranked;
          expect(ranked.map((entry) => entry.id).toSorted()).toEqual(
            pool.map((candidate) => candidate.id).toSorted(),
          );
          const reversed = rankForLicensee({ ...input, candidates: input.candidates.toReversed() });
          expect(reversed.ranked).toEqual(ranked);
          const direct = rankCandidates(
            pool.map((candidate) => ({
              userId: candidate.id,
              distanceKm: candidate.distanceKm,
              updatedAtMs: Date.parse(candidate.updatedAt),
              interests: candidate.interests,
              verified: candidate.verified,
              priority: candidate.priority,
              likedYou: candidate.likedYou,
              ...(candidate.spotlight === undefined ? {} : { spotlight: candidate.spotlight }),
            })),
            DEFAULT_DATING_WEIGHTS,
            seed,
            { interests },
          );
          expect(ranked.map((entry) => entry.id)).toEqual(direct.map((entry) => entry.userId));
        },
      ),
      { numRuns: 500 },
    );
  });

  it('refuses a repeated candidate id', () => {
    const candidate = {
      id: 'x',
      distanceKm: null,
      updatedAt: new Date(T0).toISOString(),
      interests: [],
      verified: false,
      priority: false,
      likedYou: false,
    };
    expect(
      SdkMatchingRankInputSchema.safeParse({
        seed: 's',
        viewer: { interests: [] },
        weights: DEFAULT_DATING_WEIGHTS,
        candidates: [candidate, candidate],
      }).success,
    ).toBe(false);
  });
});

/* --------------------------------------------------------------- reviews */

describe('the review engine', () => {
  it('counts every rating and shows the average exactly when the threshold is met', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 10 }).chain((scaleMax) =>
          fc.record({
            scaleMax: fc.constant(scaleMax),
            minReviewsForDisplay: fc.integer({ min: 0, max: 30 }),
            ratings: fc.array(fc.integer({ min: 1, max: scaleMax }), { maxLength: 60 }),
          }),
        ),
        (input) => {
          expect(SdkReviewAggregateInputSchema.safeParse(input).success).toBe(true);
          const result = aggregateRatings(input);
          expect(result.histogram).toHaveLength(input.scaleMax);
          expect(result.histogram.reduce((sum, count) => sum + count, 0)).toBe(
            input.ratings.length,
          );
          expect(result.reviewCount).toBe(input.ratings.length);
          const shows =
            input.ratings.length > 0 &&
            input.ratings.length >= Math.max(input.minReviewsForDisplay, 1);
          expect(result.displayed).toBe(shows);
          if (shows) {
            const mean =
              input.ratings.reduce((sum, rating) => sum + rating, 0) / input.ratings.length;
            expect(result.rating).toBe(Math.round(mean * 10) / 10);
          } else {
            expect(result.rating).toBeNull();
          }
        },
      ),
      { numRuns: 1000 },
    );
  });

  it('refuses a rating above the caller’s scale', () => {
    expect(
      SdkReviewAggregateInputSchema.safeParse({
        scaleMax: 5,
        minReviewsForDisplay: 1,
        ratings: [6],
      }).success,
    ).toBe(false);
  });
});

/* -------------------------------------------------------------- metering */

describe('the monthly rollup', () => {
  it('is the sum of the days per engine, in catalogue order, whatever order the days arrive in', () => {
    const dayArb = fc.record({
      engine: fc.constantFrom<SdkEngine>(...SDK_ENGINES),
      calls: fc.integer({ min: 0, max: 1_000_000 }),
    });
    fc.assert(
      fc.property(fc.array(dayArb, { maxLength: 40 }), (days) => {
        const rolled = sdkUsageRollup(days);
        expect(sdkUsageRollup(days.toReversed())).toEqual(rolled);
        expect(rolled.map((entry) => entry.engine)).toEqual(
          SDK_ENGINES.filter((engine) => days.some((day) => day.engine === engine)),
        );
        for (const entry of rolled) {
          expect(entry.calls).toBe(
            days
              .filter((day) => day.engine === entry.engine)
              .reduce((sum, day) => sum + day.calls, 0),
          );
        }
      }),
      { numRuns: 1000 },
    );
  });
});

describe('the catalogues', () => {
  it('ship the flag off-able and the keys with their defaults', () => {
    expect(flagKeyDefinition('sdk_licensing')?.gates).toEqual([]);
    const defaults = Object.fromEntries(
      CONFIG_KEYS.filter((definition) => definition.key.startsWith('sdk.')).map((definition) => [
        definition.key,
        'default' in definition ? definition.default : undefined,
      ]),
    );
    expect(defaults).toEqual({
      'sdk.keys_max_per_licence': 5,
      'sdk.flush_cron': '* * * * *',
      // TASK-107d.
      'sdk.billing_cron': '25 * * * *',
      'sdk.rollup_cron': '15 * * * *',
    });
  });
});
