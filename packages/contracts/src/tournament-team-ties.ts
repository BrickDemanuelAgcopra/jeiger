/**
 * Table tennis team ties (`TRN-3`, `TRN-10`; TASK-245, PRD §12 q1376).
 *
 * A team match ("tie") is an ordered list of individual matches ("rubbers")
 * and, under ITTF Statutes 2026 §3.7.7.5, **ends once one team has won a
 * majority of the possible rubbers** (stop on clinch). The five team systems of
 * §3.7.6 are presets of the order; the tie's state is a pure function of the
 * rubbers' winners in order, so it is recomputed, never incremented.
 *
 * **Engine only in TASK-245**; TASK-245b (PRD §12 q1440–q1443) wires it: a
 * table tennis team division names its system in its format settings
 * (`TeamTieSettingsSchema`), each of its matches is a tie whose rubbers are
 * recorded one by one (`tournament_tie_rubbers`, append-only), and the tie's
 * result — the rubbers each team won, one `{a, b}` row — is reported through the
 * normal match path (`validateTeamTieReport`). Letters drawn by lot and the late
 * doubles nomination are TASK-245c's.
 */

import { z } from 'zod';

import type { MatchReport, MatchSide, MatchVerdict } from './tournament-rulesets.js';

/** One rubber: a singles between two letters, or a doubles between two pairs. */
export interface TeamRubber {
  readonly kind: 'singles' | 'doubles';
  /** The home team's letter (`A`, `B`, `C`) or pair (`B&C`; `pair` when named before the rubber). */
  readonly a: string;
  /** The away team's letter (`X`, `Y`, `Z`) or pair. */
  readonly b: string;
}

const singles = (a: string, b: string): TeamRubber => ({ kind: 'singles', a, b });
const doubles = (a: string, b: string): TeamRubber => ({ kind: 'doubles', a, b });

/** The ITTF Statutes 2026 §3.7.6 team systems, in playing order. */
export const TEAM_TIE_SYSTEMS = {
  /** Best of 5, New Swaythling (3 players). */
  swaythling: [
    singles('A', 'X'),
    singles('B', 'Y'),
    singles('C', 'Z'),
    singles('A', 'Y'),
    singles('B', 'X'),
  ],
  /** Best of 5, Corbillon (2–4 players): the doubles third. */
  corbillon: [
    singles('A', 'X'),
    singles('B', 'Y'),
    doubles('pair', 'pair'),
    singles('A', 'Y'),
    singles('B', 'X'),
  ],
  /** Best of 5, one doubles and four singles (3 players), commonly called the Olympic system. */
  doubles_first: [
    doubles('B&C', 'Y&Z'),
    singles('A', 'X'),
    singles('C', 'Z'),
    singles('A', 'Y'),
    singles('B', 'X'),
  ],
  /** Best of 7, six singles and one doubles (3–5 players). */
  best_of_seven: [
    singles('A', 'X'),
    singles('B', 'Y'),
    singles('C', 'Z'),
    doubles('pair', 'pair'),
    singles('A', 'Y'),
    singles('C', 'X'),
    singles('B', 'Z'),
  ],
  /** Best of 9 singles (3 players). */
  best_of_nine: [
    singles('A', 'X'),
    singles('B', 'Y'),
    singles('C', 'Z'),
    singles('B', 'X'),
    singles('A', 'Z'),
    singles('C', 'Y'),
    singles('B', 'Z'),
    singles('C', 'X'),
    singles('A', 'Y'),
  ],
} as const satisfies Readonly<Record<string, readonly TeamRubber[]>>;
export type TeamTieSystem = keyof typeof TEAM_TIE_SYSTEMS;

/** The systems' keys in a fixed order (the division form's choices). */
export const TEAM_TIE_SYSTEM_KEYS = [
  'swaythling',
  'corbillon',
  'doubles_first',
  'best_of_seven',
  'best_of_nine',
] as const satisfies readonly TeamTieSystem[];
export const TeamTieSystemSchema = z.enum(TEAM_TIE_SYSTEM_KEYS);

/** The most rubbers any system plays (best of nine). */
export const TEAM_TIE_RUBBERS_MAX = 9;

/**
 * TASK-245b (q1440): a table tennis team division's tie — the system its rubbers
 * follow, and whether the tie stops once a team has clinched it (§3.7.7.5, the
 * default). Stored in the division's `format_settings` (`teamTie`), required for
 * a table tennis team division and refused for every other.
 */
export const TeamTieSettingsSchema = z
  .object({ system: TeamTieSystemSchema, stopOnClinch: z.boolean() })
  .strict();
export type TeamTieSettings = z.infer<typeof TeamTieSettingsSchema>;

/** The rubbers a tie of this system plays, in order. */
export function teamTieRubbersOf(system: TeamTieSystem): readonly TeamRubber[] {
  return TEAM_TIE_SYSTEMS[system];
}

/** Why a division cannot carry (or must carry) a team tie, or `null` (q1440). */
export function teamTieSettingsProblem(input: {
  readonly sport: string;
  readonly entryKind: 'singles' | 'doubles' | 'team';
  readonly teamTie: TeamTieSettings | undefined;
}): 'team_tie_required' | 'team_tie_not_allowed' | null {
  const plays = input.sport === 'table_tennis' && input.entryKind === 'team';
  if (plays && input.teamTie === undefined) return 'team_tie_required';
  if (!plays && input.teamTie !== undefined) return 'team_tie_not_allowed';
  return null;
}

/**
 * Validates a tie's result as the match reports it (q1441): one row, the rubbers
 * each team won. Played: the winner holds exactly the majority when the tie
 * stops on the clinch, or every rubber was played when it does not. Not played to
 * its end (a walkover, a team that could not field its players): the winner is
 * named and the row, when sent, is the rubbers won before it stopped.
 */
export function validateTeamTieReport(
  tie: { readonly rubbers: number; readonly stopOnClinch: boolean },
  report: MatchReport,
): MatchVerdict {
  if (report.games.length > 1) return { ok: false, problem: 'games_after_decided', game: 1 };
  const row = report.games[0];
  const won = { a: row?.a ?? 0, b: row?.b ?? 0 };
  const needed = Math.floor(tie.rubbers / 2) + 1;
  if (won.a + won.b > tie.rubbers) return { ok: false, problem: 'game_over_target', game: 0 };
  if (report.outcome !== 'played') {
    if (report.winner === null) return { ok: false, problem: 'winner_required' };
    if (won.a >= needed || won.b >= needed) {
      return { ok: false, problem: 'game_over_target', game: 0 };
    }
    return { ok: true, winner: report.winner, outcome: report.outcome, gamesWon: won, points: won };
  }
  if (row === undefined) return { ok: false, problem: 'too_few_games' };
  const high = Math.max(won.a, won.b);
  if (won.a === won.b) return { ok: false, problem: 'game_tied', game: 0 };
  if (high < needed) return { ok: false, problem: 'game_not_finished', game: 0 };
  if (tie.stopOnClinch && high > needed) return { ok: false, problem: 'game_over_target', game: 0 };
  if (!tie.stopOnClinch && won.a + won.b < tie.rubbers) {
    return { ok: false, problem: 'game_not_finished', game: 0 };
  }
  const winner: MatchSide = won.a > won.b ? 'a' : 'b';
  if (report.winner !== null && report.winner !== winner) {
    return { ok: false, problem: 'winner_mismatch' };
  }
  return { ok: true, winner, outcome: 'played', gamesWon: won, points: won };
}

export type TeamTieState =
  | {
      readonly ok: true;
      readonly won: { readonly a: number; readonly b: number };
      /** Rubbers a team needs: a majority of the possible ones. */
      readonly needed: number;
      /** The team that has clinched the tie, once one has. */
      readonly winner: MatchSide | null;
      /** No rubber is left to play. */
      readonly complete: boolean;
      /** The index of the next rubber to play, or `null`. */
      readonly next: number | null;
      /** Rubbers that will not be played because the tie was clinched before them. */
      readonly unplayed: readonly number[];
    }
  | {
      readonly ok: false;
      readonly problem: 'rubber_after_clinch' | 'rubber_out_of_order' | 'too_many_rubbers';
      readonly rubber: number;
    };

/**
 * The state of a tie of `rubbers` rubbers from its results in playing order
 * (`null`: not played yet). With `stopOnClinch` (the ITTF rule, the default)
 * nothing is played once a team holds a majority and a result recorded after
 * that is refused; without it every rubber is played and the winner is still
 * the team that reached the majority.
 */
export function teamTieState(input: {
  readonly rubbers: number;
  readonly results: readonly (MatchSide | null)[];
  readonly stopOnClinch?: boolean;
}): TeamTieState {
  const { rubbers, results } = input;
  const stop = input.stopOnClinch ?? true;
  if (results.length > rubbers) {
    return { ok: false, problem: 'too_many_rubbers', rubber: rubbers };
  }
  const needed = Math.floor(rubbers / 2) + 1;
  const won = { a: 0, b: 0 };
  let winner: MatchSide | null = null;
  let played = 0;
  for (const [index, result] of results.entries()) {
    if (result === null) {
      // Rubbers are played in order: nothing may follow a gap.
      const later = results.slice(index + 1).findIndex((other) => other !== null);
      if (later !== -1) {
        return { ok: false, problem: 'rubber_out_of_order', rubber: index + 1 + later };
      }
      break;
    }
    if (winner !== null && stop)
      return { ok: false, problem: 'rubber_after_clinch', rubber: index };
    won[result] += 1;
    played = index + 1;
    if (winner === null && won[result] === needed) winner = result;
  }
  const stoppedAt = winner !== null && stop ? played : rubbers;
  const unplayed = Array.from({ length: rubbers - stoppedAt }, (_, i) => stoppedAt + i);
  const complete = played >= stoppedAt;
  return { ok: true, won, needed, winner, complete, next: complete ? null : played, unplayed };
}

/** Where one rubber stands (q1442): played, the one to play now, later, or not played at all. */
export const TEAM_RUBBER_STATUSES = ['played', 'next', 'pending', 'not_played'] as const;
export type TeamRubberStatus = (typeof TEAM_RUBBER_STATUSES)[number];

/**
 * Each rubber's status from the tie's state: `played` up to the results,
 * `next` for the one to play, `not_played` for those the clinch made
 * unnecessary, `pending` for the rest. A refused state (out of order) marks
 * the played ones only.
 */
export function teamRubberStatuses(
  rubbers: number,
  results: readonly (MatchSide | null)[],
  state: TeamTieState,
): readonly TeamRubberStatus[] {
  const unplayed = new Set(state.ok ? state.unplayed : []);
  const next = state.ok ? state.next : null;
  return Array.from({ length: rubbers }, (_, index): TeamRubberStatus => {
    if ((results[index] ?? null) !== null) return 'played';
    if (unplayed.has(index)) return 'not_played';
    return index === next ? 'next' : 'pending';
  });
}
