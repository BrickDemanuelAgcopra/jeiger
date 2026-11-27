/**
 * A golf match-play card on the web (TASK-247b · `TRN-10`; PRD §12
 * q1408–q1410): reading the card form into the API's body, and the words a
 * match's state is told in.
 *
 * The form names its boxes by side and position — `<side>-<p>-hole-<n>` for
 * each hole (empty = not played yet; `0` = no score returned, the hole goes to
 * the other side), and per player `<side>-<p>-index`, `-source`, `-date` (the
 * Handicap Index **as entered**, q1356). The hidden `players` (1 in singles, 2
 * in four-ball) and `holes` say how many boxes the form drew. The strict
 * contracts schema decides what is legal; the rules (players a side, holes, the
 * index's bounds) are the API's answer.
 */

import {
  GOLF_MATCH_CARD_HOLES_MAX,
  TournamentGolfMatchCardInputSchema,
  type TournamentGolfMatchCardInput,
  type TournamentGolfMatchCardView,
} from '@jeiger/contracts';

const SIDES = ['a', 'b'] as const;

function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

/** A whole number in a box, `null` when empty, `Number.NaN` when not one. */
function count(form: FormData, name: string): number | null {
  const typed = text(form, name);
  if (typed === undefined) return null;
  return /^\d+$/u.test(typed) ? Number(typed) : Number.NaN;
}

function bounded(form: FormData, name: string, max: number): number {
  const value = count(form, name);
  return value === null || !Number.isInteger(value) ? 0 : Math.min(Math.max(value, 0), max);
}

/** The name of one hole's box. */
export function golfHoleBox(side: 'a' | 'b', player: number, hole: number): string {
  return `${side}-${String(player)}-hole-${String(hole)}`;
}

export type GolfMatchCardRead =
  | { readonly ok: true; readonly input: TournamentGolfMatchCardInput }
  | { readonly ok: false; readonly paths: readonly string[] };

/**
 * The card a form describes, or the boxes that are wrong. Trailing holes no
 * player has entered are dropped, so a card is as long as the furthest hole
 * anybody played (every player's row is cut to that length).
 */
export function golfMatchCardInputOf(form: FormData): GolfMatchCardRead {
  const players = bounded(form, 'players', 2);
  const holes = bounded(form, 'holes', GOLF_MATCH_CARD_HOLES_MAX);
  const bad: string[] = [];
  const rows = SIDES.map((side) =>
    Array.from({ length: players }, (_, player) => ({
      side,
      player,
      holes: Array.from({ length: holes }, (_slot, hole) => {
        const box = golfHoleBox(side, player, hole);
        const value = count(form, box);
        if (value !== null && !Number.isInteger(value)) bad.push(box);
        return value !== null && Number.isInteger(value) ? value : null;
      }),
    })),
  );
  let played = 0;
  for (const row of rows.flat()) {
    for (const [hole, strokes] of row.holes.entries()) {
      if (strokes !== null) played = Math.max(played, hole + 1);
    }
  }
  const sideOf = (index: 0 | 1) =>
    (rows[index] ?? []).map((row) => ({
      handicapIndex: Number(text(form, `${row.side}-${String(row.player)}-index`) ?? Number.NaN),
      source: text(form, `${row.side}-${String(row.player)}-source`) ?? '',
      date: text(form, `${row.side}-${String(row.player)}-date`) ?? '',
      holes: row.holes.slice(0, played),
    }));
  const parsed = TournamentGolfMatchCardInputSchema.safeParse({
    a: sideOf(0),
    b: sideOf(1),
    version: count(form, 'version') ?? 0,
  });
  if (bad.length > 0 || !parsed.success) {
    const paths = parsed.success
      ? []
      : parsed.error.issues.map((issue) => {
          const [side, player, leaf, hole] = issue.path;
          if (leaf === 'holes') return `${String(side)}-${String(player)}-hole-${String(hole)}`;
          if (typeof leaf === 'string') {
            const name = leaf === 'handicapIndex' ? 'index' : leaf;
            return `${String(side)}-${String(player)}-${name}`;
          }
          return String(side);
        });
    return { ok: false, paths: [...new Set([...bad, ...paths])] };
  }
  return { ok: true, input: parsed.data };
}

/** How many hole boxes a card form draws: the round, and one extra hole once it is all square. */
export function golfHoleBoxes(card: TournamentGolfMatchCardView): number {
  const round = card.course?.holes.length ?? 18;
  const entered = Math.max(
    0,
    ...[...card.sides.a.players, ...card.sides.b.players].map((player) => player.holes.length),
  );
  const extra =
    card.halvedMatch === 'extra_holes' && card.result === 'AS' && card.winner === null ? 1 : 0;
  return Math.min(GOLF_MATCH_CARD_HOLES_MAX, Math.max(round, entered + extra));
}

/** TASK-247b: how a match stands is worded from the contracts' reading, shared with the phone. */
export { golfMatchStateOf } from '@jeiger/contracts';
