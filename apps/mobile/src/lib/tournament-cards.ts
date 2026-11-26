/**
 * A golf or bowling card typed on the phone (TASK-247 · `TRN-10`, PRD §12
 * q1387–q1394): the boxes as typed, read into the API's body and checked by
 * the strict contracts schema before anything is sent. An empty hole or game
 * is "not entered yet"; a Handicap Index is **entered** with its source and
 * date (JEIGER never issues one, q1356); a bowling average may be left empty.
 */

import {
  TournamentScorecardInputSchema,
  type TournamentScorecardInput,
  type TournamentScorecardView,
} from '@jeiger/contracts';

export interface CardBoxes {
  readonly scores: readonly string[];
  readonly players: readonly {
    readonly index: string;
    readonly source: string;
    readonly date: string;
    readonly average: string;
    readonly averageGames: string;
  }[];
}

function whole(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) return null;
  return /^-?\d+$/u.test(trimmed) ? Number(trimmed) : Number.NaN;
}

/** The boxes a card opens with: what it holds, or empty boxes for `slots` and `players`. */
export function boxesOf(card: TournamentScorecardView, slots: number, players: number): CardBoxes {
  const scores: string[] = [];
  for (let index = 0; index < slots; index += 1) {
    const value = card.scores[index];
    scores.push(value === null || value === undefined ? '' : String(value));
  }
  const rows: CardBoxes['players'][number][] = [];
  for (let index = 0; index < players; index += 1) {
    const golfer = card.golfPlayers[index];
    const bowler = card.bowlingPlayers[index];
    rows.push({
      index: golfer === undefined ? '' : String(golfer.handicapIndex),
      source: golfer?.source ?? '',
      date: golfer?.date ?? '',
      average: bowler?.average === null || bowler === undefined ? '' : String(bowler.average),
      averageGames: bowler === undefined ? '' : String(bowler.averageGames),
    });
  }
  return { scores, players: rows };
}

/** The card the boxes describe, or `null` when a box is not what the rules can read. */
export function cardInputOf(
  sport: 'golf' | 'bowling',
  boxes: CardBoxes,
  version: number,
): TournamentScorecardInput | null {
  const scores = boxes.scores.map(whole);
  if (scores.some((score) => score !== null && !Number.isInteger(score))) return null;
  const body =
    sport === 'golf'
      ? {
          sport,
          scores,
          players: boxes.players.map((player) => ({
            handicapIndex: player.index.trim().length === 0 ? Number.NaN : Number(player.index),
            source: player.source.trim(),
            date: player.date.trim(),
          })),
          version,
        }
      : {
          sport,
          scores,
          players: boxes.players.map((player) => ({
            average: whole(player.average),
            averageGames: whole(player.averageGames) ?? 0,
          })),
          version,
        };
  const parsed = TournamentScorecardInputSchema.safeParse(body);
  return parsed.success ? parsed.data : null;
}
