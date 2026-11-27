/**
 * A golf match-play card typed on the phone (TASK-247c · `TRN-10`; PRD §12
 * q1408–q1410, q1418): the web's reading of its card form
 * (`apps/web/src/lib/tournament-golf-match.ts`), for boxes held in state.
 *
 * Each side has one player in singles and two in four-ball; each player has a
 * Handicap Index **as entered** with its source and date (q1356) and a box per
 * hole — empty = not played yet, `0` = no score returned (the hole goes to the
 * other side). Trailing holes nobody has entered are dropped, so the card is as
 * long as the furthest hole anybody played. The strict contracts schema decides
 * what is legal before anything is sent; the API judges the rest (the players a
 * side, the index's bounds, the holes) and its refusal is worded by code.
 */

import {
  GOLF_MATCH_CARD_HOLES_MAX,
  TournamentGolfMatchCardInputSchema,
  type TournamentGolfMatchCardInput,
  type TournamentGolfMatchCardView,
} from '@jeiger/contracts';

export const GOLF_MATCH_SIDES = ['a', 'b'] as const;
export type GolfMatchSide = (typeof GOLF_MATCH_SIDES)[number];

export interface GolfMatchPlayerBoxes {
  readonly index: string;
  readonly source: string;
  readonly date: string;
  readonly holes: readonly string[];
}

export type GolfMatchBoxes = Readonly<Record<GolfMatchSide, readonly GolfMatchPlayerBoxes[]>>;

/** How many hole boxes a card draws: the round, and one extra hole once it is all square. */
export function golfMatchHoleBoxes(card: TournamentGolfMatchCardView): number {
  const round = card.course?.holes.length ?? 18;
  const entered = Math.max(
    0,
    ...[...card.sides.a.players, ...card.sides.b.players].map((player) => player.holes.length),
  );
  const extra =
    card.halvedMatch === 'extra_holes' && card.result === 'AS' && card.winner === null ? 1 : 0;
  return Math.min(GOLF_MATCH_CARD_HOLES_MAX, Math.max(round, entered + extra));
}

/** Players a side: what the card holds, else one in singles and two in four-ball. */
function playersOf(card: TournamentGolfMatchCardView, side: GolfMatchSide): number {
  const held = card.sides[side].players.length;
  if (held > 0) return held;
  return card.competition === 'four_ball' ? 2 : 1;
}

/** The boxes a card opens with: what it holds, empty boxes elsewhere. */
export function golfMatchBoxesOf(card: TournamentGolfMatchCardView): GolfMatchBoxes {
  const holes = golfMatchHoleBoxes(card);
  const sideOf = (side: GolfMatchSide): GolfMatchPlayerBoxes[] =>
    Array.from({ length: playersOf(card, side) }, (_unused, at) => {
      const player = card.sides[side].players[at];
      return {
        index: player === undefined ? '' : String(player.handicapIndex),
        source: player?.source ?? '',
        date: player?.date ?? '',
        holes: Array.from({ length: holes }, (_slot, hole) => {
          const strokes = player?.holes[hole];
          return strokes === null || strokes === undefined ? '' : String(strokes);
        }),
      };
    });
  return { a: sideOf('a'), b: sideOf('b') };
}

/** A whole number in a box, `null` when empty, `NaN` when it is not one. */
function whole(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) return null;
  return /^\d+$/u.test(trimmed) ? Number(trimmed) : Number.NaN;
}

/** The card the boxes describe, or `null` when a box is not what the rules can read. */
export function golfMatchCardInputOf(
  boxes: GolfMatchBoxes,
  version: number,
): TournamentGolfMatchCardInput | null {
  const all = [...boxes.a, ...boxes.b];
  let played = 0;
  for (const player of all) {
    for (const [hole, text] of player.holes.entries()) {
      const strokes = whole(text);
      if (strokes !== null && !Number.isInteger(strokes)) return null;
      if (strokes !== null) played = Math.max(played, hole + 1);
    }
  }
  const sideOf = (side: GolfMatchSide) =>
    boxes[side].map((player) => ({
      handicapIndex: player.index.trim().length === 0 ? Number.NaN : Number(player.index.trim()),
      source: player.source.trim(),
      date: player.date.trim(),
      holes: player.holes.slice(0, played).map(whole),
    }));
  const parsed = TournamentGolfMatchCardInputSchema.safeParse({
    a: sideOf('a'),
    b: sideOf('b'),
    version,
  });
  return parsed.success ? parsed.data : null;
}
