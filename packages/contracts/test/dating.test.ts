/**
 * The dating candidate engine's rules (`DATE-2`; P65 · TASK-065; ADR-073).
 *
 * Three properties carry the task's "ranking determinism" acceptance:
 * `rankCandidates` is a permutation of its input, the same input under the
 * same seed and weights gives the same order, and a term's weight moves the
 * candidates that hold it in one direction only. The birth-day arithmetic is
 * swept against a reference `ageInYears` on every date in a leap cycle.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  ageFromBirthDays,
  backtrackDecision,
  birthDaysOf,
  birthDaysRangeForAges,
  candidateSeed,
  DATING_BACKTRACK_REFUSALS,
  DATING_RANKING_TERMS,
  DatingAdvancedFiltersSchema,
  DatingBasicFiltersSchema,
  DatingCandidateCursorSchema,
  DatingLikeQuotaSchema,
  DatingSwipeRequestSchema,
  DatingWeightsSchema,
  DEFAULT_DATING_WEIGHTS,
  isFeatureKey,
  LIKE_QUOTA_COUNTER_KEY,
  PEOPLE_FIELDS,
  PREMIUM_FILTER_FIELD_KEYS,
  PROFILE_FIELDS,
  rankCandidates,
  SWIPE_ACTIONS,
  SWIPE_LOG_KINDS,
  swipeDecision,
  tiebreakHash,
  type DatingWeights,
  type RankableCandidate,
} from '../src/index.js';

const uuid = fc.uuid();

const candidateArb: fc.Arbitrary<RankableCandidate> = fc.record({
  userId: uuid,
  distanceKm: fc.oneof(fc.constant(null), fc.double({ min: 0, max: 500, noNaN: true })),
  updatedAtMs: fc.integer({ min: 1_600_000_000_000, max: 1_800_000_000_000 }),
  interests: fc.array(fc.constantFrom('hiking', 'jazz', 'cooking', 'chess', 'film'), {
    maxLength: 4,
  }),
  verified: fc.boolean(),
  priority: fc.boolean(),
  likedYou: fc.boolean(),
});

const poolArb = fc.array(candidateArb, { maxLength: 40 }).map((pool) => {
  const byId = new Map<string, RankableCandidate>();
  for (const c of pool) byId.set(c.userId, c);
  return Array.from(byId.values());
});

const weightsArb: fc.Arbitrary<DatingWeights> = fc.record({
  priority: fc.double({ min: 0, max: 10, noNaN: true }),
  likedYou: fc.double({ min: 0, max: 10, noNaN: true }),
  proximity: fc.double({ min: 0, max: 10, noNaN: true }),
  recency: fc.double({ min: 0, max: 10, noNaN: true }),
  sharedInterests: fc.double({ min: 0, max: 10, noNaN: true }),
  verified: fc.double({ min: 0, max: 10, noNaN: true }),
});

const viewer = { interests: ['hiking', 'jazz'] };

function candidate(overrides: Partial<RankableCandidate> & { userId: string }): RankableCandidate {
  return {
    distanceKm: 1,
    updatedAtMs: 1_700_000_000_000,
    interests: [],
    verified: false,
    priority: false,
    likedYou: false,
    ...overrides,
  };
}

describe('DatingWeightsSchema', () => {
  it('names exactly the six ranking terms and refuses a seventh', () => {
    expect(Object.keys(DEFAULT_DATING_WEIGHTS).toSorted()).toEqual(
      [...DATING_RANKING_TERMS].toSorted(),
    );
    expect(DatingWeightsSchema.safeParse(DEFAULT_DATING_WEIGHTS).success).toBe(true);
    expect(DatingWeightsSchema.safeParse({ ...DEFAULT_DATING_WEIGHTS, ethnicity: 1 }).success).toBe(
      false,
    );
    expect(DatingWeightsSchema.safeParse({ ...DEFAULT_DATING_WEIGHTS, priority: -1 }).success).toBe(
      false,
    );
  });

  it('ships PDD §10’s two named terms at one and every lever at zero', () => {
    expect(DEFAULT_DATING_WEIGHTS).toEqual({
      priority: 1,
      likedYou: 1,
      proximity: 0,
      recency: 0,
      sharedInterests: 0,
      verified: 0,
    });
  });
});

describe('rankCandidates', () => {
  it('is a permutation of its input', () => {
    fc.assert(
      fc.property(poolArb, weightsArb, fc.string(), (pool, weights, seed) => {
        const ranked = rankCandidates(pool, weights, seed, viewer);
        expect(ranked.map((c) => c.userId).toSorted()).toEqual(
          pool.map((c) => c.userId).toSorted(),
        );
      }),
    );
  });

  it('is deterministic: the same pool, weights and seed give the same order whatever the input order', () => {
    fc.assert(
      fc.property(poolArb, weightsArb, fc.string(), fc.nat(), (pool, weights, seed, rotate) => {
        const shuffled = [
          ...pool.slice(rotate % (pool.length || 1)),
          ...pool.slice(0, rotate % (pool.length || 1)),
        ];
        expect(rankCandidates(shuffled, weights, seed, viewer)).toEqual(
          rankCandidates(pool, weights, seed, viewer),
        );
      }),
    );
  });

  it('changes only the tiebreak when the seed changes', () => {
    fc.assert(
      fc.property(poolArb, weightsArb, fc.string(), fc.string(), (pool, weights, a, b) => {
        const underA = rankCandidates(pool, weights, a, viewer);
        const underB = rankCandidates(pool, weights, b, viewer);
        const scoresA = new Map(underA.map((c) => [c.userId, c.score]));
        for (const c of underB) expect(scoresA.get(c.userId)).toBe(c.score);
        // Scores are non-increasing under both seeds.
        for (const order of [underA, underB]) {
          for (let i = 1; i < order.length; i += 1) {
            expect(order[i - 1]!.score).toBeGreaterThanOrEqual(order[i]!.score);
          }
        }
      }),
    );
  });

  it('with the shipped weights, priority and fast-track likes come first, then a seeded shuffle', () => {
    const pool = [
      candidate({ userId: '00000000-0000-4000-8000-000000000001' }),
      candidate({ userId: '00000000-0000-4000-8000-000000000002', priority: true }),
      candidate({ userId: '00000000-0000-4000-8000-000000000003', likedYou: true, priority: true }),
      candidate({ userId: '00000000-0000-4000-8000-000000000004', likedYou: true }),
      candidate({ userId: '00000000-0000-4000-8000-000000000005', verified: true, distanceKm: 0 }),
    ];
    const ranked = rankCandidates(pool, DEFAULT_DATING_WEIGHTS, 'seed', viewer);
    expect(ranked[0]?.userId).toBe('00000000-0000-4000-8000-000000000003');
    expect(ranked.slice(1, 3).map((c) => c.score)).toEqual([1, 1]);
    expect(ranked.slice(3).map((c) => c.score)).toEqual([0, 0]);
    // The two with score 0 are ordered by the seeded hash, not by verification or distance.
    const zeros = ranked.slice(3).map((c) => c.userId);
    const expected = [...zeros].toSorted(
      (a, b) => tiebreakHash('seed', a) - tiebreakHash('seed', b),
    );
    expect(zeros).toEqual(expected);
  });

  it('a term’s weight moves the candidates holding it up, never down', () => {
    fc.assert(
      fc.property(poolArb, weightsArb, fc.string(), (pool, weights, seed) => {
        fc.pre(pool.length > 1);
        const before = rankCandidates(pool, { ...weights, verified: 0 }, seed, viewer);
        const after = rankCandidates(pool, { ...weights, verified: 5 }, seed, viewer);
        const positionBefore = new Map(before.map((c, i) => [c.userId, i]));
        const verifiedIds = new Set(pool.filter((c) => c.verified).map((c) => c.userId));
        // Every unverified candidate is passed only by verified ones.
        for (const [i, c] of after.entries()) {
          if (verifiedIds.has(c.userId)) continue;
          const overtakers = after
            .slice(0, i)
            .filter(
              (o) => (positionBefore.get(o.userId) ?? 0) > (positionBefore.get(c.userId) ?? 0),
            );
          for (const o of overtakers) expect(verifiedIds.has(o.userId)).toBe(true);
        }
      }),
    );
  });

  it('normalises proximity and recency inside the pool, and shared interests against the viewer', () => {
    const pool = [
      candidate({
        userId: '00000000-0000-4000-8000-000000000001',
        distanceKm: 0,
        interests: ['hiking', 'jazz'],
      }),
      candidate({
        userId: '00000000-0000-4000-8000-000000000002',
        distanceKm: 10,
        interests: ['hiking'],
      }),
      candidate({
        userId: '00000000-0000-4000-8000-000000000003',
        distanceKm: 20,
        interests: ['chess'],
      }),
    ];
    const zero = { ...DEFAULT_DATING_WEIGHTS, priority: 0, likedYou: 0 };
    const byDistance = rankCandidates(pool, { ...zero, proximity: 1 }, 's', viewer);
    expect(byDistance.map((c) => c.score)).toEqual([1, 0.5, 0]);
    const byInterests = rankCandidates(pool, { ...zero, sharedInterests: 1 }, 's', viewer);
    expect(byInterests.map((c) => c.score)).toEqual([1, 0.5, 0]);
    // A flat pool scores 1 for everyone on the flat term.
    const flat = rankCandidates(
      pool.map((c) => ({ ...c, distanceKm: 3 })),
      { ...zero, proximity: 1 },
      's',
      viewer,
    );
    expect(flat.map((c) => c.score)).toEqual([1, 1, 1]);
    // A viewer with no interests gives the term to nobody.
    const noInterests = rankCandidates(pool, { ...zero, sharedInterests: 1 }, 's', {
      interests: [],
    });
    expect(noInterests.map((c) => c.score)).toEqual([0, 0, 0]);
  });

  it('empties an empty pool', () => {
    expect(rankCandidates([], DEFAULT_DATING_WEIGHTS, 's', viewer)).toEqual([]);
  });
});

describe('candidateSeed and tiebreakHash', () => {
  it('is a function of the viewer and the UTC day', () => {
    expect(candidateSeed('u1', '2026-09-17')).toBe(candidateSeed('u1', '2026-09-17'));
    expect(candidateSeed('u1', '2026-09-17')).not.toBe(candidateSeed('u1', '2026-09-18'));
    expect(candidateSeed('u1', '2026-09-17')).not.toBe(candidateSeed('u2', '2026-09-17'));
  });

  it('hashes to a 32-bit unsigned integer, stably', () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), (seed, id) => {
        const hash = tiebreakHash(seed, id);
        expect(Number.isInteger(hash)).toBe(true);
        expect(hash).toBeGreaterThanOrEqual(0);
        expect(hash).toBeLessThanOrEqual(0xffffffff);
        expect(tiebreakHash(seed, id)).toBe(hash);
      }),
    );
  });
});

const MS_PER_DAY = 86_400_000;

/** `modules/profile`'s `ageInYears`, restated as the reference. */
function referenceAge(birthdate: string, now: Date): number {
  const born = new Date(`${birthdate}T00:00:00.000Z`);
  let years = now.getUTCFullYear() - born.getUTCFullYear();
  const monthDelta = now.getUTCMonth() - born.getUTCMonth();
  if (monthDelta < 0 || (monthDelta === 0 && now.getUTCDate() < born.getUTCDate())) years -= 1;
  return years;
}

describe('birth days', () => {
  const isoDate = fc
    .integer({ min: birthDaysOf('1920-01-01')!, max: birthDaysOf('2024-12-31')! })
    .map((days) => new Date(days * MS_PER_DAY).toISOString().slice(0, 10));
  const nowArb = fc
    .integer({ min: birthDaysOf('2024-01-01')!, max: birthDaysOf('2032-12-31')! })
    .map((days) => new Date(days * MS_PER_DAY + 43_200_000));

  it('round-trips a date and refuses a bad one', () => {
    expect(birthDaysOf('1970-01-01')).toBe(0);
    expect(birthDaysOf('1970-01-02')).toBe(1);
    expect(birthDaysOf('1996-02-29')).toBe(Math.floor(Date.UTC(1996, 1, 29) / MS_PER_DAY));
    expect(birthDaysOf('1997-02-29')).toBeUndefined();
    expect(birthDaysOf('1990-13-01')).toBeUndefined();
    expect(birthDaysOf('not a date')).toBeUndefined();
  });

  it('agrees with ageInYears on every date, leap days included', () => {
    fc.assert(
      fc.property(isoDate, nowArb, (birthdate, now) => {
        const days = birthDaysOf(birthdate)!;
        expect(ageFromBirthDays(days, now)).toBe(referenceAge(birthdate, now));
      }),
      { numRuns: 2_000 },
    );
  });

  it('translates an age band into bounds that select exactly that band', () => {
    fc.assert(
      fc.property(
        isoDate,
        nowArb,
        fc.integer({ min: 18, max: 60 }),
        fc.integer({ min: 0, max: 30 }),
        (birthdate, now, min, span) => {
          const max = min + span;
          const range = birthDaysRangeForAges({ min, max }, now);
          const days = birthDaysOf(birthdate)!;
          const age = referenceAge(birthdate, now);
          const inRange = days <= range.lte! && days > range.gt!;
          expect(inRange).toBe(age >= min && age <= max);
        },
      ),
      { numRuns: 2_000 },
    );
  });

  it('leaves out a bound that was not asked for', () => {
    const now = new Date('2026-09-17T12:00:00.000Z');
    expect(birthDaysRangeForAges({ min: null, max: null }, now)).toEqual({});
    expect(birthDaysRangeForAges({ min: 30 }, now)).toEqual({ lte: birthDaysOf('1996-09-17') });
    expect(birthDaysRangeForAges({ max: 30 }, now)).toEqual({ gt: birthDaysOf('1995-09-17') });
  });

  it('clamps a leap-day anniversary to the 28th, as ageInYears does', () => {
    const now = new Date('2026-02-28T12:00:00.000Z');
    // Born 29 Feb 1996: ageInYears says 29 on 28 Feb 2026 and 30 on 1 Mar 2026.
    const days = birthDaysOf('1996-02-29')!;
    const range28 = birthDaysRangeForAges({ min: 30 }, now);
    expect(days <= range28.lte!).toBe(false);
    const range1 = birthDaysRangeForAges({ min: 30 }, new Date('2026-03-01T12:00:00.000Z'));
    expect(days <= range1.lte!).toBe(true);
  });
});

describe('people document leaves', () => {
  it('never collide with a seeded profile-field key', () => {
    const keys = new Set(PROFILE_FIELDS.map((field) => field.key));
    for (const leaf of Object.values(PEOPLE_FIELDS)) expect(keys.has(leaf)).toBe(false);
  });

  it('the nine premium filter fields are seeded premium and filterable, and ethnicity is not among them', () => {
    for (const key of PREMIUM_FILTER_FIELD_KEYS) {
      const field = PROFILE_FIELDS.find((entry) => entry.key === key);
      expect(field?.premium, key).toBe(true);
      expect(field?.filterable, key).toBe(true);
    }
    expect(PREMIUM_FILTER_FIELD_KEYS).not.toContain('ethnicity');
    expect(PROFILE_FIELDS.find((entry) => entry.key === 'ethnicity')?.premium).toBe(false);
    expect(PROFILE_FIELDS.filter((entry) => entry.premium)).toHaveLength(
      PREMIUM_FILTER_FIELD_KEYS.length,
    );
  });
});

describe('filter wire shapes', () => {
  it('refuses an inverted age band and an unknown key', () => {
    expect(
      DatingBasicFiltersSchema.safeParse({
        ageMin: 40,
        ageMax: 30,
        distanceKm: null,
        verifiedOnly: false,
        languages: [],
        similarInterests: false,
        showOthersWhenExhausted: false,
      }).success,
    ).toBe(false);
    expect(
      DatingBasicFiltersSchema.safeParse({
        ageMin: 25,
        ageMax: 35,
        distanceKm: 50,
        verifiedOnly: true,
        languages: ['en'],
        similarInterests: true,
        showOthersWhenExhausted: true,
        extra: 1,
      }).success,
    ).toBe(false);
  });

  it('takes option keys for a select and a bounded range for a number', () => {
    expect(
      DatingAdvancedFiltersSchema.safeParse({ drinking: ['never'], height: { min: 170 } }).success,
    ).toBe(true);
    expect(DatingAdvancedFiltersSchema.safeParse({ height: {} }).success).toBe(false);
    expect(DatingAdvancedFiltersSchema.safeParse({ height: { min: 190, max: 170 } }).success).toBe(
      false,
    );
    expect(DatingAdvancedFiltersSchema.safeParse({ drinking: [] }).success).toBe(false);
  });

  it('a cursor is a seed and an id, nothing else', () => {
    expect(
      DatingCandidateCursorSchema.safeParse({
        seed: 'x',
        after: '00000000-0000-4000-8000-000000000001',
      }).success,
    ).toBe(true);
    expect(DatingCandidateCursorSchema.safeParse({ seed: 'x', after: 'nope' }).success).toBe(false);
    expect(
      DatingCandidateCursorSchema.safeParse({
        seed: 'x',
        after: '00000000-0000-4000-8000-000000000001',
        position: 3,
      }).success,
    ).toBe(false);
  });
});

const live = (action: 'like' | 'pass') => ({ action, undoneAt: null });
const undone = { action: 'pass' as const, undoneAt: '2026-09-17T12:00:00.000Z' };

describe('swipeDecision (P66 · DATE-1)', () => {
  it('writes on an empty pair and on a pair a backtrack reopened', () => {
    expect(swipeDecision(null, 'like')).toBe('write');
    expect(swipeDecision(null, 'pass')).toBe('write');
    expect(swipeDecision(undone, 'like')).toBe('write');
    expect(swipeDecision(undone, 'pass')).toBe('write');
  });

  it('is idempotent for the same live action and refuses the other one', () => {
    expect(swipeDecision(live('like'), 'like')).toBe('idempotent');
    expect(swipeDecision(live('pass'), 'pass')).toBe('idempotent');
    expect(swipeDecision(live('like'), 'pass')).toBe('already_swiped');
    expect(swipeDecision(live('pass'), 'like')).toBe('already_swiped');
  });

  it('never writes over a live row', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...SWIPE_ACTIONS),
        fc.constantFrom(...SWIPE_ACTIONS),
        (current, requested) => {
          expect(swipeDecision({ action: current, undoneAt: null }, requested)).not.toBe('write');
        },
      ),
    );
  });
});

describe('backtrackDecision (P66 · DATE-1)', () => {
  it('undoes a live pass and nothing else', () => {
    expect(backtrackDecision({ action: 'pass', undoneAt: null })).toBe('undo');
    expect(backtrackDecision({ action: 'like', undoneAt: null })).toBe('last_swipe_was_like');
    expect(backtrackDecision({ action: 'pass', undoneAt: '2026-09-17T12:00:00.000Z' })).toBe(
      'nothing_to_undo',
    );
    expect(backtrackDecision(null)).toBe('nothing_to_undo');
  });

  it('only ever answers "undo" for a pass that is still live', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.constant(null),
          fc.record({
            action: fc.constantFrom(...SWIPE_ACTIONS),
            undoneAt: fc.oneof(fc.constant(null), fc.constant('2026-09-17T12:00:00.000Z')),
          }),
        ),
        (latest) => {
          const decision = backtrackDecision(latest);
          const livePass = latest !== null && latest.action === 'pass' && latest.undoneAt === null;
          expect(decision === 'undo').toBe(livePass);
          if (!livePass) expect(DATING_BACKTRACK_REFUSALS).toContain(decision);
        },
      ),
    );
  });
});

describe('swipe wire shapes', () => {
  it('takes only the two actions and a uuid', () => {
    expect(
      DatingSwipeRequestSchema.safeParse({
        targetId: '11111111-1111-4111-8111-111111111111',
        action: 'like',
      }).success,
    ).toBe(true);
    expect(
      DatingSwipeRequestSchema.safeParse({
        targetId: '11111111-1111-4111-8111-111111111111',
        action: 'superswipe',
      }).success,
    ).toBe(false);
    expect(DatingSwipeRequestSchema.safeParse({ targetId: 'me', action: 'like' }).success).toBe(
      false,
    );
  });

  it('names the counter PDD §5.1 calls like_quota, and is not a feature key', () => {
    expect(LIKE_QUOTA_COUNTER_KEY).toBe('dating.likes');
    expect(isFeatureKey(LIKE_QUOTA_COUNTER_KEY)).toBe(false);
  });

  it('describes an unlimited quota as three nulls', () => {
    expect(
      DatingLikeQuotaSchema.safeParse({
        unlimited: true,
        limit: null,
        remaining: null,
        resetsAt: null,
      }).success,
    ).toBe(true);
    expect(
      DatingLikeQuotaSchema.safeParse({
        unlimited: false,
        limit: 25,
        remaining: 3,
        resetsAt: '2026-09-18T00:00:00.000Z',
      }).success,
    ).toBe(true);
    expect(
      DatingLikeQuotaSchema.safeParse({ unlimited: false, limit: -1, remaining: 0, resetsAt: null })
        .success,
    ).toBe(false);
  });

  it('logs five kinds where the state holds two', () => {
    // P68 adds the two signals a like can carry.
    expect(SWIPE_LOG_KINDS).toEqual(['like', 'pass', 'backtrack', 'superswipe', 'note']);
    expect(SWIPE_ACTIONS).toEqual(['like', 'pass']);
  });
});
