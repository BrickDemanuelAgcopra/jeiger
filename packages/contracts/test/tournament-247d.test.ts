/**
 * TASK-247d (`TRN-2`, `TRN-10`; PRD §12 q1377, q1415): the four-ball stroke
 * play preset — what it names, that the strict schema keeps it whole, and that
 * it plays exactly the division it was written for.
 */

import { describe, expect, it } from 'vitest';

import {
  GOLF_FOUR_BALL_STROKE_WHS_2024_PRESET,
  TournamentRulesetSettingsSchema,
  golfDivisionFits,
  golfMatchPlayProblem,
} from '../src/index.js';

describe('the four-ball stroke play preset TASK-247d seeds (q1415)', () => {
  it('parses whole: four-ball stroke play at 85 %, an aggregate of doubles sides', () => {
    const parsed = TournamentRulesetSettingsSchema.parse(GOLF_FOUR_BALL_STROKE_WHS_2024_PRESET);
    expect(parsed).toEqual(GOLF_FOUR_BALL_STROKE_WHS_2024_PRESET);
    expect(GOLF_FOUR_BALL_STROKE_WHS_2024_PRESET).toMatchObject({
      sport: 'golf',
      competitions: ['four_ball_stroke'],
      fourBallStrokeAllowancePercent: 85,
      formats: ['aggregate'],
      entryKinds: ['doubles'],
      scrambleTeamSize: null,
      scrambleAllowancePercents: [],
    });
    expect(Object.keys(GOLF_FOUR_BALL_STROKE_WHS_2024_PRESET)).not.toContain('matchPlay');
  });

  it('plays an aggregate division of doubles sides and nothing else', () => {
    expect(golfMatchPlayProblem(GOLF_FOUR_BALL_STROKE_WHS_2024_PRESET)).toBeNull();
    expect(golfDivisionFits(GOLF_FOUR_BALL_STROKE_WHS_2024_PRESET, 'aggregate', 'doubles')).toBe(
      true,
    );
    expect(golfDivisionFits(GOLF_FOUR_BALL_STROKE_WHS_2024_PRESET, 'aggregate', 'singles')).toBe(
      false,
    );
    expect(
      golfDivisionFits(GOLF_FOUR_BALL_STROKE_WHS_2024_PRESET, 'single_elimination', 'doubles'),
    ).toBe(false);
  });

  it('is refused without its allowance (the field is present exactly when the competition is)', () => {
    const { fourBallStrokeAllowancePercent: _dropped, ...withoutAllowance } =
      GOLF_FOUR_BALL_STROKE_WHS_2024_PRESET;
    expect(TournamentRulesetSettingsSchema.safeParse(withoutAllowance).success).toBe(false);
  });
});
