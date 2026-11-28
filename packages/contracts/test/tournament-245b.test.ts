/**
 * Table tennis team ties, wired (`TRN-3`, `TRN-10`; TASK-245b, PRD §12
 * q1440–q1443): the ruleset that offers a team division, the division's tie
 * system, the tie's result as the match reports it, and where each rubber
 * stands — against hand-worked ties and a property over every system.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  TABLE_TENNIS_ITTF_2026_PRESET,
  TEAM_TIE_RUBBERS_MAX,
  TEAM_TIE_SYSTEMS,
  TEAM_TIE_SYSTEM_KEYS,
  TableTennisRulesetSchema,
  TeamTieSettingsSchema,
  TournamentFormatSettingsSchema,
  TournamentRulesetSettingsSchema,
  TournamentTieRubberInputSchema,
  TournamentTieViewSchema,
  teamRubberStatuses,
  teamRulesOf,
  teamTieRubbersOf,
  teamTieSettingsProblem,
  teamTieState,
  validateMatchReport,
  validateTeamTieReport,
  type MatchSide,
} from '../src/index.js';

const TEAM_RULES = {
  ...TABLE_TENNIS_ITTF_2026_PRESET,
  entryKinds: ['team' as const],
  team: { rosterMin: 3, rosterMax: 5, coachesMax: 1 },
};

const played = (a: number, b: number, winner: MatchSide | null = null) => ({
  outcome: 'played' as const,
  games: [{ a, b }],
  winner,
});

describe('a table tennis ruleset that offers team ties (q1440)', () => {
  it('parses with roster bounds exactly when a team division is offered', () => {
    expect(TournamentRulesetSettingsSchema.parse(TEAM_RULES)).toEqual(TEAM_RULES);
    expect(teamRulesOf(TEAM_RULES)).toEqual({ rosterMin: 3, rosterMax: 5, coachesMax: 1 });
    // The ITTF preset offers no team division, names no bounds and still parses unchanged.
    expect(TableTennisRulesetSchema.parse(TABLE_TENNIS_ITTF_2026_PRESET)).toEqual(
      TABLE_TENNIS_ITTF_2026_PRESET,
    );
    expect(teamRulesOf(TABLE_TENNIS_ITTF_2026_PRESET)).toBeNull();
    const { team: _bounds, ...noBounds } = TEAM_RULES;
    expect(TableTennisRulesetSchema.safeParse(noBounds).success).toBe(false);
    expect(
      TableTennisRulesetSchema.safeParse({
        ...TABLE_TENNIS_ITTF_2026_PRESET,
        team: TEAM_RULES.team,
      }).success,
    ).toBe(false);
    expect(
      TableTennisRulesetSchema.safeParse({
        ...TEAM_RULES,
        team: { rosterMin: 4, rosterMax: 3, coachesMax: 0 },
      }).success,
    ).toBe(false);
  });
});

describe('a division’s tie system (q1440)', () => {
  it('names every ITTF system, and stores beside the other format settings', () => {
    expect([...TEAM_TIE_SYSTEM_KEYS].toSorted()).toEqual(Object.keys(TEAM_TIE_SYSTEMS).toSorted());
    for (const system of TEAM_TIE_SYSTEM_KEYS) {
      expect(teamTieRubbersOf(system).length).toBeLessThanOrEqual(TEAM_TIE_RUBBERS_MAX);
    }
    const settings = {
      pools: null,
      qualifiersPerPool: null,
      thirdPlace: false,
      teamTie: { system: 'swaythling', stopOnClinch: true },
    };
    expect(TournamentFormatSettingsSchema.parse(settings)).toEqual(settings);
    expect(
      TeamTieSettingsSchema.safeParse({ system: 'davis_cup', stopOnClinch: true }).success,
    ).toBe(false);
    expect(TeamTieSettingsSchema.safeParse({ system: 'corbillon' }).success).toBe(false);
  });

  it('is required of a table tennis team division and refused of every other', () => {
    const tie = { system: 'corbillon' as const, stopOnClinch: true };
    expect(
      teamTieSettingsProblem({ sport: 'table_tennis', entryKind: 'team', teamTie: tie }),
    ).toBeNull();
    expect(
      teamTieSettingsProblem({ sport: 'table_tennis', entryKind: 'team', teamTie: undefined }),
    ).toBe('team_tie_required');
    expect(
      teamTieSettingsProblem({ sport: 'table_tennis', entryKind: 'singles', teamTie: tie }),
    ).toBe('team_tie_not_allowed');
    expect(teamTieSettingsProblem({ sport: 'volleyball', entryKind: 'team', teamTie: tie })).toBe(
      'team_tie_not_allowed',
    );
    expect(
      teamTieSettingsProblem({ sport: 'volleyball', entryKind: 'team', teamTie: undefined }),
    ).toBeNull();
  });
});

describe('a tie’s result as the match reports it (q1441)', () => {
  const stop = { rubbers: 5, stopOnClinch: true };
  const all = { rubbers: 5, stopOnClinch: false };

  it('accepts a clinched tie and names its winner', () => {
    expect(validateTeamTieReport(stop, played(3, 1))).toEqual({
      ok: true,
      winner: 'a',
      outcome: 'played',
      gamesWon: { a: 3, b: 1 },
      points: { a: 3, b: 1 },
    });
    expect(validateTeamTieReport(stop, played(0, 3, 'b'))).toMatchObject({ ok: true, winner: 'b' });
  });

  it('refuses a tie not yet won, one played past the clinch, a tie and a wrong winner', () => {
    expect(validateTeamTieReport(stop, played(2, 1))).toMatchObject({
      ok: false,
      problem: 'game_not_finished',
    });
    expect(validateTeamTieReport(stop, played(4, 1))).toMatchObject({
      ok: false,
      problem: 'game_over_target',
    });
    expect(validateTeamTieReport(stop, played(3, 3))).toMatchObject({ ok: false });
    expect(validateTeamTieReport(stop, played(3, 1, 'b'))).toMatchObject({
      ok: false,
      problem: 'winner_mismatch',
    });
    expect(validateTeamTieReport(stop, { outcome: 'played', games: [], winner: null })).toEqual({
      ok: false,
      problem: 'too_few_games',
    });
    expect(
      validateTeamTieReport(stop, {
        outcome: 'played',
        games: [
          { a: 3, b: 0 },
          { a: 0, b: 0 },
        ],
        winner: null,
      }),
    ).toMatchObject({ ok: false, problem: 'games_after_decided' });
  });

  it('without the clinch rule, wants every rubber played', () => {
    expect(validateTeamTieReport(all, played(3, 1))).toMatchObject({
      ok: false,
      problem: 'game_not_finished',
    });
    expect(validateTeamTieReport(all, played(4, 1))).toMatchObject({ ok: true, winner: 'a' });
  });

  it('takes a walkover with its winner and the rubbers won before it stopped', () => {
    expect(
      validateTeamTieReport(stop, { outcome: 'walkover', games: [], winner: 'b' }),
    ).toMatchObject({ ok: true, winner: 'b', outcome: 'walkover' });
    expect(
      validateTeamTieReport(stop, { outcome: 'forfeit', games: [{ a: 1, b: 2 }], winner: null }),
    ).toEqual({ ok: false, problem: 'winner_required' });
  });

  it('is what a table tennis match reads when the division plays ties, and not otherwise', () => {
    expect(validateMatchReport(TEAM_RULES, played(3, 0), { teamTie: stop })).toMatchObject({
      ok: true,
    });
    // As an ordinary match, 3–0 is a game nobody finished.
    expect(validateMatchReport(TEAM_RULES, played(3, 0))).toMatchObject({ ok: false });
  });

  it('accepts exactly the rows a played-out tie can end on, for every system', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TEAM_TIE_SYSTEM_KEYS),
        fc.boolean(),
        fc.array(fc.constantFrom<MatchSide>('a', 'b'), { maxLength: TEAM_TIE_RUBBERS_MAX }),
        (system, stopOnClinch, picks) => {
          const rubbers = TEAM_TIE_SYSTEMS[system].length;
          // Play rubbers in order until the engine says the tie is complete.
          const results: MatchSide[] = [];
          for (const pick of picks) {
            const state = teamTieState({ rubbers, results, stopOnClinch });
            if (!state.ok || state.complete) break;
            results.push(pick);
          }
          const state = teamTieState({ rubbers, results, stopOnClinch });
          if (!state.ok) return false;
          const verdict = validateTeamTieReport(
            { rubbers, stopOnClinch },
            played(state.won.a, state.won.b),
          );
          return state.complete
            ? verdict.ok && verdict.winner === state.winner
            : !verdict.ok && verdict.problem !== 'games_after_decided';
        },
      ),
    );
  });
});

describe('where each rubber stands (q1442)', () => {
  it('marks the played, the next, those the clinch made unnecessary and the rest', () => {
    const results: MatchSide[] = ['a', 'b', 'a', 'a'];
    const state = teamTieState({ rubbers: 5, results });
    expect(teamRubberStatuses(5, results, state)).toEqual([
      'played',
      'played',
      'played',
      'played',
      'not_played',
    ]);
    const early: MatchSide[] = ['a'];
    expect(teamRubberStatuses(5, early, teamTieState({ rubbers: 5, results: early }))).toEqual([
      'played',
      'next',
      'pending',
      'pending',
      'pending',
    ]);
  });
});

describe('the tie on the wire', () => {
  it('parses a rubber input strictly and a view of a clinched tie', () => {
    const input = {
      rubber: 2,
      outcome: 'played',
      games: [
        { a: 11, b: 7 },
        { a: 11, b: 9 },
        { a: 11, b: 4 },
      ],
      winner: null,
    };
    expect(TournamentTieRubberInputSchema.parse(input)).toEqual(input);
    expect(TournamentTieRubberInputSchema.safeParse({ ...input, rubber: 9 }).success).toBe(false);
    expect(TournamentTieRubberInputSchema.safeParse({ ...input, version: 1 }).success).toBe(false);
    const id = '7d0f3c5e-3b8f-4f8e-9a51-2b3c4d5e6f70';
    const view = {
      matchId: id,
      divisionId: id,
      system: 'swaythling',
      stopOnClinch: true,
      sides: { a: { id, displayName: 'Home' }, b: null },
      rubbers: teamTieRubbersOf('swaythling').map((rubber, index) => ({
        index,
        kind: rubber.kind,
        a: rubber.a,
        b: rubber.b,
        status: index < 3 ? 'played' : 'not_played',
        outcome: index < 3 ? 'played' : null,
        games: [],
        winnerSide: index < 3 ? 'a' : null,
        recordedAt: null,
      })),
      won: { a: 3, b: 0 },
      needed: 3,
      winner: 'a',
      complete: true,
      canRecord: false,
    };
    expect(TournamentTieViewSchema.parse(view)).toEqual(view);
  });
});
