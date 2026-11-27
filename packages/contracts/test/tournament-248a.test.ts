/**
 * TASK-248a (`TRN-3`; PRD §12 q1420, q1421): rotating partners as a stored
 * division format, and circuit places for double elimination and the aggregate
 * formats.
 *
 * The acceptance — **rotating partners never repeat a partnership a round could
 * avoid** — is a fast-check property over a **stored** history: random earlier
 * rounds (any partnerships, not only the engine's), rebuilt the way the API
 * rebuilds them (`rotatingHistoryOf`), and the next round's repeated
 * partnerships equal the fewest any pairing of the players it seats can have,
 * found by brute force on up to nine players.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  ROTATING_SETTINGS_DEFAULT,
  TOURNAMENT_FORMATS,
  TOURNAMENT_MATCH_FORMATS,
  TOURNAMENT_STAGE_KINDS,
  TournamentFormatSettingsSchema,
  TournamentMatchDetailViewSchema,
  TournamentRotatingViewSchema,
  aggregatePlaces,
  doubleEliminationPlaces,
  formatEntryKindProblem,
  formatSettingsProblem,
  pairKey,
  rotatingHistoryOf,
  rotatingPartnerRound,
  rotatingPartnerSchedule,
  rotatingPointsOf,
  rotatingStandings,
  stepladderState,
  type PlacedBracketMatch,
  type StoredRotatingGame,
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

const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const ids = (n: number): string[] => Array.from({ length: n }, (_, i) => `p${String(i + 1)}`);

/**
 * A random stored history on `n` players: each round a random order of the
 * players, read four at a time as games (`[0,1]` v `[2,3]`), the rest sitting out.
 */
const storedHistoryArbitrary = fc.integer({ min: 4, max: 9 }).chain((n) =>
  fc.record({
    n: fc.constant(n),
    orders: fc.array(fc.array(fc.nat(), { minLength: n, maxLength: n }), { maxLength: 5 }),
  }),
);

function storedOf(
  players: readonly string[],
  orders: readonly (readonly number[])[],
): { games: StoredRotatingGame[]; sitOuts: { round: number; entryIds: string[] }[] } {
  const games: StoredRotatingGame[] = [];
  const sitOuts: { round: number; entryIds: string[] }[] = [];
  orders.forEach((keys, index) => {
    const round = index + 1;
    const order = players
      .map((id, i) => ({ id, key: keys[i] ?? 0, i }))
      .toSorted((x, y) => x.key - y.key || x.i - y.i)
      .map((row) => row.id);
    const seated = Math.floor(order.length / 4) * 4;
    for (let at = 0; at < seated; at += 4) {
      const [a, b, c, d] = order.slice(at, at + 4);
      if (a === undefined || b === undefined || c === undefined || d === undefined) continue;
      games.push({ round, teamA: [a, b], teamB: [c, d] });
    }
    const out = order.slice(seated);
    if (out.length > 0) sitOuts.push({ round, entryIds: out });
  });
  return { games, sitOuts };
}

/* ---------------------------------------------------------- the property */

describe('rotating partners over a stored history (acceptance)', () => {
  it('repeats a partnership only when no pairing of the seated players avoids it', () => {
    fc.assert(
      fc.property(storedHistoryArbitrary, ({ n, orders }) => {
        const players = ids(n);
        const stored = storedOf(players, orders);
        const history = rotatingHistoryOf(stored.games, stored.sitOuts, orders.length);
        const round = rotatingPartnerRound(players, history);
        const before = new Set(
          stored.games.flatMap((g) => [pairKey(...g.teamA), pairKey(...g.teamB)]),
        );
        const seated = players.filter((id) => !round.sitOut.includes(id));
        const partnerships = round.games.flatMap((g) => [pairKey(...g.teamA), pairKey(...g.teamB)]);
        const repeated = partnerships.filter((key) => before.has(key)).length;
        expect(repeated).toBe(round.repeatedPartners);
        expect(repeated).toBe(fewestRepeats(seated, (a, b) => before.has(pairKey(a, b))));
        // Four a game, everybody seated once.
        expect(round.games).toHaveLength(Math.floor(n / 4));
        expect(
          [...round.games.flatMap((g) => [...g.teamA, ...g.teamB]), ...round.sitOut].toSorted(),
        ).toEqual(players.toSorted());
      }),
      { numRuns: 120 },
    );
  });

  it('rebuilds the engine’s own history exactly, so the next round is the same', () => {
    fc.assert(
      fc.property(fc.integer({ min: 4, max: 11 }), fc.integer({ min: 1, max: 6 }), (n, rounds) => {
        const players = ids(n);
        const schedule = rotatingPartnerSchedule(players, rounds);
        const games: StoredRotatingGame[] = schedule.flatMap((round, index) =>
          round.games.map((game) => ({ round: index + 1, teamA: game.teamA, teamB: game.teamB })),
        );
        const sitOuts = schedule.flatMap((round, index) =>
          round.sitOut.length === 0 ? [] : [{ round: index + 1, entryIds: [...round.sitOut] }],
        );
        const rebuilt = rotatingHistoryOf(games, sitOuts, rounds);
        expect(rotatingPartnerRound(players, rebuilt)).toEqual(
          rotatingPartnerRound(players, { rounds: schedule }),
        );
      }),
      { numRuns: 60 },
    );
  });
});

/* ------------------------------------------------------- standings, points */

describe('rotating standings from stored results', () => {
  const game = { teamA: ['p1', 'p2'], teamB: ['p3', 'p4'] } as const;

  it('credits the side the result names, even with fewer points (a best-of match)', () => {
    // 11–9, 0–11, 9–5 summed: side A 20, side B 25 — A won two games to one.
    const points = rotatingPointsOf([
      { a: 11, b: 9 },
      { a: 0, b: 11 },
      { a: 9, b: 5 },
    ]);
    expect(points).toEqual({ pointsA: 20, pointsB: 25 });
    const rows = rotatingStandings(ids(4), [{ game, ...points, winner: 'a' }]);
    expect(rows.map((row) => [row.id, row.rank, row.won, row.pointDifference])).toEqual([
      ['p1', 1, 1, -5],
      ['p2', 2, 1, -5],
      ['p3', 3, 0, 5],
      ['p4', 4, 0, 5],
    ]);
  });

  it('credits nobody when the result names no side, and keeps TASK-248’s reading when absent', () => {
    const none = rotatingStandings(ids(4), [{ game, pointsA: 11, pointsB: 7, winner: null }]);
    expect(none.every((row) => row.won === 0 && row.played === 1)).toBe(true);
    const absent = rotatingStandings(ids(4), [{ game, pointsA: 11, pointsB: 7 }]);
    expect(absent.filter((row) => row.won === 1).map((row) => row.id)).toEqual(['p1', 'p2']);
  });
});

/* ------------------------------------------------------- the division format */

describe('rotating partners as a division format', () => {
  const base = { pools: null, qualifiersPerPool: null, thirdPlace: false };

  it('joins the catalogues', () => {
    expect(TOURNAMENT_FORMATS).toContain('rotating_partners');
    expect(TOURNAMENT_MATCH_FORMATS).toContain('rotating_partners');
    expect(TOURNAMENT_STAGE_KINDS).toContain('rotating_partners');
  });

  it('requires its settings there, refuses them elsewhere, and needs four places', () => {
    expect(formatSettingsProblem('rotating_partners', base, 8)).toBe('rotating_required');
    const rotating = { ...base, rotating: ROTATING_SETTINGS_DEFAULT };
    expect(formatSettingsProblem('rotating_partners', rotating, 8)).toBeNull();
    expect(formatSettingsProblem('rotating_partners', rotating, 3)).toBe(
      'rotating_capacity_below_four',
    );
    expect(formatSettingsProblem('round_robin', rotating, 8)).toBe('rotating_not_allowed');
    expect(formatSettingsProblem('rotating_partners', { ...rotating, thirdPlace: true }, 8)).toBe(
      'third_place_not_allowed',
    );
  });

  it('registers individuals only', () => {
    expect(formatEntryKindProblem('rotating_partners', 'singles')).toBeNull();
    expect(formatEntryKindProblem('rotating_partners', 'doubles')).toBe('individuals_required');
    expect(formatEntryKindProblem('rotating_partners', 'team')).toBe('individuals_required');
    expect(formatEntryKindProblem('swiss', 'doubles')).toBeNull();
  });

  it('parses the settings strictly and omits them from every other division', () => {
    expect(
      TournamentFormatSettingsSchema.parse({ ...base, rotating: { rounds: 7, courts: 2 } }),
    ).toEqual({ ...base, rotating: { rounds: 7, courts: 2 } });
    expect(
      TournamentFormatSettingsSchema.safeParse({ ...base, rotating: { rounds: 31, courts: null } })
        .success,
    ).toBe(false);
    expect(TournamentFormatSettingsSchema.parse(base)).not.toHaveProperty('rotating');
  });

  it('views: a game of four, and partners omitted on an ordinary match', () => {
    const ref = (n: number) => ({ entryId: uuid(n), displayName: `P${String(n)}` });
    const id = uuid;
    expect(
      TournamentRotatingViewSchema.safeParse({
        divisionId: id(99),
        rounds: 3,
        roundsPaired: 1,
        courts: null,
        nextRoundReady: false,
        complete: false,
        schedule: [
          {
            round: 1,
            games: [
              {
                matchId: id(50),
                slot: 0,
                teamA: [ref(1), ref(2)],
                teamB: [ref(3), ref(4)],
                status: 'scheduled',
                winnerSide: null,
                pointsA: null,
                pointsB: null,
                courtLabel: null,
              },
            ],
            sitOut: [ref(5)],
          },
        ],
        rows: [],
      }).success,
    ).toBe(true);
    // Omitted on every ordinary match, so an older app's strict parse never meets it there.
    expect(TournamentMatchDetailViewSchema.shape.partners.safeParse(undefined).success).toBe(true);
  });
});

/* ------------------------------------------------- circuit places (q1421) */

const played = (
  bracket: PlacedBracketMatch['bracket'],
  round: number,
  a: string,
  b: string,
  winner: 'a' | 'b',
): PlacedBracketMatch => ({
  bracket,
  round,
  thirdPlace: false,
  status: 'final',
  entryA: a,
  entryB: b,
  winnerSide: winner,
});

describe('doubleEliminationPlaces', () => {
  // Four entrants: e1 and e2 win round 1; e1 beats e2; e3 comes through the losers' bracket.
  const bracket = [
    played('winners', 1, 'e1', 'e4', 'a'),
    played('winners', 1, 'e2', 'e3', 'a'),
    played('winners', 2, 'e1', 'e2', 'a'),
    played('losers', 1, 'e4', 'e3', 'b'),
    played('losers', 2, 'e3', 'e2', 'a'),
  ];

  it('places 1–4 from a grand final that went to the reset', () => {
    const places = doubleEliminationPlaces([
      ...bracket,
      played('grand_final', 1, 'e1', 'e3', 'b'),
      played('grand_final', 2, 'e1', 'e3', 'a'),
    ]);
    expect(Object.fromEntries(places ?? [])).toEqual({ e1: 1, e3: 2, e2: 3, e4: 4 });
  });

  it('reads the first grand final when the reset was voided', () => {
    const places = doubleEliminationPlaces([
      ...bracket,
      played('grand_final', 1, 'e1', 'e3', 'a'),
      { ...played('grand_final', 2, 'e1', 'e3', 'a'), status: 'void', winnerSide: null },
    ]);
    expect(Object.fromEntries(places ?? [])).toEqual({ e1: 1, e3: 2, e2: 3, e4: 4 });
  });

  it('with no grand final, the winners’ champion is 1 and the losers’ champion 2', () => {
    const none = [
      played('winners', 1, 'e1', 'e4', 'a'),
      played('winners', 1, 'e2', 'e3', 'a'),
      played('winners', 2, 'e1', 'e2', 'a'),
      played('losers', 1, 'e4', 'e3', 'b'),
      played('losers', 2, 'e3', 'e2', 'b'),
    ];
    expect(Object.fromEntries(doubleEliminationPlaces(none) ?? [])).toEqual({
      e1: 1,
      e2: 2,
      e3: 3,
      e4: 4,
    });
  });

  it('shares places by the losers’ round: 3, 4, 5, 5, 7, 7 behind the final', () => {
    const places = doubleEliminationPlaces([
      played('losers', 1, 'l1', 'l2', 'a'),
      played('losers', 1, 'l3', 'l4', 'a'),
      played('losers', 2, 'l1', 'l5', 'a'),
      played('losers', 2, 'l3', 'l6', 'a'),
      played('losers', 3, 'l1', 'l7', 'a'),
      played('losers', 4, 'l1', 'l8', 'a'),
      played('grand_final', 1, 'c1', 'l1', 'a'),
    ]);
    expect(Object.fromEntries(places ?? [])).toEqual({
      c1: 1,
      l1: 2,
      l8: 3,
      l7: 4,
      l5: 5,
      l6: 5,
      l2: 7,
      l4: 7,
    });
  });

  it('places two entrants from the winners’ final, and waits while a match is open', () => {
    expect(
      Object.fromEntries(doubleEliminationPlaces([played('winners', 1, 'x', 'y', 'b')]) ?? []),
    ).toEqual({ y: 1, x: 2 });
    expect(
      doubleEliminationPlaces([
        ...bracket,
        { ...played('grand_final', 1, 'e1', 'e3', 'a'), status: 'scheduled' },
      ]),
    ).toBeNull();
    expect(doubleEliminationPlaces([])).toBeNull();
  });
});

describe('aggregatePlaces', () => {
  const rows = [
    { entryId: 'a', position: 1 },
    { entryId: 'b', position: 2 },
    { entryId: 'c', position: 2 },
    { entryId: 'd', position: 4 },
  ];

  it('takes the leaderboard’s shared positions once every line has one', () => {
    expect(Object.fromEntries(aggregatePlaces({ rows, stepladder: null }) ?? [])).toEqual({
      a: 1,
      b: 2,
      c: 2,
      d: 4,
    });
    expect(
      aggregatePlaces({ rows: [...rows, { entryId: 'e', position: null }], stepladder: null }),
    ).toBeNull();
    expect(aggregatePlaces({ rows: [], stepladder: null })).toBeNull();
  });

  it('lets a finished stepladder place its finalists', () => {
    // Three finalists (seeds a, b, c): step 1 seed 3 beats seed 2, step 2 seed 1 beats seed 3.
    const state = stepladderState(3, ['a', 'b']);
    expect(state.placings).toEqual([1, 3, 2]);
    expect(state.next).toBeNull();
    const places = aggregatePlaces({
      rows: [
        { entryId: 'a', position: 1 },
        { entryId: 'b', position: 2 },
        { entryId: 'c', position: 3 },
        { entryId: 'd', position: 4 },
      ],
      stepladder: { finalists: ['a', 'b', 'c'], placings: state.placings, done: true },
    });
    expect(Object.fromEntries(places ?? [])).toEqual({ a: 1, c: 2, b: 3, d: 4 });
    const open = stepladderState(3, ['a']);
    expect(
      aggregatePlaces({
        rows,
        stepladder: {
          finalists: ['a', 'b', 'c'],
          placings: open.placings,
          done: open.next === null,
        },
      }),
    ).toBeNull();
  });
});
