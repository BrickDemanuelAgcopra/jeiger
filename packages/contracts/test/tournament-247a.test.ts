/**
 * TASK-247a (`TRN-10`; PRD §12 q1405, q1406): golf match play and four-ball
 * (Appendix C allowances on the difference, Rule 3.2 holes won, Rule 23.2 the
 * better ball) and the bowling team whose members bowl their own games summed.
 *
 * Every expected number is worked by hand in the comment beside it, not derived
 * from the code under test.
 */

import { describe, expect, it } from 'vitest';

import {
  BOWLING_BAKER_2026_PRESET,
  BOWLING_USBC_2026_PRESET,
  GOLF_FOUR_BALL_MATCH_PLAY_ALLOWANCE,
  GOLF_FOUR_BALL_STROKE_PLAY_ALLOWANCE,
  GOLF_SINGLES_MATCH_PLAY_ALLOWANCE,
  bowlingTeamSeries,
  golfMatchPlay,
  matchPlayStrokes,
  playingHandicap,
  type GolfCourse,
} from '../src/index.js';

/** Course Handicap = index: Slope 113, Course Rating = Par (18 par-4 holes, SI n on hole n). */
const NEUTRAL: GolfCourse = {
  name: 'Neutral Links',
  tee: 'White',
  courseRating: 72,
  slopeRating: 113,
  holes: Array.from({ length: 18 }, (_, index) => ({ par: 4, strokeIndex: index + 1 })),
};

/** Course Rating 71.4, Slope 128 (TASK-247's fixture course). */
const COURSE: GolfCourse = { ...NEUTRAL, courseRating: 71.4, slopeRating: 128 };

/** Three par-4 holes, stroke index 1, 2, 3. */
const THREE: GolfCourse = { ...NEUTRAL, holes: NEUTRAL.holes.slice(0, 3) };

const all = (strokes: number): number[] => Array.from({ length: 18 }, () => strokes);

describe('match-play allowances (Appendix C, 2024)', () => {
  it('names Appendix C’s recommended percentages', () => {
    expect(GOLF_SINGLES_MATCH_PLAY_ALLOWANCE).toBe(100);
    expect(GOLF_FOUR_BALL_MATCH_PLAY_ALLOWANCE).toBe(90);
    expect(GOLF_FOUR_BALL_STROKE_PLAY_ALLOWANCE).toBe(85);
  });

  it('gives the USGA four-ball example 0, 7, 15, 26 strokes', () => {
    // Course Handicaps 10, 18, 27, 39; differences from 10: 0, 8, 17, 29;
    // × 90 %: 0, 7.2, 15.3, 26.1 → 0, 7, 15, 26.
    expect(matchPlayStrokes([10, 18, 27, 39], NEUTRAL, 90)).toEqual([0, 7, 15, 26]);
  });

  it('applies the allowance to the unrounded difference, rounding once', () => {
    // 10.4 and 15.0: difference 4.6 × 90 % = 4.14 → 4. The pre-2024 way
    // (round each CH: 10 and 15, × 90 % = 9 and 14 (13.5 up), difference 5) gives 5.
    expect(matchPlayStrokes([10.4, 15], NEUTRAL, 90)).toEqual([0, 4]);
  });

  it('keeps the players’ order and plays the lowest off zero (singles, 100 %)', () => {
    // 20.0 and 12.4 on the neutral course: difference 7.6 → 8; 12.4 plays off 0.
    expect(matchPlayStrokes([20, 12.4], NEUTRAL, 100)).toEqual([8, 0]);
    // On the fixture course: 12.4 → 13.44602, 20.0 → 22.05487; difference 8.60885 → 9.
    expect(matchPlayStrokes([12.4, 20], COURSE, 100)).toEqual([0, 9]);
    // A plus 2.0 (−2.0) against 5.0: difference 7.0 → 7; the plus player plays off 0.
    expect(matchPlayStrokes([-2, 5], NEUTRAL, 100)).toEqual([0, 7]);
    expect(matchPlayStrokes([], NEUTRAL, 100)).toEqual([]);
  });

  it('takes four-ball stroke play at 85 % of each player’s own handicap', () => {
    // 20.0 on the neutral course: 20 × 85 % = 17.0 → 17; 14.6 × 85 % = 12.41 → 12.
    expect(playingHandicap(20, NEUTRAL, GOLF_FOUR_BALL_STROKE_PLAY_ALLOWANCE)).toBe(17);
    expect(playingHandicap(14.6, NEUTRAL, GOLF_FOUR_BALL_STROKE_PLAY_ALLOWANCE)).toBe(12);
  });
});

describe('singles match play (Rule 3.2)', () => {
  it('decides a match when the lead passes the holes left ("9&7")', () => {
    // B receives 2 strokes (SI 1 and 2 = holes 1 and 2) and makes 5 everywhere: holes 1–2
    // halved at net 4, A (4s) wins from hole 3. After hole k A is k − 2 up with 18 − k left:
    // k − 2 > 18 − k first at k = 11 → 9 up with 7 to play.
    const match = golfMatchPlay(
      NEUTRAL,
      [{ holes: all(4), strokes: 0 }],
      [{ holes: all(5), strokes: 2 }],
    );
    expect(match.holes.slice(0, 3)).toEqual(['halved', 'halved', 'a']);
    expect(match).toMatchObject({ up: 9, thru: 11, winner: 'a', result: '9&7' });
  });

  it('wins "1 up" on the last hole and halves an all-square match ("AS")', () => {
    const birdie = [...all(4).slice(0, 17), 3];
    expect(
      golfMatchPlay(NEUTRAL, [{ holes: all(4), strokes: 0 }], [{ holes: birdie, strokes: 0 }]),
    ).toMatchObject({ up: -1, thru: 18, winner: 'b', result: '1 up' });
    expect(
      golfMatchPlay(NEUTRAL, [{ holes: all(4), strokes: 0 }], [{ holes: all(4), strokes: 0 }]),
    ).toMatchObject({ up: 0, thru: 18, winner: null, result: 'AS' });
  });

  it('stops at the first hole a player has not entered', () => {
    const partial = [...all(4).slice(0, 9), ...Array.from({ length: 9 }, () => null)];
    expect(
      golfMatchPlay(NEUTRAL, [{ holes: all(3), strokes: 0 }], [{ holes: partial, strokes: 0 }]),
    ).toMatchObject({ up: 9, thru: 9, winner: null, result: null });
  });
});

describe('four-ball match play (Rule 23.2)', () => {
  it('scores the better ball, skips a pick-up and loses a hole nobody finished', () => {
    // Side A: P1 (0 strokes) [pick-up, 4, 4], P2 (1 stroke, on SI 1) [5, 6, 3].
    //   Hole 1: P1 no score, P2 5 − 1 = 4 → 4. Hole 2: min(4, 6) = 4. Hole 3: min(4, 3) = 3.
    // Side B: Q1 [4, pick-up, 4], Q2 [pick-up, pick-up, 4], no strokes.
    //   Hole 1: 4. Hole 2: nobody → conceded. Hole 3: 4.
    // Halved, A, A: 2 up after the last hole.
    const match = golfMatchPlay(
      THREE,
      [
        { holes: [0, 4, 4], strokes: 0 },
        { holes: [5, 6, 3], strokes: 1 },
      ],
      [
        { holes: [4, 0, 4], strokes: 0 },
        { holes: [0, 0, 4], strokes: 0 },
      ],
    );
    expect(match).toEqual({
      holes: ['halved', 'a', 'a'],
      up: 2,
      thru: 3,
      winner: 'a',
      result: '2 up',
    });
  });
});

describe('a summed bowling team (q1406)', () => {
  it('adds the members’ pins and their handicaps per complete team game', () => {
    // USBC preset: 90 % of 220, an average counts from 21 games.
    // m1 180 over 30 games: (220 − 180) × 90 % = 36. m2 205 over 21: 15 × 90 % = 13.5 → 13.
    // m3 150 over 10 games: no acceptable average, none assigned → 0. Per game 36 + 13 + 0 = 49.
    // Pins: 190 + 200 + 210 + 180 + 220 + 150 + 160 + 170 = 1480. m1 has bowled 2 games, so
    // 2 team games are complete: handicap 98, total 1578.
    const series = bowlingTeamSeries(BOWLING_USBC_2026_PRESET, [
      { games: [190, 200, null], average: { average: 180, games: 30 } },
      { games: [210, 180, 220], average: { average: 205, games: 21 } },
      { games: [150, 160, 170], average: { average: 150, games: 10 } },
    ]);
    expect(series).toEqual({
      scratch: 1480,
      handicapPerGame: 49,
      handicap: 98,
      total: 1578,
      gamesComplete: 2,
    });
  });

  it('carries no handicap in a scratch event, and nothing for no members', () => {
    // Baker preset is scratch: 600 + 450 pins, no handicap.
    expect(
      bowlingTeamSeries(BOWLING_BAKER_2026_PRESET, [
        { games: [200, 200, 200], average: { average: 150, games: 50 } },
        { games: [150, 150, 150], average: { average: 150, games: 50 } },
      ]),
    ).toEqual({ scratch: 1050, handicapPerGame: 0, handicap: 0, total: 1050, gamesComplete: 3 });
    expect(bowlingTeamSeries(BOWLING_USBC_2026_PRESET, [])).toEqual({
      scratch: 0,
      handicapPerGame: 0,
      handicap: 0,
      total: 0,
      gamesComplete: 0,
    });
  });
});
