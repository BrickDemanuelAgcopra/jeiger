/**
 * R4 of the tournament engine (`TRN-3`, `TRN-10`; TASK-247, PRD §12
 * q1387–q1395): golf (WHS Course and Playing Handicaps from an entered index,
 * Appendix C allowances, stroke allocation, Stableford, countback, scramble
 * team handicaps, tee sheets) and bowling (USBC-style handicap, averages, Baker,
 * squads and lane pairs, the stepladder).
 *
 * Every expected number below is worked by hand in the comment beside it — the
 * acceptance of TASK-247 is that the net leaderboard and the bowling handicap
 * match hand-computed fixtures, so the arithmetic is written out, not derived
 * from the code under test.
 */

import { describe, expect, it } from 'vitest';

import {
  BOWLING_BAKER_2026_PRESET,
  BOWLING_USBC_2026_PRESET,
  BowlingRulesetSchema,
  GOLF_SCRAMBLE_WHS_2024_PRESET,
  GOLF_WHS_2024_PRESET,
  GolfCourseSchema,
  GolfRulesetSchema,
  RULESET_SPORTS,
  TOURNAMENT_SPORT_FLAGS,
  TournamentRulesetSettingsSchema,
  TournamentScorecardInputSchema,
  TournamentStartListInputSchema,
  bowlingAverageOf,
  bowlingCardHandicap,
  bowlingCardProblem,
  bowlingHandicap,
  bowlingLaneForGame,
  bowlingLaneList,
  bowlingLeaderboard,
  courseHandicap,
  formatSettingsProblem,
  golfCardProblem,
  golfCompetitionsFor,
  golfLeaderboard,
  golfStartList,
  isMatchRuleset,
  maxMatchRows,
  playingHandicap,
  scrambleTeamHandicap,
  stablefordPoints,
  stepladderState,
  stepladderWinner,
  strokesReceived,
  teamRulesOf,
  tiebreakOrderOf,
  validateMatchReport,
  type GolfCard,
  type GolfCourse,
} from '../src/index.js';

/**
 * The fixture course: 18 par-4 holes (par 72), hole n has stroke index n,
 * Course Rating 71.4, Slope Rating 128 — so (CR − Par) = −0.6.
 */
const COURSE: GolfCourse = {
  name: 'Fixture Links',
  tee: 'Blue',
  courseRating: 71.4,
  slopeRating: 128,
  holes: Array.from({ length: 18 }, (_, index) => ({ par: 4, strokeIndex: index + 1 })),
};

/** A course whose Course Handicap is the index itself: Slope 113, Course Rating = Par. */
const NEUTRAL: GolfCourse = { ...COURSE, courseRating: 72, slopeRating: 113 };

describe('golf rulesets (q1387, q1388)', () => {
  it('parses both presets with the golf schema and through the union', () => {
    for (const preset of [GOLF_WHS_2024_PRESET, GOLF_SCRAMBLE_WHS_2024_PRESET]) {
      expect(GolfRulesetSchema.safeParse(preset).success).toBe(true);
      expect(TournamentRulesetSettingsSchema.safeParse(preset).success).toBe(true);
    }
    // Appendix C: individual stroke play and Stableford 95 %, a 4-player scramble 25/20/15/10.
    expect(GOLF_WHS_2024_PRESET.strokeNetAllowancePercent).toBe(95);
    expect(GOLF_WHS_2024_PRESET.stablefordAllowancePercent).toBe(95);
    expect(GOLF_SCRAMBLE_WHS_2024_PRESET.scrambleAllowancePercents).toEqual([25, 20, 15, 10]);
    expect(GOLF_WHS_2024_PRESET.maxHandicapIndex).toBe(54);
  });

  it('refuses a scramble without one allowance per player, and growing countback segments', () => {
    expect(
      GolfRulesetSchema.safeParse({
        ...GOLF_SCRAMBLE_WHS_2024_PRESET,
        scrambleAllowancePercents: [25],
      }).success,
    ).toBe(false);
    expect(
      GolfRulesetSchema.safeParse({ ...GOLF_WHS_2024_PRESET, countbackHoles: [6, 9] }).success,
    ).toBe(false);
    expect(
      GolfRulesetSchema.safeParse({ ...GOLF_WHS_2024_PRESET, formats: ['round_robin'] }).success,
    ).toBe(false);
  });

  it('is an aggregate sport: no match report is legal, no rows, ties stand on lot', () => {
    expect(isMatchRuleset(GOLF_WHS_2024_PRESET)).toBe(false);
    expect(maxMatchRows(GOLF_WHS_2024_PRESET)).toBe(0);
    expect(tiebreakOrderOf(BOWLING_USBC_2026_PRESET)).toEqual(['lot']);
    expect(
      validateMatchReport(GOLF_WHS_2024_PRESET, { outcome: 'played', games: [], winner: null }),
    ).toEqual({ ok: false, problem: 'not_a_match_sport' });
    expect(RULESET_SPORTS).toContain('golf');
    expect(TOURNAMENT_SPORT_FLAGS.golf).toBe('tournaments_golf');
    expect(TOURNAMENT_SPORT_FLAGS.bowling).toBe('tournaments_bowling');
  });

  it('gives a scramble team its exact size as roster bounds, and individuals none', () => {
    expect(teamRulesOf(GOLF_SCRAMBLE_WHS_2024_PRESET)).toEqual({
      rosterMin: 4,
      rosterMax: 4,
      coachesMax: 0,
    });
    expect(teamRulesOf(GOLF_WHS_2024_PRESET)).toBeNull();
    expect(golfCompetitionsFor(GOLF_WHS_2024_PRESET, false)).toEqual([
      'stroke_gross',
      'stroke_net',
      'stableford',
    ]);
    expect(golfCompetitionsFor(GOLF_SCRAMBLE_WHS_2024_PRESET, true)).toEqual([
      'scramble_gross',
      'scramble_net',
    ]);
  });

  it('refuses an aggregate division a third-place match', () => {
    expect(
      formatSettingsProblem(
        'aggregate',
        { pools: null, qualifiersPerPool: null, thirdPlace: true },
        40,
      ),
    ).toBe('third_place_not_allowed');
    expect(
      formatSettingsProblem(
        'aggregate',
        { pools: null, qualifiersPerPool: null, thirdPlace: false },
        40,
      ),
    ).toBeNull();
  });

  it('validates a course card: stroke indexes are a permutation, one-decimal rating', () => {
    expect(GolfCourseSchema.safeParse(COURSE).success).toBe(true);
    const twice = COURSE.holes.map((hole, index) =>
      index === 1 ? { ...hole, strokeIndex: 1 } : hole,
    );
    expect(GolfCourseSchema.safeParse({ ...COURSE, holes: twice }).success).toBe(false);
    expect(GolfCourseSchema.safeParse({ ...COURSE, courseRating: 71.45 }).success).toBe(false);
  });
});

describe('WHS handicaps (Rules 6.1, 6.2, Appendix C)', () => {
  it('computes Course and Playing Handicaps by hand', () => {
    // 12.4 × 128/113 + (71.4 − 72) = 14.04602 − 0.6 = 13.44602 → CH 13;
    // × 95 % = 12.77372 → PH 13.
    expect(courseHandicap(12.4, COURSE)).toBe(13);
    expect(playingHandicap(12.4, COURSE, 95)).toBe(13);
    // 20.0 × 128/113 − 0.6 = 22.65487 − 0.6 = 22.05487 → CH 22; × 95 % = 20.95212 → PH 21.
    expect(courseHandicap(20, COURSE)).toBe(22);
    expect(playingHandicap(20, COURSE, 95)).toBe(21);
    // A plus 1.5 (entered −1.5): −1.69912 − 0.6 = −2.29912 → CH −2; × 95 % = −2.18416 → PH −2.
    expect(courseHandicap(-1.5, COURSE)).toBe(-2);
    expect(playingHandicap(-1.5, COURSE, 95)).toBe(-2);
    // 5.0 × 128/113 − 0.6 = 5.66372 − 0.6 = 5.06372 → CH 5; × 95 % = 4.81053 → PH 5.
    expect(playingHandicap(5, COURSE, 95)).toBe(5);
  });

  it('applies the allowance to the unrounded Course Handicap (Clarification 6.2a/1)', () => {
    // 14.6 on the neutral course (CH = index): 14.6 × 50 % = 7.3 → 7, where the rounded
    // CH 15 × 50 % = 7.5 would have given 8.
    expect(playingHandicap(14.6, NEUTRAL, 50)).toBe(7);
  });

  it('rounds .5 upward, toward +∞ for a plus handicap', () => {
    // 2.5 on the neutral course at 100 %: 2.5 → 3; a plus 2.5 (−2.5) → −2.
    expect(playingHandicap(2.5, NEUTRAL, 100)).toBe(3);
    expect(playingHandicap(-2.5, NEUTRAL, 100)).toBe(-2);
  });

  it('halves the index for a 9-hole card, to the nearest tenth (Rule 6.1b)', () => {
    // 12.5 ÷ 2 = 6.25 → 6.3 (half up); 9 par-4 holes, rating 36.0, slope 113: CH 6.3 → 6.
    const nine: GolfCourse = {
      ...NEUTRAL,
      courseRating: 36,
      holes: NEUTRAL.holes.slice(0, 9),
    };
    expect(courseHandicap(12.5, nine)).toBe(6);
    // 13.0 ÷ 2 = 6.5 → CH 6.5 → 7.
    expect(courseHandicap(13, nine)).toBe(7);
  });

  it('sums a scramble team’s allowances on the unrounded handicaps and rounds once', () => {
    // CHs (unrounded) of 12.4, 20.0, +1.5, 5.0 on the fixture course:
    // 13.44602, 22.05487, −2.29912, 5.06372. Low to high: −2.29912 × 25 % = −0.57478,
    // 5.06372 × 20 % = 1.01274, 13.44602 × 15 % = 2.01690, 22.05487 × 10 % = 2.20549;
    // sum 4.66035 → 5.
    expect(scrambleTeamHandicap([12.4, 20, -1.5, 5], COURSE, [25, 20, 15, 10])).toBe(5);
    // Two players at 35/15: 13.44602 × 35 % = 4.70611, 22.05487 × 15 % = 3.30823 → 8.01434 → 8.
    expect(scrambleTeamHandicap([20, 12.4], COURSE, [35, 15])).toBe(8);
  });

  it('allocates strokes by stroke index, a plus handicap giving back from 18 (Appendix C)', () => {
    // PH 20 on 18 holes: one stroke everywhere, a second on stroke index 1 and 2.
    expect(strokesReceived(20, 1, 18)).toBe(2);
    expect(strokesReceived(20, 2, 18)).toBe(2);
    expect(strokesReceived(20, 3, 18)).toBe(1);
    // PH 13: stroke index 13 receives one, 14 none.
    expect(strokesReceived(13, 13, 18)).toBe(1);
    expect(strokesReceived(13, 14, 18)).toBe(0);
    // A plus 2: back on stroke index 18 and 17, nothing on 16.
    expect(strokesReceived(-2, 18, 18)).toBe(-1);
    expect(strokesReceived(-2, 17, 18)).toBe(-1);
    expect(strokesReceived(-2, 16, 18)).toBe(0);
  });

  it('scores Stableford points (Rule 21.1b)', () => {
    // Par 4: net 6 → 0, 5 → 1, 4 → 2, 3 → 3, 2 → 4; a pick-up (0) → 0.
    expect(stablefordPoints(4, 7, 1)).toBe(0);
    expect(stablefordPoints(4, 5, 0)).toBe(1);
    expect(stablefordPoints(4, 5, 1)).toBe(2);
    expect(stablefordPoints(4, 3, 0)).toBe(3);
    expect(stablefordPoints(4, 3, 1)).toBe(4);
    expect(stablefordPoints(4, 0, 2)).toBe(0);
  });
});

/*
 * The leaderboard fixture (18 par-4 holes, stroke index = hole number):
 *
 * | player | index | PH 95 % | front 9 | back 9 | last 6 | gross | net |
 * |---|---|---|---|---|---|---|---|
 * | A | 12.4 | 13 | 43 | 42 | 28 | 85 | 72 |
 * | B | 20.0 | 21 | 47 | 46 | 31 | 93 | 72 |
 * | C | +1.5 | −2 | 35 | 36 | — | 71 | 73 |
 * | D | 5.0 | 5 | 39 | 39 | — | 78 | 73 |
 */
const A_HOLES = [5, 5, 5, 5, 5, 5, 5, 4, 4, 5, 5, 4, 5, 5, 5, 5, 4, 4];
const B_HOLES = [6, 5, 5, 5, 5, 5, 5, 5, 6, 5, 5, 5, 6, 5, 5, 5, 5, 5];
const C_HOLES = [4, 4, 4, 4, 3, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4];
const D_HOLES = [5, 4, 4, 4, 4, 4, 5, 5, 4, 4, 4, 5, 4, 4, 4, 5, 5, 4];

const CARDS: GolfCard[] = [
  { entryId: 'a', round: 1, holes: A_HOLES, indexes: [12.4] },
  { entryId: 'b', round: 1, holes: B_HOLES, indexes: [20] },
  { entryId: 'c', round: 1, holes: C_HOLES, indexes: [-1.5] },
  { entryId: 'd', round: 1, holes: D_HOLES, indexes: [5] },
];

const sum = (holes: readonly number[]): number => holes.reduce((s, h) => s + h, 0);

describe('golf leaderboards (hand-computed fixtures)', () => {
  it('has the fixture totals the table says', () => {
    expect([sum(A_HOLES), sum(B_HOLES), sum(C_HOLES), sum(D_HOLES)]).toEqual([85, 93, 71, 78]);
    expect(sum(A_HOLES.slice(9))).toBe(42);
    expect(sum(B_HOLES.slice(9))).toBe(46);
    expect(sum(A_HOLES.slice(12))).toBe(28);
    expect(sum(B_HOLES.slice(12))).toBe(31);
    expect(sum(C_HOLES.slice(9))).toBe(36);
    expect(sum(D_HOLES.slice(9))).toBe(39);
  });

  it('ranks net stroke play with the 95 % allowance and the countback', () => {
    const board = golfLeaderboard({
      rules: GOLF_WHS_2024_PRESET,
      course: COURSE,
      competition: 'stroke_net',
      entryIds: ['a', 'b', 'c', 'd'],
      cards: CARDS,
    });
    expect(board.lowerIsBetter).toBe(true);
    expect(board.allowancePercent).toBe(95);
    // A and B both net 72. Last nine (5A(6), half the handicap off):
    //   A 42 − 13/2 = 35.5, B 46 − 21/2 = 35.5 — still tied.
    // Last six (a third off): A 28 − 13/3 = 23.667, B 31 − 21/3 = 24 — A ahead on 6.
    // C and D both net 73. Last nine: C 36 − (−2)/2 = 37, D 39 − 5/2 = 36.5 — D ahead on 9.
    expect(board.rows.map((row) => [row.entryId, row.position, row.total, row.countback])).toEqual([
      ['a', 1, 72, 6],
      ['b', 2, 72, 6],
      ['d', 3, 73, 9],
      ['c', 4, 73, 9],
    ]);
    // Net against par: 72 − 72 = 0, 73 − 72 = +1.
    expect(board.rows.map((row) => row.toPar)).toEqual([0, 0, 1, 1]);
    expect(board.rows[0]?.rounds[0]).toEqual({
      round: 1,
      thru: 18,
      gross: 85,
      playingHandicap: 13,
      value: 72,
    });
  });

  it('ranks gross stroke play without any handicap', () => {
    const board = golfLeaderboard({
      rules: GOLF_WHS_2024_PRESET,
      course: COURSE,
      competition: 'stroke_gross',
      entryIds: ['a', 'b', 'c', 'd'],
      cards: CARDS,
    });
    // 71 (−1), 78 (+6), 85 (+13), 93 (+21).
    expect(board.rows.map((row) => [row.entryId, row.position, row.total, row.toPar])).toEqual([
      ['c', 1, 71, -1],
      ['d', 2, 78, 6],
      ['a', 3, 85, 13],
      ['b', 4, 93, 21],
    ]);
  });

  it('ranks Stableford highest first, points from net hole scores', () => {
    const board = golfLeaderboard({
      rules: GOLF_WHS_2024_PRESET,
      course: COURSE,
      competition: 'stableford',
      entryIds: ['a', 'c'],
      cards: CARDS,
    });
    // A (PH 13 — a stroke on holes 1–13): holes 1–7 net 4 → 2 × 7 = 14; 8–9 net 3 → 3 × 2 = 6;
    // 10–13 (5, 5, 4, 5 less one) → 2 + 2 + 3 + 2 = 9; 14–18 no stroke (5, 5, 5, 4, 4)
    // → 1 + 1 + 1 + 2 + 2 = 7. Total 36.
    // C (PH −2 — gives back on 17 and 18): holes 1–16 → 2 each except hole 5 (3 → 3): 15 × 2 + 3
    // = 33; 17 and 18 net 5 → 1 + 1. Total 35.
    expect(board.lowerIsBetter).toBe(false);
    expect(board.rows.map((row) => [row.entryId, row.position, row.total])).toEqual([
      ['a', 1, 36],
      ['c', 2, 35],
    ]);
  });

  it('keeps a picked-up hole off the stroke boards and scores it 0 in Stableford', () => {
    const picked: GolfCard = {
      entryId: 'a',
      round: 1,
      holes: [0, ...A_HOLES.slice(1)],
      indexes: [12.4],
    };
    const stroke = golfLeaderboard({
      rules: GOLF_WHS_2024_PRESET,
      course: COURSE,
      competition: 'stroke_net',
      entryIds: ['a'],
      cards: [picked],
    });
    expect(stroke.rows[0]?.position).toBeNull();
    const points = golfLeaderboard({
      rules: GOLF_WHS_2024_PRESET,
      course: COURSE,
      competition: 'stableford',
      entryIds: ['a'],
      cards: [picked],
    });
    // 36 less hole 1's 2 points.
    expect(points.rows[0]?.total).toBe(34);
  });

  it('lists an unfinished card unranked, with the holes played', () => {
    const partial: GolfCard = {
      entryId: 'e',
      round: 1,
      holes: [...A_HOLES.slice(0, 9), ...Array.from({ length: 9 }, () => null)],
      indexes: [3],
    };
    const board = golfLeaderboard({
      rules: GOLF_WHS_2024_PRESET,
      course: COURSE,
      competition: 'stroke_net',
      entryIds: ['a', 'e'],
      cards: [CARDS[0] as GolfCard, partial],
    });
    expect(board.rows.map((row) => [row.entryId, row.position, row.rounds[0]?.thru])).toEqual([
      ['a', 1, 18],
      ['e', null, 9],
    ]);
  });

  it('shares a position when the countback cannot separate', () => {
    const twin: GolfCard = { entryId: 'z', round: 1, holes: A_HOLES, indexes: [12.4] };
    const board = golfLeaderboard({
      rules: GOLF_WHS_2024_PRESET,
      course: COURSE,
      competition: 'stroke_net',
      entryIds: ['a', 'z'],
      cards: [CARDS[0] as GolfCard, twin],
    });
    expect(board.rows.map((row) => [row.position, row.countback])).toEqual([
      [1, null],
      [1, null],
    ]);
  });

  it('ranks a scramble on the team handicap', () => {
    const team: GolfCard = {
      entryId: 't',
      round: 1,
      holes: Array.from({ length: 18 }, () => 4),
      indexes: [12.4, 20, -1.5, 5],
    };
    const board = golfLeaderboard({
      rules: GOLF_SCRAMBLE_WHS_2024_PRESET,
      course: COURSE,
      competition: 'scramble_net',
      entryIds: ['t'],
      cards: [team],
    });
    // Gross 72, team handicap 5 (above) → net 67.
    expect(board.rows[0]?.total).toBe(67);
    expect(board.rows[0]?.rounds[0]?.playingHandicap).toBe(5);
  });

  it('checks a card against its rules and course', () => {
    expect(
      golfCardProblem(GOLF_WHS_2024_PRESET, COURSE, { holes: A_HOLES, indexes: [12.4] }, 1),
    ).toBeNull();
    expect(
      golfCardProblem(GOLF_WHS_2024_PRESET, COURSE, { holes: A_HOLES.slice(1), indexes: [1] }, 1),
    ).toBe('holes_mismatch');
    expect(
      golfCardProblem(GOLF_WHS_2024_PRESET, COURSE, { holes: A_HOLES, indexes: [54.1] }, 1),
    ).toBe('index_over_max');
    expect(
      golfCardProblem(GOLF_WHS_2024_PRESET, COURSE, { holes: A_HOLES, indexes: [12.45] }, 1),
    ).toBe('index_tenths');
    expect(golfCardProblem(GOLF_WHS_2024_PRESET, COURSE, { holes: A_HOLES, indexes: [] }, 1)).toBe(
      'indexes_mismatch',
    );
  });
});

describe('golf start lists (q1389)', () => {
  const ids = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'];
  const at = new Date('2027-03-06T13:00:00.000Z');

  it('sends groups off one tee at intervals, or two tees together', () => {
    const one = golfStartList(ids, 4, 18, {
      start: 'tee_times',
      firstTeeAt: at,
      intervalMinutes: 10,
      tees: [1],
    });
    expect(
      one.ok && one.slots.map((s) => [s.group, s.startHole, s.startsAt.toISOString()]),
    ).toEqual([
      [1, 1, '2027-03-06T13:00:00.000Z'],
      [1, 1, '2027-03-06T13:00:00.000Z'],
      [1, 1, '2027-03-06T13:00:00.000Z'],
      [1, 1, '2027-03-06T13:00:00.000Z'],
      [2, 1, '2027-03-06T13:10:00.000Z'],
      [2, 1, '2027-03-06T13:10:00.000Z'],
    ]);
    const two = golfStartList(ids, 4, 18, {
      start: 'tee_times',
      firstTeeAt: at,
      intervalMinutes: 10,
      tees: [1, 10],
    });
    expect(two.ok && two.slots.map((s) => [s.group, s.startHole, s.startsAt.getTime()])).toEqual([
      [1, 1, at.getTime()],
      [1, 1, at.getTime()],
      [1, 1, at.getTime()],
      [1, 1, at.getTime()],
      [2, 10, at.getTime()],
      [2, 10, at.getTime()],
    ]);
  });

  it('starts a shotgun on consecutive holes and refuses more groups than holes', () => {
    const shotgun = golfStartList(ids, 2, 18, { start: 'shotgun', at, groupsPerHole: 1 });
    expect(shotgun.ok && shotgun.slots.map((s) => s.startHole)).toEqual([1, 1, 2, 2, 3, 3]);
    expect(golfStartList(ids, 1, 4, { start: 'shotgun', at, groupsPerHole: 1 })).toEqual({
      ok: false,
      problem: 'too_many_groups',
    });
    // Two groups to a hole ("A" and "B"): six groups on four holes fit.
    expect(golfStartList(ids, 1, 4, { start: 'shotgun', at, groupsPerHole: 2 }).ok).toBe(true);
  });

  it('parses the start-list wire, two tees only as 1 and 10', () => {
    expect(
      TournamentStartListInputSchema.safeParse({
        start: 'tee_times',
        firstTeeAt: at.toISOString(),
        tees: [1, 10],
      }).success,
    ).toBe(true);
    expect(
      TournamentStartListInputSchema.safeParse({
        start: 'tee_times',
        firstTeeAt: at.toISOString(),
        tees: [1, 9],
      }).success,
    ).toBe(false);
  });
});

/** One bowler's one-round card with an entered average over 30 games. */
const bowlingCard = (entryId: string, average: number, games: number[]) => ({
  entryId,
  round: 1,
  games,
  averages: [{ average, games: 30 }],
});

describe('bowling rulesets and handicap (q1391, q1392)', () => {
  it('parses both presets; a team division is Baker only', () => {
    for (const preset of [BOWLING_USBC_2026_PRESET, BOWLING_BAKER_2026_PRESET]) {
      expect(BowlingRulesetSchema.safeParse(preset).success).toBe(true);
      expect(TournamentRulesetSettingsSchema.safeParse(preset).success).toBe(true);
    }
    expect(
      BowlingRulesetSchema.safeParse({ ...BOWLING_USBC_2026_PRESET, entryKinds: ['team'] }).success,
    ).toBe(false);
    expect(teamRulesOf(BOWLING_BAKER_2026_PRESET)).toEqual({
      rosterMin: 5,
      rosterMax: 5,
      coachesMax: 0,
    });
  });

  const rules = BOWLING_USBC_2026_PRESET; // handicap, 90 % of 220, no cap, 21 games, none assigned

  it('computes the handicap by hand: 90 % of (220 − average), fractions dropped', () => {
    // (220 − 180) × 90 % = 40 × 0.9 = 36.
    expect(bowlingHandicap(rules, 180)).toBe(36);
    // (220 − 167) × 90 % = 53 × 0.9 = 47.7 → 47.
    expect(bowlingHandicap(rules, 167)).toBe(47);
    // An average above the basis: (220 − 230) is below 0 → 0.
    expect(bowlingHandicap(rules, 230)).toBe(0);
    // With a 30-pin cap: 47 → 30.
    expect(bowlingHandicap({ ...rules, handicapCap: 30 }, 167)).toBe(30);
    // 100 % of 200: (200 − 167) = 33.
    expect(bowlingHandicap({ ...rules, handicapBasis: 200, handicapPercent: 100 }, 167)).toBe(33);
    // Scratch: never a handicap.
    expect(bowlingHandicap({ ...rules, scoring: 'scratch' }, 150)).toBe(0);
  });

  it('takes the entering average only from enough games, else the assigned one (Rule 319)', () => {
    expect(bowlingAverageOf(rules, { average: 182.9, games: 21 })).toBe(182);
    expect(bowlingAverageOf(rules, { average: 200, games: 12 })).toBeNull();
    expect(bowlingAverageOf({ ...rules, assignedAverage: 150 }, { average: 200, games: 12 })).toBe(
      150,
    );
    // No average and none assigned: scratch (0). Assigned 150: (220 − 150) × 90 % = 63.
    expect(bowlingCardHandicap(rules, [{ average: null, games: 0 }])).toBe(0);
    expect(
      bowlingCardHandicap({ ...rules, assignedAverage: 150 }, [{ average: null, games: 0 }]),
    ).toBe(63);
  });

  it('handicaps a Baker team from the mean of its averages', () => {
    // (180 + 167 + 200 + 190 + 175) ÷ 5 = 912 ÷ 5 = 182.4 → 182; (220 − 182) × 90 % = 34.2 → 34.
    const averages = [180, 167, 200, 190, 175].map((average) => ({ average, games: 30 }));
    expect(
      bowlingCardHandicap({ ...BOWLING_BAKER_2026_PRESET, scoring: 'handicap' }, averages),
    ).toBe(34);
  });

  it('checks a card: the round’s games, each 0–300', () => {
    const players = [{ average: 180, games: 30 }];
    expect(bowlingCardProblem(rules, { games: [200, null, 300], averages: players }, 1)).toBeNull();
    expect(bowlingCardProblem(rules, { games: [200, 301, 0], averages: players }, 1)).toBe(
      'game_range',
    );
    expect(bowlingCardProblem(rules, { games: [200], averages: players }, 1)).toBe(
      'games_mismatch',
    );
    expect(
      TournamentScorecardInputSchema.safeParse({
        sport: 'bowling',
        scores: [301],
        players: [{ average: 180, averageGames: 30 }],
        version: 0,
      }).success,
    ).toBe(false);
  });

  it('ranks a handicap leaderboard by hand', () => {
    const rows = bowlingLeaderboard({
      rules,
      entryIds: ['x', 'y', 'z', 'w', 'v'],
      cards: [
        // avg 180 → 36 a game. 200 + 190 + 210 = 600; + 3 × 36 = 108 → 708.
        bowlingCard('x', 180, [200, 190, 210]),
        // avg 167 → 47. 180 + 170 + 190 = 540; + 141 → 681.
        bowlingCard('y', 167, [180, 170, 190]),
        // avg 230 → 0. 250 + 240 + 230 = 720 → 720.
        bowlingCard('z', 230, [250, 240, 230]),
        // avg 200 → (20 × 0.9) = 18. 230 + 220 + 240 = 690; + 54 → 744.
        bowlingCard('w', 200, [230, 220, 240]),
        // avg 213 → (7 × 0.9) = 6.3 → 6. 230 + 230 + 242 = 702; + 18 → 720 (ties z).
        bowlingCard('v', 213, [230, 230, 242]),
      ],
    });
    expect(
      rows.map((row) => [row.entryId, row.position, row.scratch, row.handicap, row.total]),
    ).toEqual([
      ['w', 1, 690, 54, 744],
      ['v', 2, 702, 18, 720],
      ['z', 2, 720, 0, 720],
      ['x', 4, 600, 108, 708],
      ['y', 5, 540, 141, 681],
    ]);
  });

  it('leaves a bowler still bowling unranked', () => {
    const rows = bowlingLeaderboard({
      rules,
      entryIds: ['x'],
      cards: [{ entryId: 'x', round: 1, games: [200, null, null], averages: [] }],
    });
    expect(rows[0]).toMatchObject({ position: null, gamesBowled: 1, scratch: 200 });
  });
});

describe('squads, lane pairs and the stepladder (q1393, q1394)', () => {
  it('fills squads pair by pair and moves pairs between games', () => {
    const ids = Array.from({ length: 10 }, (_, index) => `b${String(index)}`);
    const slots = bowlingLaneList(ids, 4, {
      firstSquadAt: new Date('2027-03-06T09:00:00.000Z'),
      squadMinutes: 120,
      firstLane: 11,
      pairs: 2,
    });
    // 4 a pair × 2 pairs = 8 a squad: lanes 11–12 and 13–14, then squad 2 two hours later.
    expect(slots.map((slot) => [slot.squad, slot.lane])).toEqual([
      [1, 11],
      [1, 11],
      [1, 11],
      [1, 11],
      [1, 13],
      [1, 13],
      [1, 13],
      [1, 13],
      [2, 11],
      [2, 11],
    ]);
    expect(slots[8]?.startsAt.toISOString()).toBe('2027-03-06T11:00:00.000Z');
    // Moving one pair a game within two pairs: 13 → 11 → 13.
    const request = { firstLane: 11, pairs: 2 };
    expect([1, 2, 3].map((game) => bowlingLaneForGame({ lane: 13 }, game, 1, request))).toEqual([
      13, 11, 13,
    ]);
  });

  it('walks a five-player stepladder', () => {
    // Step 1: 5 v 4, 5 wins; step 2: 5 v 3, 3 wins; step 3: 3 v 2, 3 wins; step 4: 3 v 1, 3 wins.
    expect(stepladderState(5, ['a', 'b'])).toEqual({
      next: { step: 3, a: 3, b: 2 },
      placings: [null, null, null, 5, 4],
      champion: null,
    });
    expect(stepladderState(5, ['a', 'b', 'a', 'a'])).toEqual({
      next: null,
      placings: [3, 1, 2, 5, 4],
      champion: 3,
    });
    expect(stepladderState(2, [])).toEqual({
      next: { step: 1, a: 2, b: 1 },
      placings: [null, null],
      champion: null,
    });
  });

  it('decides a stepladder game with handicap, a tie by the named roll-off', () => {
    // 200 + 15 = 215 against 210 + 0: the challenger.
    expect(stepladderWinner({ a: 200, b: 210, winner: null }, { a: 15, b: 0 })).toBe('a');
    expect(stepladderWinner({ a: 210, b: 210, winner: null }, { a: 0, b: 0 })).toBeNull();
    expect(stepladderWinner({ a: 210, b: 210, winner: 'b' }, { a: 0, b: 0 })).toBe('b');
    // A named winner who has the lower total is refused.
    expect(stepladderWinner({ a: 190, b: 210, winner: 'a' }, { a: 0, b: 0 })).toBeNull();
  });
});
