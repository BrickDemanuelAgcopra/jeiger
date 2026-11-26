/**
 * The tournament engine (`TRN-2`, `TRN-3`, `TRN-7`, `TRN-8`; TASK-244a, ADR-182).
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  ADMISSION_TRANSITIONS,
  PICKLEBALL_USAP_2026_PRESET,
  PickleballRulesetSchema,
  TOURNAMENT_MATCH_TRANSITIONS,
  TOURNAMENT_PAYMENT_TRANSITIONS,
  TOURNAMENT_TRANSITIONS,
  TournamentRulesetSettingsSchema,
  bracketSize,
  canTransition,
  crossPoolSeeds,
  pickleballGameProblem,
  poolsToKnockout,
  rankPool,
  roundRobinMatchCount,
  roundRobinRounds,
  seedLines,
  singleEliminationBracket,
  snakePools,
  validateMatchReport,
  validatePickleballMatch,
  workloadEstimate,
  type DrawMatch,
  type PickleballRuleset,
  type PoolResult,
} from '../src/index.js';

const USAP = PICKLEBALL_USAP_2026_PRESET;

describe('pickleball rulesets', () => {
  it('the USA Pickleball 2026 preset parses and is a fixed point', () => {
    expect(PickleballRulesetSchema.parse(USAP)).toEqual(USAP);
    expect(TournamentRulesetSettingsSchema.parse(USAP)).toEqual(USAP);
  });

  it('refuses an order that does not end with lot, a repeated criterion, a low cap and unknown keys', () => {
    const bad = [
      { ...USAP, tiebreakOrder: ['matches_won'] },
      { ...USAP, tiebreakOrder: ['matches_won', 'matches_won', 'lot'] },
      { ...USAP, pointCap: 11 },
      { ...USAP, extra: true },
      { ...USAP, gamesPerMatch: 2 },
    ];
    for (const value of bad) expect(PickleballRulesetSchema.safeParse(value).success).toBe(false);
  });
});

describe('pickleball game scores', () => {
  const rules = { pointsToWin: 11, winBy: 2 as const, pointCap: null };

  it('accepts 11–9, 12–10 and 15–13 and refuses what never ends a game', () => {
    expect(pickleballGameProblem(rules, { a: 11, b: 9 })).toBeNull();
    expect(pickleballGameProblem(rules, { a: 10, b: 12 })).toBeNull();
    expect(pickleballGameProblem(rules, { a: 15, b: 13 })).toBeNull();
    expect(pickleballGameProblem(rules, { a: 11, b: 10 })).toBe('game_margin');
    expect(pickleballGameProblem(rules, { a: 10, b: 8 })).toBe('game_not_finished');
    expect(pickleballGameProblem(rules, { a: 12, b: 5 })).toBe('game_over_target');
    expect(pickleballGameProblem(rules, { a: 7, b: 7 })).toBe('game_tied');
  });

  it('a cap ends a game by one point, but never one that had already ended', () => {
    const capped = { ...rules, pointCap: 15 };
    expect(pickleballGameProblem(capped, { a: 15, b: 14 })).toBeNull();
    expect(pickleballGameProblem(capped, { a: 15, b: 13 })).toBeNull();
    expect(pickleballGameProblem(capped, { a: 15, b: 10 })).toBe('game_over_target');
    expect(pickleballGameProblem(capped, { a: 16, b: 14 })).toBe('game_over_target');
  });

  it('every legal final score is reachable point by point and stops at its end', () => {
    // Property: play a random rally sequence; the first terminal score is legal, the ones before it are not.
    const capped: PickleballRuleset = { ...USAP, pointCap: 15 };
    for (const ruleset of [USAP, capped]) {
      fc.assert(
        fc.property(fc.array(fc.boolean(), { minLength: 1, maxLength: 60 }), (rallies) => {
          let a = 0;
          let b = 0;
          for (const toA of rallies) {
            if (toA) a += 1;
            else b += 1;
            const problem = pickleballGameProblem(ruleset, { a, b });
            if (problem === null) return true;
            expect(['game_not_finished', 'game_margin', 'game_tied']).toContain(problem);
          }
          return true;
        }),
      );
    }
  });
});

describe('pickleball matches', () => {
  it('best of three: decided at two games, with no game after', () => {
    const verdict = validatePickleballMatch(USAP, {
      outcome: 'played',
      games: [
        { a: 11, b: 7 },
        { a: 9, b: 11 },
        { a: 11, b: 4 },
      ],
      winner: null,
    });
    expect(verdict).toEqual({
      ok: true,
      winner: 'a',
      outcome: 'played',
      gamesWon: { a: 2, b: 1 },
      points: { a: 31, b: 22 },
    });
    expect(
      validatePickleballMatch(USAP, {
        outcome: 'played',
        games: [
          { a: 11, b: 7 },
          { a: 11, b: 3 },
          { a: 4, b: 11 },
        ],
        winner: null,
      }),
    ).toEqual({ ok: false, problem: 'games_after_decided', game: 2 });
    expect(
      validatePickleballMatch(USAP, { outcome: 'played', games: [{ a: 11, b: 7 }], winner: null }),
    ).toEqual({ ok: false, problem: 'too_few_games' });
  });

  it('a final may be played to a different length', () => {
    const rules = { ...USAP, gamesPerMatch: 1 as const, finalGamesPerMatch: 3 as const };
    const one = { outcome: 'played' as const, games: [{ a: 11, b: 2 }], winner: null };
    expect(validatePickleballMatch(rules, one).ok).toBe(true);
    expect(validatePickleballMatch(rules, one, { final: true })).toEqual({
      ok: false,
      problem: 'too_few_games',
    });
  });

  it('a forfeit names its winner; a played match refuses a winner that contradicts the games', () => {
    expect(validatePickleballMatch(USAP, { outcome: 'forfeit', games: [], winner: null })).toEqual({
      ok: false,
      problem: 'winner_required',
    });
    expect(
      validateMatchReport(USAP, { outcome: 'retired', games: [{ a: 11, b: 3 }], winner: 'b' }),
    ).toMatchObject({ ok: true, winner: 'b', outcome: 'retired' });
    expect(
      validatePickleballMatch(USAP, {
        outcome: 'played',
        games: [
          { a: 11, b: 0 },
          { a: 11, b: 0 },
        ],
        winner: 'b',
      }),
    ).toEqual({ ok: false, problem: 'winner_mismatch' });
  });
});

describe('round robins', () => {
  it('every pair meets exactly once, nobody plays twice in a round, odd counts sit out once each', () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 24 }), (n) => {
        const rounds = roundRobinRounds(n);
        const seen = new Set<string>();
        const byes: number[] = [];
        for (const round of rounds) {
          const inRound = new Set<number>();
          for (const [x, y] of round.pairs) {
            expect(x).toBeLessThan(y);
            expect(inRound.has(x) || inRound.has(y)).toBe(false);
            inRound.add(x);
            inRound.add(y);
            const key = `${x}-${y}`;
            expect(seen.has(key)).toBe(false);
            seen.add(key);
          }
          if (round.bye !== null) byes.push(round.bye);
        }
        expect(seen.size).toBe(roundRobinMatchCount(n));
        if (n % 2 === 1)
          expect(byes.toSorted((p, q) => p - q)).toEqual(
            Array.from({ length: n }, (_, i) => i + 1),
          );
        else expect(byes).toEqual([]);
      }),
    );
  });
});

function playersOf(match: DrawMatch): number[] {
  return [match.a, match.b].flatMap((source) => (source.kind === 'seed' ? [source.seed] : []));
}

describe('single elimination', () => {
  it('seed lines keep 1 and 2 apart until the final', () => {
    expect(seedLines(8)).toEqual([1, 8, 4, 5, 2, 7, 3, 6]);
    expect(seedLines(4)).toEqual([1, 4, 2, 3]);
    expect(bracketSize(5)).toBe(8);
  });

  it('n − 1 matches, byes to the top seeds and never a match, every seed appears once', () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 64 }), fc.boolean(), (n, thirdPlace) => {
        const matches = singleEliminationBracket(n, { thirdPlace });
        const third = matches.filter((match) => match.thirdPlace === true);
        expect(matches.length - third.length).toBe(n - 1);
        const seeds = matches.flatMap(playersOf);
        expect(seeds.toSorted((p, q) => p - q)).toEqual(Array.from({ length: n }, (_, i) => i + 1));
        const byes = bracketSize(n) - n;
        const roundOne = matches.filter((match) => match.round === 1).flatMap(playersOf);
        for (let seed = 1; seed <= byes; seed += 1) expect(roundOne).not.toContain(seed);
        // Every winner source points at an earlier, existing match.
        for (const match of matches) {
          for (const source of [match.a, match.b]) {
            if (source.kind === 'winner' || source.kind === 'loser') {
              expect(source.round).toBeLessThan(match.round);
              expect(
                matches.some(
                  (m) =>
                    m.round === source.round && m.slot === source.slot && m.thirdPlace !== true,
                ),
              ).toBe(true);
            }
          }
        }
      }),
    );
  });

  it('a third-place match only when both semifinals are played', () => {
    expect(
      singleEliminationBracket(3, { thirdPlace: true }).some((m) => m.thirdPlace === true),
    ).toBe(false);
    const four = singleEliminationBracket(4, { thirdPlace: true });
    expect(four.find((m) => m.thirdPlace === true)).toEqual({
      round: 2,
      slot: 1,
      a: { kind: 'loser', round: 1, slot: 0 },
      b: { kind: 'loser', round: 1, slot: 1 },
      thirdPlace: true,
    });
  });
});

describe('pools to knockout', () => {
  it('snake pools balance sizes and strength', () => {
    expect(snakePools(8, 4)).toEqual([
      [1, 8],
      [2, 7],
      [3, 6],
      [4, 5],
    ]);
    expect(snakePools(10, 3).map((pool) => pool.length)).toEqual([3, 3, 4]);
  });

  it('the draft example: 16 pairs in four pools of four, eight qualifiers, a bronze match = 32 matches', () => {
    const draw = poolsToKnockout(16, { pools: 4, qualifiersPerPool: 2, thirdPlace: true });
    const poolMatches = draw.poolRounds.flat().reduce((sum, round) => sum + round.pairs.length, 0);
    expect(poolMatches).toBe(24);
    expect(draw.knockout).toHaveLength(8);
    expect(workloadEstimate({ matches: 32, matchMinutes: 25, courts: 4 })).toEqual({
      courtMinutes: 800,
      lowerBoundMinutes: 200,
    });
  });

  it('two, four and eight pools: no first knockout match pairs one pool', () => {
    for (const pools of [2, 4, 8]) {
      const draw = poolsToKnockout(pools * 4, { pools, qualifiersPerPool: 2 });
      for (const match of draw.knockout.filter((m) => m.round === 1)) {
        if (match.a.kind === 'pool_place' && match.b.kind === 'pool_place') {
          expect(match.a.pool).not.toBe(match.b.pool);
        }
      }
    }
    expect(crossPoolSeeds(2, 2)).toHaveLength(4);
  });

  it('refuses more qualifiers than the smallest pool', () => {
    expect(() => poolsToKnockout(7, { pools: 2, qualifiersPerPool: 4 })).toThrow(RangeError);
  });
});

function played(a: string, b: string, games: [number, number][]): PoolResult {
  const won = games.filter(([x, y]) => x > y).length;
  return {
    a,
    b,
    outcome: 'played',
    winner: won * 2 > games.length ? 'a' : 'b',
    games: games.map(([x, y]) => ({ a: x, b: y })),
  };
}

describe('pool standings', () => {
  const order = USAP.tiebreakOrder;

  it('a three-way tie restarts head-to-head on the subgroup', () => {
    // A, B, C each win two; D wins none. Head-to-head among A, B, C is a cycle, so
    // game ratio decides: A lost no game to D or in its win, C dropped a game.
    const results = [
      played('A', 'B', [
        [11, 5],
        [11, 6],
      ]),
      played('B', 'C', [
        [11, 9],
        [11, 9],
      ]),
      played('C', 'A', [
        [11, 9],
        [9, 11],
        [11, 9],
      ]),
      played('A', 'D', [
        [11, 0],
        [11, 0],
      ]),
      played('B', 'D', [
        [11, 0],
        [11, 0],
      ]),
      played('C', 'D', [
        [11, 0],
        [8, 11],
        [11, 0],
      ]),
    ];
    const table = rankPool({ entries: ['A', 'B', 'C', 'D'], results, order, lotSeed: 't1' });
    expect(table.map((s) => s.entryId)).toEqual(['A', 'B', 'C', 'D']);
    expect(table[0]?.decidedBy).toBe('game_ratio');
    expect(table[3]?.decidedBy).toBe('matches_won');
  });

  it('when a subgroup shrinks, head-to-head is asked again among the two left', () => {
    // A, B, C win two each in a cycle. Point differential: B 15, C 15, A 2, so A
    // drops out; restarting on {B, C}, B beat C. Without the restart point ratio
    // would come next and put C (27/39) above B (31/47).
    const results = [
      played('A', 'B', [[11, 9]]),
      played('B', 'C', [[11, 5]]),
      played('C', 'A', [[11, 0]]),
      played('A', 'D', [[11, 0]]),
      played('B', 'D', [[11, 0]]),
      played('C', 'D', [[11, 1]]),
    ];
    const custom = [
      'matches_won',
      'head_to_head',
      'point_differential',
      'point_ratio',
      'lot',
    ] as const;
    const table = rankPool({
      entries: ['A', 'B', 'C', 'D'],
      results,
      order: custom,
      lotSeed: 't2',
    });
    expect(table.map((s) => s.entryId)).toEqual(['B', 'C', 'A', 'D']);
    expect(table[0]?.decidedBy).toBe('head_to_head');
    expect(table[2]?.decidedBy).toBe('point_differential');
  });

  it('a withdrawn entry leaves the table with its results', () => {
    const results = [
      played('A', 'B', [
        [11, 0],
        [11, 0],
      ]),
      played('B', 'W', [
        [11, 0],
        [11, 0],
      ]),
    ];
    const table = rankPool({
      entries: ['A', 'B', 'W'],
      results,
      withdrawn: new Set(['W']),
      order,
      lotSeed: 's',
    });
    expect(table.map((s) => s.entryId)).toEqual(['A', 'B']);
    expect(table[1]?.stats.played).toBe(1);
  });

  it('is a permutation, deterministic, and independent of input order', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 8 }),
        fc.array(fc.tuple(fc.boolean(), fc.integer({ min: 0, max: 9 })), {
          minLength: 28,
          maxLength: 28,
        }),
        fc.string(),
        (n, coins, seed) => {
          const ids = Array.from({ length: n }, (_, i) => `e${i}`);
          const results: PoolResult[] = [];
          let k = 0;
          for (const round of roundRobinRounds(n)) {
            for (const [x, y] of round.pairs) {
              const [toA, loser] = coins[k % coins.length] ?? [true, 0];
              k += 1;
              results.push({
                a: ids[x - 1] ?? '',
                b: ids[y - 1] ?? '',
                outcome: 'played',
                winner: toA ? 'a' : 'b',
                games: [toA ? { a: 11, b: loser } : { a: loser, b: 11 }],
              });
            }
          }
          const first = rankPool({ entries: ids, results, order, lotSeed: seed });
          const again = rankPool({
            entries: ids.toReversed(),
            results: results.toReversed(),
            order,
            lotSeed: seed,
          });
          expect(first.map((s) => s.entryId).toSorted()).toEqual(ids.toSorted());
          expect(again.map((s) => s.entryId)).toEqual(first.map((s) => s.entryId));
          for (let i = 1; i < first.length; i += 1) {
            expect(first[i - 1]?.stats.won ?? 0).toBeGreaterThanOrEqual(first[i]?.stats.won ?? 0);
          }
        },
      ),
    );
  });
});

describe('state machines', () => {
  it('terminal states lead nowhere and every target is a known state', () => {
    const tables = [
      TOURNAMENT_TRANSITIONS,
      ADMISSION_TRANSITIONS,
      TOURNAMENT_PAYMENT_TRANSITIONS,
      TOURNAMENT_MATCH_TRANSITIONS,
    ] as const;
    for (const table of tables) {
      const states = new Set(Object.keys(table));
      for (const targets of Object.values(table) as string[][]) {
        for (const target of targets) expect(states.has(target)).toBe(true);
      }
    }
    expect(TOURNAMENT_TRANSITIONS.archived).toEqual([]);
    expect(canTransition(TOURNAMENT_MATCH_TRANSITIONS, 'final', 'disputed')).toBe(false);
    expect(canTransition(TOURNAMENT_MATCH_TRANSITIONS, 'awaiting_confirmation', 'disputed')).toBe(
      true,
    );
    expect(canTransition(ADMISSION_TRANSITIONS, 'withdrawn', 'confirmed')).toBe(false);
    expect(canTransition(TOURNAMENT_TRANSITIONS, 'draw_locked', 'registration_open')).toBe(false);
  });
});
