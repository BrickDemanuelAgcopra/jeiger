/**
 * TASK-248d (`TRN-12`; PRD §12 q1450–q1453): the JEIGER rating's Glicko-2
 * engine and the DUPR / USATT export rows.
 *
 * The engine is held to Glickman's worked example ("Example of the Glicko-2
 * system", 2013): a 1500 / RD 200 / σ 0.06 player, τ = 0.5, beating a 1400 /
 * RD 30 opponent and losing to 1550 / RD 100 and 1700 / RD 300, ends the period
 * at r′ = 1464.06, RD′ = 151.52, σ′ = 0.05999 — and by properties over random
 * periods: RD bounds, finite positive volatility, order independence, each
 * match counted once, a winner never losing points in a one-match period.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  DUPR_MATCH_CSV_HEADER,
  TournamentRatingsResponseSchema,
  USATT_RESULTS_HEADER,
  compositeOpponent,
  duprMatchesCsv,
  duprScoreType,
  glicko2Idle,
  glicko2Period,
  rateRatingPeriod,
  ratingBefore,
  ratingExclusion,
  ratingPeriodEnd,
  ratingPeriodOf,
  usattResultsCsv,
  usattScores,
  type ExportMatch,
  type Glicko2Rating,
  type Glicko2Settings,
  type RatableMatch,
  type RatingPeriodMatch,
} from '../src/index.js';

const SETTINGS: Glicko2Settings = { tau: 0.5, rdMin: 30, rdMax: 350 };
const INITIAL: Glicko2Rating = { rating: 1500, rd: 350, volatility: 0.06 };

describe('glicko2Period — Glickman 2013 worked example', () => {
  it('ends the period at 1464.06, RD 151.52, volatility 0.05999', () => {
    const next = glicko2Period(
      { rating: 1500, rd: 200, volatility: 0.06 },
      [
        { opponent: { rating: 1400, rd: 30 }, score: 1 },
        { opponent: { rating: 1550, rd: 100 }, score: 0 },
        { opponent: { rating: 1700, rd: 300 }, score: 0 },
      ],
      SETTINGS,
    );
    // The paper prints its intermediates rounded (μ′ = −0.2069, φ′ = 0.8722), so
    // its last digit carries that rounding: unrounded, this is 1464.0507,
    // 151.5165 and 0.059996 — each within one unit of the printed last digit.
    expect(Math.abs(next.rating - 1464.06)).toBeLessThan(0.01);
    expect(Math.abs(next.rd - 151.52)).toBeLessThan(0.01);
    expect(Math.abs(next.volatility - 0.05999)).toBeLessThan(0.000_01);
  });

  it('only grows the RD (step 6) when the player did not compete', () => {
    const idle = glicko2Period({ rating: 1500, rd: 200, volatility: 0.06 }, [], SETTINGS);
    expect(idle.rating).toBe(1500);
    expect(idle.volatility).toBe(0.06);
    // φ* = √(φ² + σ²) on the Glicko-2 scale, back to RD: √(200² + (0.06·173.7178)²).
    expect(idle.rd).toBeCloseTo(Math.sqrt(200 ** 2 + (0.06 * 173.7178) ** 2), 6);
  });
});

describe('RD bounds', () => {
  it('never grows an idle RD past rdMax, however long', () => {
    expect(glicko2Idle({ rating: 1600, rd: 340, volatility: 0.06 }, 10_000, SETTINGS).rd).toBe(350);
    expect(glicko2Idle({ rating: 1600, rd: 80, volatility: 0.06 }, 0, SETTINGS).rd).toBe(80);
  });

  it('never lets a long record fall below rdMin', () => {
    let player: Glicko2Rating = INITIAL;
    for (let period = 0; period < 200; period += 1) {
      player = glicko2Period(
        player,
        Array.from({ length: 40 }, (_, i) => ({
          opponent: { rating: 1500, rd: 30 },
          score: i % 2 === 0 ? (1 as const) : (0 as const),
        })),
        SETTINGS,
      );
    }
    expect(player.rd).toBe(30);
  });

  const rating = fc.record({
    rating: fc.double({ min: 800, max: 2400, noNaN: true }),
    rd: fc.double({ min: 30, max: 350, noNaN: true }),
    volatility: fc.double({ min: 0.02, max: 0.12, noNaN: true }),
  });
  const game = fc.record({
    opponent: fc.record({
      rating: fc.double({ min: 800, max: 2400, noNaN: true }),
      rd: fc.double({ min: 30, max: 350, noNaN: true }),
    }),
    score: fc.constantFrom(0 as const, 1 as const),
  });

  it('keeps every period inside the bounds with a finite, positive volatility', () => {
    fc.assert(
      fc.property(
        rating,
        fc.array(game, { maxLength: 15 }),
        fc.double({ min: 0.3, max: 1.2, noNaN: true }),
        (player, games, tau) => {
          const next = glicko2Period(player, games, { ...SETTINGS, tau });
          expect(Number.isFinite(next.rating)).toBe(true);
          expect(next.rd).toBeGreaterThanOrEqual(30);
          expect(next.rd).toBeLessThanOrEqual(350);
          expect(Number.isFinite(next.volatility)).toBe(true);
          expect(next.volatility).toBeGreaterThan(0);
        },
      ),
    );
  });

  it('raises a winner and lowers a loser in a one-game period', () => {
    fc.assert(
      fc.property(rating, rating, (a, b) => {
        expect(glicko2Period(a, [{ opponent: b, score: 1 }], SETTINGS).rating).toBeGreaterThan(
          a.rating,
        );
        expect(glicko2Period(a, [{ opponent: b, score: 0 }], SETTINGS).rating).toBeLessThan(
          a.rating,
        );
      }),
    );
  });
});

describe('rating periods', () => {
  it('cuts fixed UTC windows from the epoch', () => {
    const at = new Date('2026-11-27T13:00:00.000Z');
    const index = ratingPeriodOf(at, 24);
    expect(ratingPeriodEnd(index, 24).toISOString()).toBe('2026-11-28T00:00:00.000Z');
    expect(ratingPeriodOf(new Date('2026-11-27T23:59:59.999Z'), 24)).toBe(index);
    expect(ratingPeriodOf(new Date('2026-11-28T00:00:00.000Z'), 24)).toBe(index + 1);
  });

  it('starts an unrated player at the initial rating and grows a stored RD for periods sat out', () => {
    expect(ratingBefore(null, 7, INITIAL, SETTINGS)).toBe(INITIAL);
    const stored = { rating: { rating: 1600, rd: 100, volatility: 0.06 }, period: 4 };
    // Rated in period 4: period 5 starts from it unchanged, period 7 after two idle periods.
    expect(ratingBefore(stored, 5, INITIAL, SETTINGS)).toEqual(stored.rating);
    expect(ratingBefore(stored, 7, INITIAL, SETTINGS)).toEqual(
      glicko2Idle(stored.rating, 2, SETTINGS),
    );
  });

  it('rates a doubles side against the other side as one composite opponent', () => {
    expect(
      compositeOpponent([
        { rating: 1400, rd: 100, volatility: 0.06 },
        { rating: 1600, rd: 200, volatility: 0.06 },
      ]),
    ).toEqual({ rating: 1500, rd: Math.sqrt((100 ** 2 + 200 ** 2) / 2) });
  });

  const ids = ['u1', 'u2', 'u3', 'u4', 'u5', 'u6'];
  const period = fc.uniqueArray(
    fc
      .tuple(
        fc.shuffledSubarray(ids, { minLength: 2, maxLength: 4 }),
        fc.constantFrom('a' as const, 'b' as const),
        fc.uuid(),
      )
      .map(([players, winner, matchId]): RatingPeriodMatch => {
        const half = Math.floor(players.length / 2);
        return { matchId, sideA: players.slice(0, half), sideB: players.slice(half), winner };
      }),
    { maxLength: 8, selector: (match) => match.matchId },
  );
  const before = (userId: string): Glicko2Rating =>
    ({ u1: INITIAL, u2: { rating: 1700, rd: 80, volatility: 0.05 } })[userId] ?? {
      rating: 1450,
      rd: 200,
      volatility: 0.06,
    };

  it('does not depend on the order of the matches, and counts a listed-twice match once', () => {
    fc.assert(
      fc.property(period, (matches) => {
        const once = rateRatingPeriod(matches, before, SETTINGS);
        const reversed = rateRatingPeriod(matches.toReversed(), before, SETTINGS);
        const twice = rateRatingPeriod([...matches, ...matches], before, SETTINGS);
        expect(reversed).toEqual(once);
        expect(twice).toEqual(once);
        const played = new Map<string, number>();
        for (const match of matches) {
          for (const userId of [...match.sideA, ...match.sideB]) {
            played.set(userId, (played.get(userId) ?? 0) + 1);
          }
        }
        expect(new Map([...once].map(([userId, rated]) => [userId, rated.matches]))).toEqual(
          played,
        );
      }),
    );
  });
});

describe('ratingExclusion (byes, forfeits, teams)', () => {
  const played: RatableMatch = {
    status: 'final',
    rulingRequired: false,
    outcome: 'played',
    winnerSide: 'a',
    entryKind: 'singles',
    sideA: ['u1'],
    sideB: ['u2'],
  };
  it('rates a final, played singles or doubles match with an account on every place', () => {
    expect(ratingExclusion(played)).toBeNull();
    expect(
      ratingExclusion({
        ...played,
        entryKind: 'doubles',
        sideA: ['u1', 'u3'],
        sideB: ['u2', 'u4'],
      }),
    ).toBeNull();
  });
  it('leaves out forfeits, walkovers, retirements, unfinished and held results, teams and empty places', () => {
    expect(ratingExclusion({ ...played, outcome: 'forfeit' })).toBe('not_played');
    expect(ratingExclusion({ ...played, outcome: 'walkover' })).toBe('not_played');
    expect(ratingExclusion({ ...played, outcome: 'retired' })).toBe('not_played');
    expect(ratingExclusion({ ...played, status: 'awaiting_confirmation' })).toBe('not_final');
    expect(ratingExclusion({ ...played, rulingRequired: true })).toBe('not_final');
    expect(ratingExclusion({ ...played, entryKind: 'team' })).toBe('team');
    expect(ratingExclusion({ ...played, sideB: [null] })).toBe('no_account');
    expect(ratingExclusion({ ...played, sideB: [] })).toBe('no_account');
    expect(ratingExclusion({ ...played, sideB: ['u1'] })).toBe('same_player');
  });
});

describe('the rating wire', () => {
  it('parses strictly', () => {
    const view = {
      userId: '0b7c2a51-5f19-4a39-8f5e-2d6f8c1b9a10',
      ratings: [
        {
          sport: 'pickleball',
          rating: 1523,
          rd: 88,
          matches: 7,
          ratedAt: '2026-11-28T00:00:00.000Z',
        },
      ],
    };
    expect(TournamentRatingsResponseSchema.parse(view)).toEqual(view);
    expect(
      TournamentRatingsResponseSchema.safeParse({
        ...view,
        ratings: [{ ...view.ratings[0], dupr: 4.1 }],
      }).success,
    ).toBe(false);
  });
});

/* ------------------------------------------------------------------ exports */

const base: ExportMatch = {
  matchId: '00000000-0000-4000-8000-000000000002',
  date: '2026-11-27',
  tournamentTitle: 'Fall Open',
  divisionName: 'Mixed 4.0',
  entryKind: 'doubles',
  status: 'final',
  rulingRequired: false,
  outcome: 'played',
  winnerSide: 'b',
  games: [
    { a: 11, b: 9 },
    { a: 7, b: 11 },
    { a: 9, b: 11 },
  ],
  sideA: [
    { name: 'Ana Ruiz', federationId: null },
    { name: 'Ben Lee', federationId: null },
  ],
  sideB: [
    { name: 'Cy Park', federationId: null },
    { name: '=HYPERLINK("x")', federationId: null },
  ],
};

const lines = (csv: string): string[] => csv.trimEnd().split('\r\n');

describe('duprMatchesCsv (q1451)', () => {
  it('writes DUPR’s 27 template columns, one row per final played match', () => {
    expect(DUPR_MATCH_CSV_HEADER).toHaveLength(27);
    const file = duprMatchesCsv([base], duprScoreType('side_out'));
    const [header, row] = lines(file.csv);
    expect(header).toBe(DUPR_MATCH_CSV_HEADER.map((name) => `"${name}"`).join(','));
    expect(row).toBe(
      [
        'D',
        'Fall Open — Mixed 4.0',
        '2026-11-27',
        'Ana Ruiz',
        '',
        '',
        'Ben Lee',
        '',
        '',
        'Cy Park',
        '',
        '',
        // A typed name is made inert, never a formula.
        `'=HYPERLINK(""x"")`,
        '',
        '',
        '11',
        '9',
        '7',
        '11',
        '9',
        '11',
        '',
        '',
        '',
        '',
        '',
        'SIDEOUT',
      ]
        .map((cell) => `"${cell}"`)
        .join(','),
    );
    expect(file.rows).toBe(1);
    expect(file.excluded).toEqual([]);
  });

  it('writes singles as S with the second places blank, and rally scoring as RALLY', () => {
    const file = duprMatchesCsv(
      [{ ...base, entryKind: 'singles', sideA: [base.sideA[0]!], sideB: [base.sideB[0]!] }],
      duprScoreType('rally'),
    );
    const cells = lines(file.csv)[1]!.split(',');
    expect(cells[0]).toBe('"S"');
    expect(cells[6]).toBe('""');
    expect(cells[26]).toBe('"RALLY"');
  });

  it('leaves out forfeits, unfinished results and byes, and writes each match once in id order', () => {
    const file = duprMatchesCsv(
      [
        { ...base, matchId: '00000000-0000-4000-8000-000000000005', outcome: 'forfeit' },
        { ...base, matchId: '00000000-0000-4000-8000-000000000004', status: 'in_progress' },
        { ...base, matchId: '00000000-0000-4000-8000-000000000003', sideB: [] },
        { ...base, matchId: '00000000-0000-4000-8000-000000000001' },
        base,
        base,
      ],
      'SIDEOUT',
    );
    expect(file.rows).toBe(2);
    expect(file.excluded).toEqual([
      { matchId: '00000000-0000-4000-8000-000000000003', reason: 'no_opponent' },
      { matchId: '00000000-0000-4000-8000-000000000004', reason: 'not_final' },
      { matchId: '00000000-0000-4000-8000-000000000005', reason: 'not_played' },
    ]);
  });
});

describe('usattResultsCsv (q1452)', () => {
  const singles: ExportMatch = {
    ...base,
    entryKind: 'singles',
    divisionName: 'U2000',
    winnerSide: 'b',
    games: [
      { a: 11, b: 5 },
      { a: 9, b: 11 },
      { a: 8, b: 11 },
      { a: 6, b: 11 },
    ],
    sideA: [{ name: 'Ana Ruiz', federationId: null }],
    sideB: [{ name: 'Cy Park', federationId: null }],
  };

  it('writes the Results Template’s six columns, winner first, games from the winner’s side', () => {
    expect([...USATT_RESULTS_HEADER]).toEqual([
      'Winner Name',
      'Winner Membership#',
      'Loser Name',
      'Loser Membership#',
      'Scores',
      'Event',
    ]);
    const file = usattResultsCsv([singles]);
    expect(lines(file.csv)[1]).toBe('"Cy Park","","Ana Ruiz","","5-11, 11-9, 11-8, 11-6","U2000"');
  });

  it('starts every Scores cell with a digit', () => {
    expect(usattScores([{ a: 3, b: 11 }], 'a')).toBe('3-11');
  });

  it('leaves out doubles (USATT rates none) and forfeits', () => {
    const file = usattResultsCsv([
      { ...singles, matchId: '00000000-0000-4000-8000-000000000009', outcome: 'walkover' },
      base,
      singles,
    ]);
    expect(file.rows).toBe(0);
    expect(file.excluded).toEqual([
      { matchId: base.matchId, reason: 'doubles' },
      { matchId: '00000000-0000-4000-8000-000000000009', reason: 'not_played' },
    ]);
  });
});
