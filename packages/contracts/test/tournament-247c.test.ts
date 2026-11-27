/**
 * TASK-247c (`TRN-2`, `TRN-6`, `TRN-10`, `RST-7`; PRD §12 q1414–q1417): the
 * match-play and summed-team presets, four-ball stroke play as an aggregate
 * competition, and a bowling round's lanes bound to a centre's units.
 *
 * Every expected number is worked by hand in the comment beside it, not derived
 * from the code under test.
 */

import { describe, expect, it } from 'vitest';

import {
  BOWLING_SUMMED_TEAM_2026_PRESET,
  BUSINESS_THREAD_SUBJECT_TYPES,
  GOLF_MATCH_PLAY_WHS_2024_PRESET,
  GOLF_WHS_2024_PRESET,
  GolfRulesetSchema,
  TOURNAMENT_VENUE_HOLD_STARTS,
  TournamentRulesetSettingsSchema,
  TournamentScorecardsViewSchema,
  TournamentVenueHoldViewSchema,
  VenueTournamentHoldSchema,
  bowlingRoundLanes,
  fourBallStrokeRound,
  golfCardProblem,
  golfCompetitionsFor,
  golfDivisionFits,
  golfLeaderboard,
  golfMatchPlayProblem,
  venueLanesByNumber,
  type GolfCourse,
  type GolfRuleset,
} from '../src/index.js';

/* ------------------------------------------------------------ the presets */

describe('the presets TASK-247c seeds (q1414)', () => {
  it('match play: singles 100 % and four-ball 90 %, extra holes, a knockout of singles or sides', () => {
    const parsed = TournamentRulesetSettingsSchema.parse(GOLF_MATCH_PLAY_WHS_2024_PRESET);
    expect(parsed).toEqual(GOLF_MATCH_PLAY_WHS_2024_PRESET);
    expect(GOLF_MATCH_PLAY_WHS_2024_PRESET).toMatchObject({
      formats: ['single_elimination'],
      entryKinds: ['singles', 'doubles'],
      competitions: [],
      matchPlay: {
        competitions: ['singles', 'four_ball'],
        singlesAllowancePercent: 100,
        fourBallAllowancePercent: 90,
        halvedMatch: 'extra_holes',
      },
    });
    expect(golfMatchPlayProblem(GOLF_MATCH_PLAY_WHS_2024_PRESET)).toBeNull();
    expect(golfDivisionFits(GOLF_MATCH_PLAY_WHS_2024_PRESET, 'single_elimination', 'doubles')).toBe(
      true,
    );
    expect(golfDivisionFits(GOLF_MATCH_PLAY_WHS_2024_PRESET, 'aggregate', 'singles')).toBe(false);
  });

  it('summed team: four members, each a three-game series, two teams a pair', () => {
    expect(TournamentRulesetSettingsSchema.parse(BOWLING_SUMMED_TEAM_2026_PRESET)).toEqual(
      BOWLING_SUMMED_TEAM_2026_PRESET,
    );
    expect(BOWLING_SUMMED_TEAM_2026_PRESET).toMatchObject({
      teamFormat: 'summed',
      bakerPlayers: 4,
      gamesPerRound: 3,
      perPair: 2,
      entryKinds: ['team'],
      stepladderFinalists: null,
    });
  });

  it('names nothing TASK-247b’s release cannot parse (q1377): no four-ball stroke play', () => {
    for (const preset of [GOLF_MATCH_PLAY_WHS_2024_PRESET, BOWLING_SUMMED_TEAM_2026_PRESET]) {
      expect(JSON.stringify(preset)).not.toContain('four_ball_stroke');
      expect(Object.keys(preset)).not.toContain('fourBallStrokeAllowancePercent');
    }
  });
});

/* ------------------------------------------------- four-ball stroke play */

/**
 * A nine-hole card, every hole a par 4, stroke index = hole number, Course
 * Rating 36.0 (= par) and Slope 113, so a Course Handicap is half the index
 * (Rule 6.1b) with no rating adjustment.
 */
const NINE: GolfCourse = {
  name: 'Nine',
  tee: 'White',
  courseRating: 36,
  slopeRating: 113,
  holes: Array.from({ length: 9 }, (_, index) => ({ par: 4, strokeIndex: index + 1 })),
};

const FOUR_BALL: GolfRuleset = {
  ...GOLF_WHS_2024_PRESET,
  holes: 9,
  competitions: ['four_ball_stroke'],
  countbackHoles: [6, 3, 1],
  entryKinds: ['doubles'],
  fourBallStrokeAllowancePercent: 85,
};

describe('four-ball stroke play as an aggregate competition (q1415)', () => {
  it('is a ruleset field present exactly when the competition is named', () => {
    expect(GolfRulesetSchema.safeParse(FOUR_BALL).success).toBe(true);
    const { fourBallStrokeAllowancePercent: _dropped, ...without } = FOUR_BALL;
    expect(GolfRulesetSchema.safeParse(without).success).toBe(false);
    expect(
      GolfRulesetSchema.safeParse({ ...GOLF_WHS_2024_PRESET, fourBallStrokeAllowancePercent: 85 })
        .success,
    ).toBe(false);
    // A doubles entry kind with nothing for a side to play is refused.
    expect(
      GolfRulesetSchema.safeParse({
        ...GOLF_WHS_2024_PRESET,
        entryKinds: ['singles', 'doubles'],
      }).success,
    ).toBe(false);
  });

  it('plays four-ball sides (doubles) in an aggregate division, and nothing else there', () => {
    expect(golfDivisionFits(FOUR_BALL, 'aggregate', 'doubles')).toBe(true);
    expect(golfDivisionFits(GOLF_WHS_2024_PRESET, 'aggregate', 'doubles')).toBe(false);
    expect(golfCompetitionsFor(FOUR_BALL, 'doubles')).toEqual(['four_ball_stroke']);
    expect(golfCompetitionsFor(FOUR_BALL, 'singles')).toEqual([]);
    expect(golfCompetitionsFor(GOLF_WHS_2024_PRESET, false)).toEqual([
      'stroke_gross',
      'stroke_net',
      'stableford',
    ]);
  });

  it('checks a side’s card as both partners’ holes, partner by partner', () => {
    const holes = Array.from({ length: 18 }, () => 4);
    expect(golfCardProblem(FOUR_BALL, NINE, { holes, indexes: [10, 20] }, 2, true)).toBeNull();
    expect(
      golfCardProblem(FOUR_BALL, NINE, { holes: holes.slice(0, 9), indexes: [10, 20] }, 2, true),
    ).toBe('holes_mismatch');
    expect(golfCardProblem(FOUR_BALL, NINE, { holes, indexes: [10] }, 2, true)).toBe(
      'indexes_mismatch',
    );
  });

  /*
   * Partner A, index 10.0: 9-hole CH = 5.0 → 85 % = 4.25 → Playing Handicap 4,
   * a stroke on stroke indexes 1–4. Partner B, index 20.0: CH 10.0 → 8.5 → 9
   * (.5 upward), a stroke on every hole.
   *
   * | hole | A gross/net | B gross/net | side net (gross) |
   * |---|---|---|---|
   * | 1 | 5/4 | 5/4 | 4 (5) — equal nets, equal gross |
   * | 2 | 4/3 | 5/4 | 3 (4) |
   * | 3 | 4/3 | 4/3 | 3 (4) |
   * | 4 | 4/3 | 6/5 | 3 (4) |
   * | 5 | 5/5 | 4/3 | 3 (4) |
   * | 6 | 4/4 | 0 (pick-up) | 4 (4) |
   * | 7 | 4/4 | 5/4 | 4 (4) — equal nets, A's lower gross counts |
   * | 8 | 4/4 | 4/3 | 3 (4) |
   * | 9 | 4/4 | 4/3 | 3 (4) |
   *
   * Net 4+3+3+3+3+4+4+3+3 = 30; gross 5+4×8 = 37.
   */
  const A = [5, 4, 4, 4, 5, 4, 4, 4, 4];
  const B = [5, 5, 4, 6, 4, 0, 5, 4, 4];

  it('scores the side’s better net ball per hole at 85 % of each Course Handicap', () => {
    const round = fourBallStrokeRound(NINE, [...A, ...B], [10, 20], 85);
    expect(round.netHoles).toEqual([4, 3, 3, 3, 3, 4, 4, 3, 3]);
    expect(round).toMatchObject({ thru: 9, gross: 37, value: 30, playingHandicap: 4 });
  });

  it('leaves a side with no score on a hole neither partner holed out without a total', () => {
    const both = [...A, ...B];
    both[5] = 0; // A picks up on the 6th too: the side has no score there (Rule 23.2b).
    const round = fourBallStrokeRound(NINE, both, [10, 20], 85);
    expect(round).toMatchObject({ thru: 9, gross: null, value: null });
    expect(round.netHoles[5]).toBeNull();
    // A hole one partner has not entered is not played yet.
    const partial = [...A, ...B.slice(0, 8), null];
    expect(fourBallStrokeRound(NINE, partial, [10, 20], 85)).toMatchObject({
      thru: 8,
      value: null,
    });
  });

  it('ranks the sides on the summed net, lower first, against par', () => {
    // Side two: both off scratch (index 0.0 → Playing Handicap 0), A 4s and B 5s → net 36.
    const board = golfLeaderboard({
      rules: FOUR_BALL,
      course: NINE,
      competition: 'four_ball_stroke',
      entryIds: ['side-2', 'side-1'],
      cards: [
        { entryId: 'side-1', round: 1, holes: [...A, ...B], indexes: [10, 20] },
        {
          entryId: 'side-2',
          round: 1,
          holes: [...Array.from({ length: 9 }, () => 4), ...Array.from({ length: 9 }, () => 5)],
          indexes: [0, 0],
        },
      ],
    });
    expect(board.allowancePercent).toBe(85);
    expect(board.lowerIsBetter).toBe(true);
    expect(board.rows.map((row) => [row.entryId, row.position, row.total, row.toPar])).toEqual([
      ['side-1', 1, 30, -6], // 30 − par 36
      ['side-2', 2, 36, 0],
    ]);
  });

  it('separates equal sides on the countback of their net scores (last 6 holes)', () => {
    // Side x: nets 4,4,4,3,3,3,3,3,3 = 30; side y: 3,3,3,3,3,3,4,4,4 = 30, both off scratch.
    // Last six: x 3×6 = 18, y 3+3+3+4+4+4 = 21 → x first, decided on 6.
    const x = [4, 4, 4, 3, 3, 3, 3, 3, 3];
    const y = [3, 3, 3, 3, 3, 3, 4, 4, 4];
    const pickUps = Array.from({ length: 9 }, () => 0);
    const board = golfLeaderboard({
      rules: FOUR_BALL,
      course: NINE,
      competition: 'four_ball_stroke',
      entryIds: ['y', 'x'],
      cards: [
        { entryId: 'x', round: 1, holes: [...x, ...pickUps], indexes: [0, 0] },
        { entryId: 'y', round: 1, holes: [...y, ...pickUps], indexes: [0, 0] },
      ],
    });
    expect(board.rows.map((row) => [row.entryId, row.position, row.countback])).toEqual([
      ['x', 1, 6],
      ['y', 2, 6],
    ]);
  });

  it('marks a four-ball side’s cards on the scorecards wire, optionally', () => {
    const view = {
      divisionId: '11111111-0000-4000-8000-000000002472',
      sport: 'golf',
      rounds: 1,
      slots: 18,
      players: 2,
      cards: [],
    };
    expect(TournamentScorecardsViewSchema.safeParse(view).success).toBe(true);
    expect(TournamentScorecardsViewSchema.safeParse({ ...view, fourBall: true }).success).toBe(
      true,
    );
    expect(TournamentScorecardsViewSchema.safeParse({ ...view, fourBall: false }).success).toBe(
      false,
    );
  });
});

/* ----------------------------------------------------------------- lanes */

const unit = (id: string, cells: number[], status: 'active' | 'retired' = 'active') => ({
  id,
  spaceId: 'hall',
  cells,
  status,
});

describe('a bowling round’s lanes on a centre’s units (q1416)', () => {
  it('reads lanes from the lowest pair’s odd lane to the highest pair’s even lane', () => {
    expect(bowlingRoundLanes([{ lane: 3 }, { lane: 1 }, { lane: 5 }, { lane: null }])).toEqual({
      first: 1,
      last: 6,
    });
    expect(bowlingRoundLanes([{ lane: 7 }])).toEqual({ first: 7, last: 8 });
    expect(bowlingRoundLanes([{ lane: null }])).toBeNull();
    expect(bowlingRoundLanes([])).toBeNull();
  });

  it('numbers the active single-cell units in the order given, skipping pairs and retired lanes', () => {
    // Lane 1 = l1; the pair over cells 1–2 is no lane; l2 = lane 2; l3 retired; l4 = lane 3.
    const units = [
      unit('l1', [1]),
      unit('pair', [1, 2]),
      unit('l2', [2]),
      unit('l3', [3], 'retired'),
      unit('l4', [4]),
    ];
    expect(venueLanesByNumber(units, 2, 3)?.map((lane) => [lane.lane, lane.unit.id])).toEqual([
      [2, 'l2'],
      [3, 'l4'],
    ]);
    expect(venueLanesByNumber(units, 1, 1)?.map((lane) => lane.unit.id)).toEqual(['l1']);
    // Three lanes exist: a fourth is no lane here.
    expect(venueLanesByNumber(units, 3, 4)).toBeNull();
    expect(venueLanesByNumber(units, 0, 1)).toBeNull();
    expect(venueLanesByNumber(units, 2, 1)).toBeNull();
  });

  it('carries a lanes hold on both wires, optional and omitted for a tee sheet', () => {
    expect(TOURNAMENT_VENUE_HOLD_STARTS).toEqual(['tee_times', 'shotgun', 'lanes']);
    const lanes = [
      { lane: 3, unitId: '22222222-0000-4000-8000-000000002472', label: 'Lane 3' },
      { lane: 4, unitId: '33333333-0000-4000-8000-000000002472', label: 'Lane 4' },
    ];
    const organizer = {
      bookingId: '44444444-0000-4000-8000-000000002472',
      businessId: '55555555-0000-4000-8000-000000002472',
      venueTypeId: '66666666-0000-4000-8000-000000002472',
      round: 1,
      start: 'lanes',
      startsAt: '2027-03-02T18:00:00.000Z',
      endsAt: '2027-03-02T19:30:00.000Z',
      players: 3,
      status: 'requested',
      held: false,
      decidedAt: null,
      notes: null,
    };
    expect(TournamentVenueHoldViewSchema.safeParse(organizer).success).toBe(true);
    expect(TournamentVenueHoldViewSchema.safeParse({ ...organizer, lanes }).success).toBe(true);
    const { round: _round, businessId: _business, ...rest } = organizer;
    const venue = {
      ...rest,
      tournamentId: '77777777-0000-4000-8000-000000002472',
      label: 'Spring Open — Open, round 1',
    };
    expect(VenueTournamentHoldSchema.safeParse({ ...venue, lanes }).success).toBe(true);
    expect(
      VenueTournamentHoldSchema.safeParse({ ...venue, lanes: [{ ...lanes[0], extra: 1 }] }).success,
    ).toBe(false);
  });

  it('names its own inbox subject (q1417)', () => {
    expect(BUSINESS_THREAD_SUBJECT_TYPES.tournamentHold).toBe('tournament_hold');
  });
});
