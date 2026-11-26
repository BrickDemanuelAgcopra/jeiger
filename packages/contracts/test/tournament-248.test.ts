/**
 * R5 of the tournament engine (`TRN-3`, `TRN-6`; TASK-248, PRD §12
 * q1396–q1402): Swiss pairing and standings, rotating-partner rounds, circuit
 * points and the offline replay's verdicts.
 *
 * The acceptance — **Swiss never pairs a rematch while another pairing
 * exists** — is a fast-check property checked against brute force: for random
 * histories on up to nine entries, the pairing's rematches equal the fewest any
 * complete pairing (with any bye the rule allows) can have, so a pairing with a
 * rematch means no rematch-free one existed.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  SWISS_SETTINGS_DEFAULT,
  TOURNAMENT_CIRCUIT_POINTS_DEFAULT,
  TOURNAMENT_FORMATS,
  TOURNAMENT_MATCH_FORMATS,
  TOURNAMENT_STAGE_KINDS,
  TournamentFormatSettingsSchema,
  TournamentOfflineScoreBatchSchema,
  circuitPointsFor,
  circuitTable,
  eliminationPlaces,
  formatSettingsProblem,
  maximumMatchingSize,
  offlineScoreVerdict,
  pairFewestRepeats,
  pairKey,
  pairSwissRound,
  rotatingPartnerRound,
  rotatingPartnerSchedule,
  rotatingStandings,
  swissStandings,
  type OfflineMatchState,
  type SwissGame,
  type SwissPlayer,
} from '../src/index.js';

/* ------------------------------------------------------------ brute force */

/** Every perfect matching of `ids` (an even count). */
function perfectMatchings(ids: readonly string[]): (readonly [string, string])[][] {
  if (ids.length === 0) return [[]];
  const [first, ...rest] = ids;
  if (first === undefined) return [[]];
  return rest.flatMap((partner) =>
    perfectMatchings(rest.filter((id) => id !== partner)).map((tail) =>
      [[first, partner] as const].concat(tail),
    ),
  );
}

function fewestRepeats(ids: readonly string[], repeat: (a: string, b: string) => boolean): number {
  return Math.min(
    ...perfectMatchings(ids).map((pairs) => pairs.filter(([a, b]) => repeat(a, b)).length),
  );
}

/** The position of the pair `u < v` among the 28 pairs of eight vertices. */
function pairIndex(u: number, v: number): number {
  const [a, b] = u < v ? [u, v] : [v, u];
  return (a * (15 - a)) / 2 + (b - a - 1);
}

const ids = (n: number): string[] => Array.from({ length: n }, (_, i) => `p${String(i + 1)}`);
const players = (n: number): SwissPlayer[] => ids(n).map((id, i) => ({ id, seed: i + 1 }));

/** A random history on `n` players: games between random pairs, byes to random players. */
const historyArbitrary = fc.integer({ min: 2, max: 9 }).chain((n) =>
  fc.record({
    n: fc.constant(n),
    games: fc.array(
      fc
        .record({
          a: fc.integer({ min: 0, max: n - 1 }),
          b: fc.integer({ min: 0, max: n - 1 }),
          winner: fc.constantFrom<'a' | 'b'>('a', 'b'),
        })
        .filter((game) => game.a !== game.b),
      { maxLength: 24 },
    ),
    byes: fc.array(fc.integer({ min: 0, max: n - 1 }), { maxLength: 4 }),
    byeScore: fc.constantFrom(0, 1),
  }),
);

/* ---------------------------------------------------------------- matching */

describe('maximumMatchingSize and pairFewestRepeats', () => {
  it('finds a maximum matching through an odd cycle (a blossom)', () => {
    // A 5-cycle 0-1-2-3-4-0 with a pendant 5 on 0: a perfect matching exists only through the blossom.
    const edges = new Set(['0|1', '1|2', '2|3', '3|4', '0|4', '0|5']);
    const adjacent = (u: number, v: number): boolean =>
      edges.has(`${String(Math.min(u, v))}|${String(Math.max(u, v))}`);
    expect(maximumMatchingSize(6, adjacent)).toBe(3);
    expect(maximumMatchingSize(5, adjacent)).toBe(2);
  });

  it('agrees with brute force on random graphs', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 8 }).chain((n) =>
          fc.record({
            n: fc.constant(n),
            edges: fc.array(fc.boolean(), { minLength: 28, maxLength: 28 }),
          }),
        ),
        ({ n, edges }) => {
          const adjacent = (u: number, v: number): boolean => edges[pairIndex(u, v)] === true;
          const list = ids(n);
          const even = n % 2 === 0 ? list : list.slice(0, -1);
          const brute =
            even.length / 2 -
            fewestRepeats(even, (a, b) => !adjacent(list.indexOf(a), list.indexOf(b)));
          // A matching of the even prefix is a lower bound; the whole graph's may be larger.
          expect(maximumMatchingSize(n, adjacent)).toBeGreaterThanOrEqual(brute);
          if (n % 2 === 0) expect(maximumMatchingSize(n, adjacent)).toBe(brute);
        },
      ),
    );
  });

  it('pairs with exactly the fewest repeats brute force finds', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 4 }).chain((half) =>
          fc.record({
            n: fc.constant(half * 2),
            met: fc.array(fc.boolean(), { minLength: 64, maxLength: 64 }),
          }),
        ),
        ({ n, met }) => {
          const list = ids(n);
          const repeat = (a: string, b: string): boolean => {
            const [x, y] = [list.indexOf(a), list.indexOf(b)].toSorted((p, q) => p - q);
            return met[(x ?? 0) * 8 + (y ?? 0)] === true;
          };
          const result = pairFewestRepeats(list, repeat, (_first, rest) => rest);
          expect(result.pairs.flat().toSorted()).toEqual(list.toSorted());
          expect(result.pairs.filter(([a, b]) => repeat(a, b))).toHaveLength(result.repeats);
          expect(result.repeats).toBe(fewestRepeats(list, repeat));
        },
      ),
    );
  });
});

/* -------------------------------------------------------------------- Swiss */

describe('pairSwissRound', () => {
  it('pairs round 1 top half against bottom half by seed', () => {
    const pairing = pairSwissRound({
      players: players(8),
      history: { games: [], byes: [] },
      byeScore: 1,
    });
    expect(pairing.pairs).toEqual([
      ['p1', 'p5'],
      ['p2', 'p6'],
      ['p3', 'p7'],
      ['p4', 'p8'],
    ]);
    expect(pairing.bye).toBeNull();
    expect(pairing.rematches).toBe(0);
  });

  it('gives the bye to the lowest-ranked entry without one, and pairs by score group', () => {
    const games: SwissGame[] = [
      { a: 'p1', b: 'p4', winner: 'a' },
      { a: 'p2', b: 'p5', winner: 'a' },
    ];
    const pairing = pairSwissRound({
      players: players(5),
      history: { games, byes: ['p3'] },
      byeScore: 1,
    });
    // Scores: p1 1, p2 1, p3 1 (bye), p4 0, p5 0. p3 already had the bye; p5 ranks lowest.
    expect(pairing.bye).toBe('p5');
    expect(pairing.rematches).toBe(0);
    const winners = new Set(['p1', 'p2', 'p3']);
    const crossGroup = pairing.pairs.filter(([a, b]) => winners.has(a) !== winners.has(b));
    expect(crossGroup).toHaveLength(1);
  });

  it('avoids a rematch the greedy order would have made', () => {
    // After p1–p3, p2–p4, p1–p2 and p3–p4 the only fresh pairing left is p1–p4 and p2–p3;
    // p1's score-group partner (p3, both on 1 or more) is refused because it repeats.
    const games: SwissGame[] = [
      { a: 'p1', b: 'p3', winner: 'a' },
      { a: 'p2', b: 'p4', winner: 'a' },
      { a: 'p1', b: 'p2', winner: 'a' },
      { a: 'p3', b: 'p4', winner: 'a' },
    ];
    const pairing = pairSwissRound({
      players: players(4),
      history: { games, byes: [] },
      byeScore: 1,
    });
    expect(pairing.rematches).toBe(0);
    expect(pairing.pairs.map(([a, b]) => pairKey(a, b)).toSorted()).toEqual(
      [pairKey('p1', 'p4'), pairKey('p2', 'p3')].toSorted(),
    );
  });

  it('pairs a rematch only when every pairing has one (acceptance, against brute force)', () => {
    fc.assert(
      fc.property(historyArbitrary, ({ n, games, byes, byeScore }) => {
        const list = ids(n);
        const history = {
          games: games.map((game) => ({
            a: list[game.a] ?? '',
            b: list[game.b] ?? '',
            winner: game.winner,
          })),
          byes: byes.map((index) => list[index] ?? ''),
        };
        const pairing = pairSwissRound({ players: players(n), history, byeScore });
        const met = new Set(history.games.map((game) => pairKey(game.a, game.b)));
        const repeat = (a: string, b: string): boolean => met.has(pairKey(a, b));

        // Everybody exactly once, the bye apart.
        const seated = [...pairing.pairs.flat(), ...(pairing.bye === null ? [] : [pairing.bye])];
        expect(seated.toSorted()).toEqual(list.toSorted());
        expect(pairing.bye === null).toBe(n % 2 === 0);
        const rematches = pairing.pairs.filter(([a, b]) => repeat(a, b)).length;
        expect(rematches).toBe(pairing.rematches);

        // The bye goes to somebody without one whenever anybody is without one.
        const hadBye = new Set(history.byes);
        const eligible = list.filter((id) => !hadBye.has(id));
        const candidates = n % 2 === 0 ? [null] : eligible.length > 0 ? eligible : list;
        if (pairing.bye !== null) expect(candidates).toContain(pairing.bye);

        const brute = Math.min(
          ...candidates.map((bye) =>
            fewestRepeats(
              list.filter((id) => id !== bye),
              repeat,
            ),
          ),
        );
        expect(rematches).toBe(brute);
        if (rematches > 0) expect(brute).toBeGreaterThan(0);
      }),
      { numRuns: 300 },
    );
  });

  it('plays a whole event of seven rounds on eight entries without a rematch', () => {
    const list = players(8);
    const games: SwissGame[] = [];
    for (let round = 1; round <= 7; round += 1) {
      const pairing = pairSwissRound({ players: list, history: { games, byes: [] }, byeScore: 1 });
      expect(pairing.rematches).toBe(0);
      // The higher seed wins every game.
      for (const [a, b] of pairing.pairs) {
        const seedOf = (id: string): number => list.find((p) => p.id === id)?.seed ?? 0;
        games.push({ a, b, winner: seedOf(a) < seedOf(b) ? 'a' : 'b' });
      }
    }
    expect(new Set(games.map((game) => pairKey(game.a, game.b))).size).toBe(28);
  });
});

describe('swissStandings', () => {
  it('ranks by score, then the tie-breaks in order, then seed, saying what decided', () => {
    const games: SwissGame[] = [
      { a: 'p1', b: 'p3', winner: 'a' },
      { a: 'p2', b: 'p4', winner: 'a' },
      { a: 'p1', b: 'p2', winner: 'b' },
      { a: 'p3', b: 'p4', winner: 'a' },
    ];
    const rows = swissStandings({
      players: players(4),
      history: { games, byes: [] },
      byeScore: 1,
      tiebreaks: ['buchholz', 'sonneborn_berger'],
    });
    expect(rows.map((row) => row.id)).toEqual(['p2', 'p1', 'p3', 'p4']);
    // p2 2–0. p1 and p3 1–1: p1's opponents scored 1 + 2 = 3, p3's 1 + 0 = 1.
    expect(rows[1]).toMatchObject({ id: 'p1', score: 1, buchholz: 3, decidedBy: 'score' });
    expect(rows[2]).toMatchObject({ id: 'p3', score: 1, buchholz: 1, decidedBy: 'buchholz' });
    expect(rows[0]).toMatchObject({ rank: 1, decidedBy: null, sonnebornBerger: 1 });
  });

  it('cuts the highest and lowest opponent from three opponents on, and a bye counts nothing', () => {
    const games: SwissGame[] = [
      { a: 'p1', b: 'p2', winner: 'a' },
      { a: 'p1', b: 'p3', winner: 'a' },
      { a: 'p1', b: 'p4', winner: 'a' },
      { a: 'p2', b: 'p3', winner: 'a' },
    ];
    const [first] = swissStandings({
      players: players(5),
      history: { games, byes: ['p5'] },
      byeScore: 1,
      tiebreaks: ['median_buchholz'],
    });
    // Opponents' scores: p2 1, p3 0, p4 0 → Buchholz 1, Median-Buchholz 0.
    expect(first).toMatchObject({ id: 'p1', buchholz: 1, medianBuchholz: 0, byes: 0 });
  });

  it('gives every row a distinct rank', () => {
    fc.assert(
      fc.property(historyArbitrary, ({ n, games, byes, byeScore }) => {
        const list = ids(n);
        const rows = swissStandings({
          players: players(n),
          history: {
            games: games.map((g) => ({ a: list[g.a] ?? '', b: list[g.b] ?? '', winner: g.winner })),
            byes: byes.map((index) => list[index] ?? ''),
          },
          byeScore,
          tiebreaks: SWISS_SETTINGS_DEFAULT.tiebreaks,
        });
        expect(rows.map((row) => row.rank)).toEqual(list.map((_, i) => i + 1));
      }),
    );
  });
});

describe('Swiss as a division format', () => {
  it('is a format, a match format and a stage kind', () => {
    expect(TOURNAMENT_FORMATS).toContain('swiss');
    expect(TOURNAMENT_MATCH_FORMATS).toContain('swiss');
    expect(TOURNAMENT_STAGE_KINDS).toContain('swiss');
  });

  it('needs its settings, refuses them elsewhere, and caps rounds below capacity', () => {
    const base = { pools: null, qualifiersPerPool: null, thirdPlace: false };
    expect(formatSettingsProblem('swiss', base, 8)).toBe('swiss_required');
    expect(formatSettingsProblem('swiss', { ...base, swiss: SWISS_SETTINGS_DEFAULT }, 8)).toBe(
      null,
    );
    expect(
      formatSettingsProblem(
        'swiss',
        { ...base, swiss: { ...SWISS_SETTINGS_DEFAULT, rounds: 8 } },
        8,
      ),
    ).toBe('swiss_rounds_over_capacity');
    expect(
      formatSettingsProblem('round_robin', { ...base, swiss: SWISS_SETTINGS_DEFAULT }, 8),
    ).toBe('swiss_not_allowed');
    expect(
      formatSettingsProblem(
        'swiss',
        { ...base, thirdPlace: true, swiss: SWISS_SETTINGS_DEFAULT },
        8,
      ),
    ).toBe('third_place_not_allowed');
  });

  it('keeps settings without `swiss` parseable as before, and refuses a repeated tie-break', () => {
    const base = { pools: null, qualifiersPerPool: null, thirdPlace: false };
    expect(TournamentFormatSettingsSchema.parse(base)).toEqual(base);
    expect(
      TournamentFormatSettingsSchema.safeParse({
        ...base,
        swiss: { ...SWISS_SETTINGS_DEFAULT, tiebreaks: ['buchholz', 'buchholz'] },
      }).success,
    ).toBe(false);
  });
});

/* ---------------------------------------------------------- rotating partners */

const partnersOf = (round: ReturnType<typeof rotatingPartnerRound>): string[] =>
  round.games.flatMap((game) => [pairKey(...game.teamA), pairKey(...game.teamB)]);

describe('rotating partners', () => {
  it('seats everybody once a round, four a court, and balances sit-outs', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 4, max: 11 }),
        fc.integer({ min: 1, max: 8 }),
        fc.option(fc.integer({ min: 1, max: 3 }), { nil: null }),
        (n, rounds, courts) => {
          const list = ids(n);
          const schedule = rotatingPartnerSchedule(list, rounds, courts);
          const sat = new Map(list.map((id) => [id, 0]));
          for (const round of schedule) {
            const seated = [
              ...round.games.flatMap((game) => [...game.teamA, ...game.teamB]),
              ...round.sitOut,
            ];
            expect(seated.toSorted()).toEqual(list.toSorted());
            const fit = Math.floor(n / 4);
            expect(round.games).toHaveLength(courts === null ? fit : Math.min(fit, courts));
            for (const id of round.sitOut) sat.set(id, (sat.get(id) ?? 0) + 1);
            const counts = [...sat.values()];
            expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1);
          }
        },
      ),
    );
  });

  it('repeats a partnership only as often as every pairing of that round must', () => {
    fc.assert(
      fc.property(fc.integer({ min: 4, max: 9 }), fc.integer({ min: 1, max: 9 }), (n, rounds) => {
        const list = ids(n);
        const schedule = rotatingPartnerSchedule(list, rounds);
        schedule.forEach((round, index) => {
          const before = new Set(schedule.slice(0, index).flatMap(partnersOf));
          const playing = list.filter((id) => !round.sitOut.includes(id));
          const repeated = partnersOf(round).filter((key) => before.has(key)).length;
          expect(repeated).toBe(round.repeatedPartners);
          expect(repeated).toBe(fewestRepeats(playing, (a, b) => before.has(pairKey(a, b))));
        });
      }),
      { numRuns: 60 },
    );
  });

  it('gives eight players seven rounds of fresh partners', () => {
    const schedule = rotatingPartnerSchedule(ids(8), 7);
    expect(new Set(schedule.flatMap(partnersOf)).size).toBe(28);
  });

  it('ranks individuals by games won, then point difference', () => {
    const [round] = rotatingPartnerSchedule(ids(4), 1);
    const game = round?.games[0];
    if (game === undefined) throw new Error('no game');
    const rows = rotatingStandings(ids(4), [{ game, pointsA: 11, pointsB: 7 }]);
    expect(
      rows
        .slice(0, 2)
        .map((row) => row.id)
        .toSorted(),
    ).toEqual([...game.teamA].toSorted());
    expect(rows[0]).toMatchObject({ won: 1, played: 1, pointDifference: 4 });
  });

  it('refuses a round with fewer than four players', () => {
    expect(() => rotatingPartnerRound(ids(3), { rounds: [] })).toThrow(RangeError);
  });
});

/* -------------------------------------------------------------------- circuits */

const final = (round: number, a: string, b: string, winner: 'a' | 'b', thirdPlace = false) => ({
  round,
  thirdPlace,
  status: 'final',
  entryA: a,
  entryB: b,
  winnerSide: winner,
});

describe('circuits', () => {
  it('places a single-elimination bracket: 1, 2, shared 3, shared 5', () => {
    const places = eliminationPlaces([
      final(1, 'e1', 'e8', 'a'),
      final(1, 'e4', 'e5', 'b'),
      final(1, 'e2', 'e7', 'a'),
      final(1, 'e3', 'e6', 'a'),
      final(2, 'e1', 'e5', 'a'),
      final(2, 'e2', 'e3', 'b'),
      final(3, 'e1', 'e3', 'a'),
    ]);
    expect(Object.fromEntries(places ?? [])).toEqual({
      e1: 1,
      e3: 2,
      e5: 3,
      e2: 3,
      e8: 5,
      e4: 5,
      e7: 5,
      e6: 5,
    });
  });

  it('splits third and fourth with a third-place match, and waits for every result', () => {
    const third = final(2, 'e4', 'e3', 'b', true);
    const matches = [
      final(1, 'e1', 'e4', 'a'),
      final(1, 'e2', 'e3', 'a'),
      final(2, 'e1', 'e2', 'b'),
      third,
    ];
    expect(Object.fromEntries(eliminationPlaces(matches) ?? [])).toEqual({
      e2: 1,
      e1: 2,
      e3: 3,
      e4: 4,
    });
    expect(eliminationPlaces([...matches.slice(0, 3), { ...third, status: 'scheduled' }])).toBe(
      null,
    );
  });

  it('scores places from the schedule, participation below it', () => {
    expect(circuitPointsFor(TOURNAMENT_CIRCUIT_POINTS_DEFAULT, 1)).toBe(100);
    expect(circuitPointsFor(TOURNAMENT_CIRCUIT_POINTS_DEFAULT, 99)).toBe(10);
    expect(circuitPointsFor(TOURNAMENT_CIRCUIT_POINTS_DEFAULT, null)).toBe(10);
  });

  it('counts the best N stops, ranks by points then countback, and shares exact ties', () => {
    const points = { places: [10, 6, 4], participation: 1, bestOf: 2 };
    const rows = circuitTable(
      [
        {
          stopId: 's1',
          finishes: [
            { playerKey: 'u1', displayName: 'Ana', place: 1 },
            { playerKey: 'u2', displayName: 'Ben', place: 2 },
            { playerKey: 'u3', displayName: 'Cy', place: 2 },
          ],
        },
        {
          stopId: 's2',
          finishes: [
            { playerKey: 'u1', displayName: 'Ana', place: 3 },
            { playerKey: 'u2', displayName: 'Ben', place: 1 },
            { playerKey: 'u3', displayName: 'Cy', place: 1 },
          ],
        },
        {
          stopId: 's3',
          finishes: [{ playerKey: 'u1', displayName: 'Ana', place: 2 }],
        },
        { stopId: 's4', finishes: null },
      ],
      points,
    );
    // Ana: 10 + 4 + 6 → best two 16 (a first and a second). Ben and Cy: 6 + 10 = 16, the same.
    expect(rows.map((row) => [row.displayName, row.points, row.rank])).toEqual([
      ['Ana', 16, 1],
      ['Ben', 16, 1],
      ['Cy', 16, 1],
    ]);
    expect(rows[0]?.results.find((result) => result.stopId === 's2')?.counted).toBe(false);
  });

  it('breaks a points tie by countback: more firsts first', () => {
    const rows = circuitTable(
      [
        {
          stopId: 's1',
          finishes: [
            { playerKey: 'u1', displayName: 'Zoe', place: 1 },
            { playerKey: 'u2', displayName: 'Abe', place: 2 },
          ],
        },
        { stopId: 's2', finishes: [{ playerKey: 'u2', displayName: 'Abe', place: 3 }] },
      ],
      { places: [10, 6, 4], participation: 0, bestOf: null },
    );
    expect(rows.map((row) => [row.displayName, row.points, row.rank])).toEqual([
      ['Zoe', 10, 1],
      ['Abe', 10, 2],
    ]);
  });
});

/* --------------------------------------------------------------- offline */

describe('offline replay verdicts', () => {
  const item = {
    seenResultId: null,
    entryA: '00000000-0000-4000-8000-00000000000a',
    entryB: '00000000-0000-4000-8000-00000000000b',
    report: { outcome: 'played' as const, games: [{ a: 11, b: 7 }], winner: 'a' as const },
  };
  const match: OfflineMatchState = {
    status: 'scheduled',
    entryA: item.entryA,
    entryB: item.entryB,
    winnerSide: null,
    outcome: null,
    games: [],
  };

  it('applies a score when no result was recorded since, the match started or not', () => {
    expect(offlineScoreVerdict(item, match)).toEqual({ kind: 'apply' });
    expect(offlineScoreVerdict(item, { ...match, status: 'in_progress' })).toEqual({
      kind: 'apply',
    });
  });

  it('matches the very result already recorded, and conflicts with any other', () => {
    const recorded = { ...match, winnerSide: 'a' as const, outcome: 'played' as const };
    expect(
      offlineScoreVerdict(item, {
        ...recorded,
        status: 'awaiting_confirmation',
        games: [{ a: 11, b: 7 }],
      }),
    ).toEqual({ kind: 'matched' });
    expect(
      offlineScoreVerdict(item, {
        ...recorded,
        status: 'awaiting_confirmation',
        games: [{ a: 11, b: 9 }],
      }),
    ).toEqual({ kind: 'conflict', reason: 'stale_version' });
    expect(
      offlineScoreVerdict(item, { ...recorded, status: 'final', games: [{ a: 11, b: 9 }] }),
    ).toEqual({ kind: 'conflict', reason: 'already_final' });
    expect(offlineScoreVerdict(item, { ...match, entryB: item.entryA })).toEqual({
      kind: 'conflict',
      reason: 'match_changed',
    });
    expect(offlineScoreVerdict(item, { ...match, status: 'void' })).toEqual({
      kind: 'conflict',
      reason: 'match_changed',
    });
  });

  it('bounds a batch and needs a UUID client id', () => {
    const one = {
      clientId: '00000000-0000-4000-8000-000000000001',
      matchId: '00000000-0000-4000-8000-000000000002',
      recordedAt: '2026-11-26T10:00:00.000Z',
      ...item,
    };
    expect(TournamentOfflineScoreBatchSchema.safeParse({ items: [one] }).success).toBe(true);
    expect(TournamentOfflineScoreBatchSchema.safeParse({ items: [] }).success).toBe(false);
    expect(
      TournamentOfflineScoreBatchSchema.safeParse({ items: [{ ...one, clientId: 'abc' }] }).success,
    ).toBe(false);
  });
});
