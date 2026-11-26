/**
 * Table tennis team ties (`TRN-3`, `TRN-10`; TASK-245, PRD §12 q1376).
 *
 * A team match ("tie") is an ordered list of individual matches ("rubbers")
 * and, under ITTF Statutes 2026 §3.7.7.5, **ends once one team has won a
 * majority of the possible rubbers** (stop on clinch). The five team systems of
 * §3.7.6 are presets of the order; the tie's state is a pure function of the
 * rubbers' winners in order, so it is recomputed, never incremented.
 *
 * **Engine only in TASK-245**: team entries (rosters, letters drawn by lot,
 * late doubles nomination) are R3's, so no division plays a tie yet (TASK-245a).
 */

import type { MatchSide } from './tournament-rulesets.js';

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
