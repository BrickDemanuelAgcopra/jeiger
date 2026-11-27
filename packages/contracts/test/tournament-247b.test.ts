/**
 * TASK-247b (`TRN-10`, `TRN-6`; PRD §12 q1408–q1413): golf match play stored as
 * a format (the ruleset field, the halved-match rule, the bracket's result row)
 * and the summed bowling team (the ruleset field, the card of games per member,
 * its leaderboard), plus the wire of a tournament's tee-sheet hold.
 *
 * Every expected number is worked by hand in the comment beside it, not derived
 * from the code under test.
 */

import { describe, expect, it } from 'vitest';

import {
  BOWLING_BAKER_2026_PRESET,
  BOWLING_USBC_2026_PRESET,
  BowlingRulesetSchema,
  GOLF_SCRAMBLE_WHS_2024_PRESET,
  GOLF_WHS_2024_PRESET,
  GolfRulesetSchema,
  TournamentGolfMatchCardInputSchema,
  TournamentRulesetSettingsSchema,
  TournamentScorecardsViewSchema,
  TournamentVenueHoldViewSchema,
  bowlingCardProblem,
  bowlingCardSlots,
  bowlingLeaderboard,
  bowlingMemberGames,
  bowlingTeamFormatOf,
  golfDivisionFits,
  golfMatchAllowanceOf,
  golfMatchCompetitionOf,
  golfMatchDecision,
  golfMatchReportVerdict,
  maxMatchRows,
  validateMatchReport,
  type BowlingRuleset,
  type GolfCourse,
  type GolfRuleset,
} from '../src/index.js';

/** 18 par-4 holes, stroke index n on hole n. */
const COURSE: GolfCourse = {
  name: 'Neutral Links',
  tee: 'White',
  courseRating: 72,
  slopeRating: 113,
  holes: Array.from({ length: 18 }, (_, index) => ({ par: 4, strokeIndex: index + 1 })),
};

const fours = (count: number): number[] => Array.from({ length: count }, () => 4);

/** A singles and four-ball match-play ruleset (Appendix C 100 % / 90 %), extra holes. */
const MATCH_PLAY: GolfRuleset = {
  ...GOLF_WHS_2024_PRESET,
  competitions: [],
  formats: ['single_elimination'],
  entryKinds: ['singles', 'doubles'],
  matchPlay: {
    competitions: ['singles', 'four_ball'],
    singlesAllowancePercent: 100,
    fourBallAllowancePercent: 90,
    halvedMatch: 'extra_holes',
  },
};

describe('golf match play as a ruleset field (q1408)', () => {
  it('parses a match-play ruleset, and the presets still parse without the field', () => {
    expect(GolfRulesetSchema.safeParse(MATCH_PLAY).success).toBe(true);
    expect(TournamentRulesetSettingsSchema.safeParse(MATCH_PLAY).success).toBe(true);
    for (const preset of [GOLF_WHS_2024_PRESET, GOLF_SCRAMBLE_WHS_2024_PRESET]) {
      const parsed = GolfRulesetSchema.parse(preset);
      expect('matchPlay' in parsed).toBe(false);
    }
  });

  it('refuses a knockout without match play, and match play without a knockout', () => {
    const withoutPlay: Record<string, unknown> = { ...MATCH_PLAY };
    delete withoutPlay['matchPlay'];
    expect(GolfRulesetSchema.safeParse(withoutPlay).success).toBe(false);
    expect(GolfRulesetSchema.safeParse({ ...MATCH_PLAY, formats: ['aggregate'] }).success).toBe(
      false,
    );
  });

  it('pairs `doubles` with four-ball, and an aggregate format with a competition', () => {
    expect(
      GolfRulesetSchema.safeParse({
        ...MATCH_PLAY,
        matchPlay: { ...MATCH_PLAY.matchPlay, competitions: ['singles'] },
      }).success,
    ).toBe(false);
    expect(
      GolfRulesetSchema.safeParse({
        ...MATCH_PLAY,
        formats: ['aggregate', 'single_elimination'],
      }).success,
    ).toBe(false);
    expect(
      GolfRulesetSchema.safeParse({
        ...MATCH_PLAY,
        formats: ['aggregate', 'single_elimination'],
        competitions: ['stroke_gross'],
      }).success,
    ).toBe(true);
  });

  it('fits a division by format and entry kind', () => {
    expect(golfDivisionFits(MATCH_PLAY, 'single_elimination', 'singles')).toBe(true);
    expect(golfDivisionFits(MATCH_PLAY, 'single_elimination', 'doubles')).toBe(true);
    expect(golfDivisionFits(MATCH_PLAY, 'aggregate', 'singles')).toBe(false);
    expect(golfDivisionFits(GOLF_WHS_2024_PRESET, 'aggregate', 'singles')).toBe(true);
    expect(golfDivisionFits(GOLF_WHS_2024_PRESET, 'single_elimination', 'singles')).toBe(false);
    const both: GolfRuleset = {
      ...MATCH_PLAY,
      formats: ['aggregate', 'single_elimination'],
      competitions: ['stroke_gross'],
    };
    // A doubles side plays four-ball match play only, never the stroke-play leaderboard.
    expect(golfDivisionFits(both, 'aggregate', 'doubles')).toBe(false);
    expect(golfDivisionFits(both, 'aggregate', 'singles')).toBe(true);
  });

  it('names the competition and allowance a division plays', () => {
    const play = MATCH_PLAY.matchPlay!;
    expect(golfMatchCompetitionOf('singles')).toBe('singles');
    expect(golfMatchCompetitionOf('doubles')).toBe('four_ball');
    expect(golfMatchAllowanceOf(play, 'singles')).toBe(100);
    expect(golfMatchAllowanceOf(play, 'four_ball')).toBe(90);
  });
});

describe('a knockout match decided (q1409)', () => {
  it('ends 3&2 when side a wins the first three holes and halves the rest', () => {
    // Holes 1–3: a 4, b 5 → a. Holes 4–16 halved. After 16: a 3 up, 2 to play → 3&2.
    const a = [{ holes: fours(18), strokes: 0 }];
    const b = [{ holes: [5, 5, 5, ...fours(15)], strokes: 0 }];
    const decided = golfMatchDecision(COURSE, a, b, 'extra_holes', 'a');
    expect(decided.round.result).toBe('3&2');
    expect(decided.round.thru).toBe(16);
    expect(decided.winner).toBe('a');
    expect(decided.decidedBy).toBe('holes');
    expect(decided.holesWon).toEqual({ a: 3, b: 0 });
    expect(decided.extraHoles).toBe(0);
  });

  it('goes to extra holes from an all-square round, strokes as in the round', () => {
    // Side b receives 1 stroke (on SI 1, hole 1). Round: every hole 4–4 except hole 1,
    // where b's 5 nets 4 — halved; all square after 18 (AS).
    // 19th = hole 1 again (SI 1): a 4, b 5 net 4 → halved.
    // 20th = hole 2 (SI 2, no stroke): a 4, b 5 → a wins at the 20th, 2 extra holes.
    const a = [{ holes: fours(20), strokes: 0 }];
    const b = [{ holes: [5, ...fours(17), 5, 5], strokes: 1 }];
    const decided = golfMatchDecision(COURSE, a, b, 'extra_holes', 'b');
    expect(decided.round.result).toBe('AS');
    expect(decided.extraHoles).toBe(2);
    expect(decided.winner).toBe('a');
    expect(decided.decidedBy).toBe('extra_holes');
    expect(decided.holesWon).toEqual({ a: 1, b: 0 });
  });

  it('waits while an extra hole is not entered', () => {
    const a = [{ holes: fours(18), strokes: 0 }];
    const b = [{ holes: fours(18), strokes: 0 }];
    const decided = golfMatchDecision(COURSE, a, b, 'extra_holes', 'a');
    expect(decided.round.result).toBe('AS');
    expect(decided.winner).toBeNull();
    expect(decided.decidedBy).toBeNull();
  });

  it('hands an all-square match to the better seed under `higher_seed`', () => {
    const a = [{ holes: fours(18), strokes: 0 }];
    const b = [{ holes: fours(18), strokes: 0 }];
    const decided = golfMatchDecision(COURSE, a, b, 'higher_seed', 'b');
    expect(decided.winner).toBe('b');
    expect(decided.decidedBy).toBe('seed');
    expect(decided.holesWon).toEqual({ a: 0, b: 0 });
  });

  it('counts the better ball of four-ball partners', () => {
    // a1 makes 5s, a2 makes 4s → side a scores 4. b1 and b2 make 5s on holes 1–10 → b scores 5.
    // a wins holes 1–10: after 10, 10 up with 8 to play → 10&8.
    const a = [
      { holes: Array.from({ length: 18 }, () => 5), strokes: 0 },
      { holes: fours(18), strokes: 0 },
    ];
    const b = [
      { holes: [...Array.from({ length: 10 }, () => 5), ...fours(8)], strokes: 0 },
      { holes: [...Array.from({ length: 10 }, () => 5), ...fours(8)], strokes: 0 },
    ];
    const decided = golfMatchDecision(COURSE, a, b, 'extra_holes', 'a');
    expect(decided.round.result).toBe('10&8');
    expect(decided.holesWon).toEqual({ a: 10, b: 0 });
  });
});

describe('the bracket’s result row (q1410)', () => {
  const rules = { holes: 18 as const, matchPlay: MATCH_PLAY.matchPlay! };

  it('derives the winner from the holes won', () => {
    expect(
      golfMatchReportVerdict(rules, { outcome: 'played', games: [{ a: 3, b: 0 }], winner: null }),
    ).toEqual({ ok: true, winner: 'a' });
    expect(
      golfMatchReportVerdict(rules, { outcome: 'played', games: [{ a: 1, b: 4 }], winner: 'a' }),
    ).toEqual({ ok: false, problem: 'winner_mismatch' });
  });

  it('refuses a level played match under extra holes, and needs a winner under the seed rule', () => {
    expect(
      golfMatchReportVerdict(rules, { outcome: 'played', games: [{ a: 2, b: 2 }], winner: 'a' }),
    ).toEqual({ ok: false, problem: 'game_tied' });
    const seeded = {
      holes: 18 as const,
      matchPlay: { ...rules.matchPlay, halvedMatch: 'higher_seed' as const },
    };
    expect(
      golfMatchReportVerdict(seeded, { outcome: 'played', games: [{ a: 2, b: 2 }], winner: null }),
    ).toEqual({ ok: false, problem: 'winner_required' });
    expect(
      golfMatchReportVerdict(seeded, { outcome: 'played', games: [{ a: 2, b: 2 }], winner: 'b' }),
    ).toEqual({ ok: true, winner: 'b' });
  });

  it('refuses more than one row and more holes than two rounds', () => {
    expect(
      golfMatchReportVerdict(rules, {
        outcome: 'played',
        games: [
          { a: 3, b: 0 },
          { a: 1, b: 0 },
        ],
        winner: null,
      }),
    ).toEqual({ ok: false, problem: 'games_after_decided' });
    expect(
      golfMatchReportVerdict(rules, { outcome: 'played', games: [{ a: 20, b: 17 }], winner: null }),
    ).toEqual({ ok: false, problem: 'game_over_target' });
  });

  it('validates a golf report through `validateMatchReport` only with match play', () => {
    expect(
      validateMatchReport(MATCH_PLAY, { outcome: 'played', games: [{ a: 5, b: 2 }], winner: null }),
    ).toEqual({
      ok: true,
      winner: 'a',
      outcome: 'played',
      gamesWon: { a: 1, b: 0 },
      points: { a: 5, b: 2 },
    });
    expect(
      validateMatchReport(GOLF_WHS_2024_PRESET, {
        outcome: 'played',
        games: [{ a: 5, b: 2 }],
        winner: null,
      }),
    ).toEqual({ ok: false, problem: 'not_a_match_sport' });
    expect(maxMatchRows(MATCH_PLAY)).toBe(1);
    expect(maxMatchRows(GOLF_WHS_2024_PRESET)).toBe(0);
  });

  it('parses a card of one player a side and refuses an unknown field', () => {
    const player = { handicapIndex: 12.4, source: 'GHIN', date: '2026-11-01', holes: [4, 5, null] };
    expect(
      TournamentGolfMatchCardInputSchema.safeParse({ a: [player], b: [player], version: 0 })
        .success,
    ).toBe(true);
    expect(
      TournamentGolfMatchCardInputSchema.safeParse({
        a: [{ ...player, strokes: 3 }],
        b: [player],
        version: 0,
      }).success,
    ).toBe(false);
  });
});

/** A handicap team event of two members, each bowling a three-game series (q1411). */
const SUMMED: BowlingRuleset = {
  ...BOWLING_USBC_2026_PRESET,
  bakerPlayers: 2,
  entryKinds: ['team'],
  stepladderFinalists: null,
  teamFormat: 'summed',
};

describe('a summed bowling team as a ruleset field (q1411)', () => {
  it('parses `summed`, and Baker stays the field omitted', () => {
    expect(BowlingRulesetSchema.safeParse(SUMMED).success).toBe(true);
    expect(bowlingTeamFormatOf(SUMMED)).toBe('summed');
    expect(bowlingTeamFormatOf(BOWLING_BAKER_2026_PRESET)).toBe('baker');
    expect('teamFormat' in BowlingRulesetSchema.parse(BOWLING_BAKER_2026_PRESET)).toBe(false);
    expect(BowlingRulesetSchema.safeParse({ ...SUMMED, teamFormat: 'baker' }).success).toBe(false);
  });

  it('refuses a summed format with no team division', () => {
    expect(
      BowlingRulesetSchema.safeParse({ ...BOWLING_USBC_2026_PRESET, teamFormat: 'summed' }).success,
    ).toBe(false);
  });

  it('gives a summed card every member’s series', () => {
    expect(bowlingCardSlots(SUMMED, 2)).toBe(6);
    expect(bowlingCardSlots(SUMMED, 1)).toBe(3);
    expect(bowlingCardSlots(BOWLING_BAKER_2026_PRESET, 5)).toBe(3);
    expect(bowlingMemberGames([1, 2, 3, 4, 5, null], 3, 2)).toEqual([
      [1, 2, 3],
      [4, 5, null],
    ]);
    const averages = [
      { average: 180, averageGames: 30 },
      { average: 150, averageGames: 30 },
    ];
    expect(bowlingCardProblem(SUMMED, { games: [1, 2, 3, 4, 5, 6], averages }, 2)).toBeNull();
    expect(bowlingCardProblem(SUMMED, { games: [1, 2, 3], averages }, 2)).toBe('games_mismatch');
  });

  it('ranks summed teams on members’ pins plus their summed handicaps', () => {
    // T1: member 1 200+210+190 = 600, average 180 → ⌊(220−180) × 90 %⌋ = 36;
    //     member 2 150+160+170 = 480, average 150 → ⌊70 × 0.9⌋ = 63.
    //     Per game 36 + 63 = 99; 3 team games complete → 297; scratch 1080; total 1377.
    // T2: member 1 250 × 3 = 750, average 230 (above the basis) → 0;
    //     member 2 200 + 200 + — = 400, average 200 → ⌊20 × 0.9⌋ = 18.
    //     Per game 18; 2 team games complete → 36; scratch 1150; total 1186; not complete.
    const rows = bowlingLeaderboard({
      rules: SUMMED,
      entryIds: ['t2', 't1'],
      cards: [
        {
          entryId: 't1',
          round: 1,
          games: [200, 210, 190, 150, 160, 170],
          averages: [
            { average: 180, games: 30 },
            { average: 150, games: 30 },
          ],
        },
        {
          entryId: 't2',
          round: 1,
          games: [250, 250, 250, 200, 200, null],
          averages: [
            { average: 230, games: 30 },
            { average: 200, games: 30 },
          ],
        },
      ],
    });
    expect(rows).toEqual([
      {
        entryId: 't1',
        position: 1,
        scratch: 1080,
        handicap: 297,
        total: 1377,
        gamesBowled: 3,
        handicapPerGame: 99,
      },
      {
        entryId: 't2',
        position: null,
        scratch: 1150,
        handicap: 36,
        total: 1186,
        gamesBowled: 2,
        handicapPerGame: 18,
      },
    ]);
  });
});

describe('the wire stays parseable by older apps (q1378’s rule)', () => {
  it('omits `teamFormat` from a scorecards view that does not use it', () => {
    const view = {
      divisionId: '7d2c1c1e-5a3b-4c8e-9f10-2b6a7e9d4c31',
      sport: 'bowling',
      rounds: 1,
      slots: 3,
      players: 1,
      cards: [],
    };
    expect(TournamentScorecardsViewSchema.safeParse(view).success).toBe(true);
    expect(
      TournamentScorecardsViewSchema.safeParse({ ...view, teamFormat: 'summed' }).success,
    ).toBe(true);
  });

  it('parses a tee-sheet hold view', () => {
    expect(
      TournamentVenueHoldViewSchema.safeParse({
        bookingId: '7d2c1c1e-5a3b-4c8e-9f10-2b6a7e9d4c31',
        businessId: '7d2c1c1e-5a3b-4c8e-9f10-2b6a7e9d4c31',
        venueTypeId: '7d2c1c1e-5a3b-4c8e-9f10-2b6a7e9d4c31',
        round: 1,
        start: 'tee_times',
        startsAt: '2026-12-05T15:00:00.000Z',
        endsAt: '2026-12-05T16:40:00.000Z',
        players: 40,
        status: 'requested',
        held: false,
        decidedAt: null,
        notes: null,
      }).success,
    ).toBe(true);
  });
});
