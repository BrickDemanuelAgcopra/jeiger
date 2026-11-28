/**
 * A table tennis team tie on the phone (TASK-245b · `TRN-7`, `TRN-10`; PRD §12
 * q1440–q1443): how many game boxes a rubber draws, how the boxes typed for the
 * next rubber become the API's body, and the sentences a tie is told in.
 *
 * A rubber is read like any table tennis match: an empty pair is no game, a
 * half-filled or non-numeric pair makes the whole rubber unreadable (nothing is
 * sent), and whether the games are a legal result under the frozen ruleset is
 * the API's answer (`invalid_score`).
 */

import {
  GAME_SCORE_MAX,
  TournamentRulesetSettingsSchema,
  TournamentTieRubberInputSchema,
  maxMatchRows,
  type MatchSide,
  type TournamentTieRubberInput,
  type TournamentTieView,
} from '@jeiger/contracts';

import { fill, type TournamentCopy } from './tournament-copy';

/** The most game rows one report carries (the API's `ArrayMaxSize`). */
const GAMES_MAX = 7;

export interface TieGameBoxes {
  readonly a: string;
  readonly b: string;
}

/** Game boxes a rubber draws: the frozen ruleset's longest match, or five without one. */
export function tieGameBoxes(snapshot: unknown): number {
  const parsed = TournamentRulesetSettingsSchema.safeParse(snapshot);
  return parsed.success ? Math.min(GAMES_MAX, maxMatchRows(parsed.data)) : 5;
}

const POINTS = /^\d{1,3}$/u;

/** The typed games of rubber `rubber` as the API's body; `null` when a box cannot be read. */
export function tieRubberInputOf(
  rubber: number,
  boxes: readonly TieGameBoxes[],
): TournamentTieRubberInput | null {
  const games: { a: number; b: number }[] = [];
  for (const box of boxes) {
    const a = box.a.trim();
    const b = box.b.trim();
    if (a === '' && b === '') continue;
    if (!POINTS.test(a) || !POINTS.test(b)) return null;
    if (Number(a) > GAME_SCORE_MAX || Number(b) > GAME_SCORE_MAX) return null;
    games.push({ a: Number(a), b: Number(b) });
  }
  if (games.length === 0) return null;
  const parsed = TournamentTieRubberInputSchema.safeParse({
    rubber,
    outcome: 'played',
    games,
    winner: null,
  });
  return parsed.success ? parsed.data : null;
}

/** A team's name in the tie, or the home/away word when the slot is empty. */
export function tieSideName(tie: TournamentTieView, side: MatchSide, copy: TournamentCopy): string {
  return tie.sides[side]?.displayName ?? (side === 'a' ? copy.tieSideA : copy.tieSideB);
}

/** How the tie stands: "Paddlers 2 – 1 Spinners", or who won it. */
export function tieSentence(tie: TournamentTieView, copy: TournamentCopy): string {
  const values = { wonA: tie.won.a, wonB: tie.won.b };
  return tie.winner === null
    ? fill(copy.tieStanding, {
        ...values,
        a: tieSideName(tie, 'a', copy),
        b: tieSideName(tie, 'b', copy),
      })
    : fill(copy.tieWon, { ...values, name: tieSideName(tie, tie.winner, copy) });
}

/** One rubber's line: its order, who plays, and its winner or where it stands. */
export function tieRubberLine(
  tie: TournamentTieView,
  rubber: TournamentTieView['rubbers'][number],
  copy: TournamentCopy,
): string {
  const head = fill(copy.tieRubber, { n: rubber.index + 1, a: rubber.a, b: rubber.b });
  const kind = copy.tieKind[rubber.kind];
  const tail =
    rubber.status === 'played' && rubber.winnerSide !== null
      ? fill(copy.tieRubberWon, {
          name: tieSideName(tie, rubber.winnerSide, copy),
          score: rubber.games.map((game) => `${String(game.a)}–${String(game.b)}`).join(', '),
        })
      : copy.tieStatus[rubber.status];
  return `${head} · ${kind} · ${tail}`;
}
