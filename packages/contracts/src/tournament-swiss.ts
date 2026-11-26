/**
 * Swiss divisions (`TRN-3`; TASK-248, PRD §12 q1396–q1398).
 *
 * A Swiss division plays a set number of rounds; every round pairs entries on
 * the same score where it can, and **never pairs two entries a second time
 * while any pairing of the round without a rematch exists** (the FIDE Dutch
 * system's absolute criterion C1 with C4's look-ahead, C.04.3; start.gg's
 * score-tier matching). The organizer pairs each round once the one before is
 * final; the pairing is stored as that round's matches, the bye on the stage.
 *
 * **How it pairs (simpler than FIDE's Dutch system, q1397).**
 * 1. Rank by score (a win 1, a loss 0, a bye `byeScore`), then draw seed.
 * 2. With an odd count, the **bye** goes to the lowest-ranked entry that has
 *    not had one (every entry when all have), among those whose sitting out
 *    still lets the rest pair without a rematch — the lowest-ranked when none does.
 * 3. The top remaining entry is offered partners in order: its own score group
 *    top half against bottom half (S1 v S2: with k in the group, the entry
 *    k/2 places below first, then further down, then back up), then the lower
 *    groups in rank order (a downfloat). The first partner that keeps a
 *    rematch-free pairing of everybody left reachable is taken
 *    (`pairFewestRepeats`, an exact maximum-matching look-ahead), so the
 *    acceptance — no rematch while another pairing exists — is a property of
 *    the algorithm, not a hope.
 *
 * Not modelled (no sport here has them): draws and half points, colours
 * (FIDE C3/C.04.3 colour rules), upfloat/downfloat history, and the quality
 * criteria beyond "same score first, top half against bottom half".
 *
 * **Tie-breaks** (`SWISS_TIEBREAKS`, in the division's order): Buchholz (the
 * sum of the opponents' scores), Median-Buchholz (the same without the highest
 * and the lowest, from three opponents on) and Sonneborn-Berger (the sum of the
 * scores of the opponents beaten — with no draws, each win counts the beaten
 * opponent's score in full); a bye counts nothing towards any of them. The draw
 * seed decides last, so every rank is distinct.
 */

import { z } from 'zod';

import { IdSchema } from './primitives.js';
import { pairFewestRepeats, pairKey, freeMatchingSize } from './tournament-matching.js';

/** The tie-breaks a Swiss division may name, in any order. */
export const SWISS_TIEBREAKS = ['buchholz', 'median_buchholz', 'sonneborn_berger'] as const;
export const SwissTiebreakSchema = z.enum(SWISS_TIEBREAKS);
export type SwissTiebreak = z.infer<typeof SwissTiebreakSchema>;

/** The most rounds a Swiss division plays. */
export const SWISS_ROUNDS_MAX = 15;

/**
 * A Swiss division's settings (`format_settings.swiss`): rounds, what a bye
 * scores (1 = a win, 0 = nothing) and the tie-break order.
 */
export const SwissSettingsSchema = z
  .object({
    rounds: z.int().min(1).max(SWISS_ROUNDS_MAX),
    byeScore: z.union([z.literal(0), z.literal(1)]),
    tiebreaks: z
      .array(SwissTiebreakSchema)
      .max(SWISS_TIEBREAKS.length)
      .refine((list) => new Set(list).size === list.length, {
        message: 'a tie-break is named once',
      }),
  })
  .strict();
export type SwissSettings = z.infer<typeof SwissSettingsSchema>;

/** The settings the organizer's form starts from: Buchholz cut, Buchholz, Sonneborn-Berger. */
export const SWISS_SETTINGS_DEFAULT: SwissSettings = {
  rounds: 5,
  byeScore: 1,
  tiebreaks: ['median_buchholz', 'buchholz', 'sonneborn_berger'],
};

/** An entry as the pairing reads it; a lower `seed` ranks higher (the draw seed). */
export interface SwissPlayer {
  readonly id: string;
  readonly seed: number;
}

/** A final game of an earlier round; `winner` is the side that won. */
export interface SwissGame {
  readonly a: string;
  readonly b: string;
  readonly winner: 'a' | 'b';
}

export interface SwissHistory {
  readonly games: readonly SwissGame[];
  /** One id per bye given, in round order. */
  readonly byes: readonly string[];
}

export interface SwissPairing {
  /** Higher-ranked entry first. */
  readonly pairs: readonly (readonly [string, string])[];
  readonly bye: string | null;
  /** Pairs that meet again: 0 whenever a rematch-free pairing of the round exists. */
  readonly rematches: number;
}

/** Each entry's score: a win 1, a bye `byeScore`. */
export function swissScores(
  players: readonly { readonly id: string }[],
  history: SwissHistory,
  byeScore: number,
): Map<string, number> {
  const scores = new Map<string, number>(players.map((player) => [player.id, 0]));
  const add = (id: string, points: number): void => {
    scores.set(id, (scores.get(id) ?? 0) + points);
  };
  for (const game of history.games) add(game.winner === 'a' ? game.a : game.b, 1);
  for (const id of history.byes) add(id, byeScore);
  return scores;
}

/** Players by score, then draw seed (rank 1 first). */
function ranked(players: readonly SwissPlayer[], scores: ReadonlyMap<string, number>): string[] {
  return players
    .toSorted((x, y) => (scores.get(y.id) ?? 0) - (scores.get(x.id) ?? 0) || x.seed - y.seed)
    .map((player) => player.id);
}

/**
 * Pairs the next round of a Swiss division (see the file's comment). `players`
 * are the entries still playing (a withdrawn entry is left out); `history` is
 * every final game and every bye so far.
 */
export function pairSwissRound(input: {
  readonly players: readonly SwissPlayer[];
  readonly history: SwissHistory;
  readonly byeScore: number;
}): SwissPairing {
  const { players, history } = input;
  if (players.length < 2) throw new RangeError('a Swiss round pairs at least two entries');
  const scores = swissScores(players, history, input.byeScore);
  const met = new Set(history.games.map((game) => pairKey(game.a, game.b)));
  const repeat = (a: string, b: string): boolean => met.has(pairKey(a, b));
  let order = ranked(players, scores);

  let bye: string | null = null;
  if (order.length % 2 === 1) {
    const hadBye = new Set(history.byes);
    const lowestFirst = order.toReversed();
    const eligible = lowestFirst.filter((id) => !hadBye.has(id));
    const candidates = eligible.length > 0 ? eligible : lowestFirst;
    const half = (order.length - 1) / 2;
    let best = -1;
    for (const candidate of candidates) {
      const size = freeMatchingSize(
        order.filter((id) => id !== candidate),
        repeat,
      );
      if (size > best) {
        best = size;
        bye = candidate;
      }
      if (size === half) break;
    }
    order = order.filter((id) => id !== bye);
  }

  const preference = (first: string, rest: readonly string[]): string[] => {
    const score = scores.get(first) ?? 0;
    const group = rest.filter((id) => (scores.get(id) ?? 0) === score);
    const below = rest.filter((id) => (scores.get(id) ?? 0) !== score);
    // `first` is the group's index 0 of k = group.length + 1; its S2 partner is index k/2.
    const halfway = Math.floor((group.length + 1) / 2) - 1;
    const down = group.slice(Math.max(0, halfway));
    const up = group.slice(0, Math.max(0, halfway)).toReversed();
    return [...down, ...up, ...below];
  };
  const { pairs, repeats } = pairFewestRepeats(order, repeat, preference);
  return { pairs, bye, rematches: repeats };
}

/*
 * ---------------------------------------------------------------------------
 * Standings
 * ---------------------------------------------------------------------------
 */

export interface SwissStanding {
  readonly id: string;
  readonly rank: number;
  readonly score: number;
  readonly played: number;
  readonly won: number;
  readonly lost: number;
  readonly byes: number;
  readonly buchholz: number;
  readonly medianBuchholz: number;
  readonly sonnebornBerger: number;
  /** What separated this entry from the one ranked above it; `null` for the first. */
  readonly decidedBy: SwissDecider | null;
}

export const SWISS_DECIDERS = ['score', ...SWISS_TIEBREAKS, 'seed'] as const;
export const SwissDeciderSchema = z.enum(SWISS_DECIDERS);
export type SwissDecider = z.infer<typeof SwissDeciderSchema>;

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

interface SwissTally {
  readonly seed: number;
  readonly score: number;
  readonly buchholz: number;
  readonly medianBuchholz: number;
  readonly sonnebornBerger: number;
}

/** A row's value on one decider, higher ranking first (a lower seed ranks higher). */
function deciderValue(row: SwissTally, decider: SwissDecider): number {
  switch (decider) {
    case 'score':
      return row.score;
    case 'buchholz':
      return row.buchholz;
    case 'median_buchholz':
      return row.medianBuchholz;
    case 'sonneborn_berger':
      return row.sonnebornBerger;
    case 'seed':
      return -row.seed;
  }
}

/**
 * The standings of a Swiss division from its final games and byes, ranked by
 * score, then `tiebreaks` in order, then draw seed. Every player listed is
 * ranked, a withdrawn one included (its games still count for its opponents).
 */
export function swissStandings(input: {
  readonly players: readonly SwissPlayer[];
  readonly history: SwissHistory;
  readonly byeScore: number;
  readonly tiebreaks: readonly SwissTiebreak[];
}): SwissStanding[] {
  const { players, history } = input;
  const scores = swissScores(players, history, input.byeScore);
  const score = (id: string): number => scores.get(id) ?? 0;
  const rows = players.map((player) => {
    const own = history.games.filter((game) => game.a === player.id || game.b === player.id);
    const opponents = own.map((game) => (game.a === player.id ? game.b : game.a));
    const beaten = own
      .filter((game) => (game.winner === 'a' ? game.a : game.b) === player.id)
      .map((game) => (game.a === player.id ? game.b : game.a));
    const opponentScores = opponents.map(score).toSorted((x, y) => x - y);
    const buchholz = sum(opponentScores);
    const medianBuchholz = opponentScores.length >= 3 ? sum(opponentScores.slice(1, -1)) : buchholz;
    const byes = history.byes.filter((id) => id === player.id).length;
    return {
      id: player.id,
      seed: player.seed,
      score: score(player.id),
      played: own.length,
      won: beaten.length,
      lost: own.length - beaten.length,
      byes,
      buchholz,
      medianBuchholz,
      sonnebornBerger: sum(beaten.map(score)),
    };
  });
  const deciders: readonly SwissDecider[] = ['score', ...input.tiebreaks, 'seed'];
  const sorted = rows.toSorted((x, y) => {
    for (const decider of deciders) {
      const difference = deciderValue(y, decider) - deciderValue(x, decider);
      if (difference !== 0) return difference;
    }
    return 0;
  });
  return sorted.map((row, index) => {
    const above = sorted[index - 1];
    const decidedBy =
      above === undefined
        ? null
        : (deciders.find(
            (decider) => deciderValue(above, decider) !== deciderValue(row, decider),
          ) ?? 'seed');
    return {
      id: row.id,
      rank: index + 1,
      score: row.score,
      played: row.played,
      won: row.won,
      lost: row.lost,
      byes: row.byes,
      buchholz: row.buchholz,
      medianBuchholz: row.medianBuchholz,
      sonnebornBerger: row.sonnebornBerger,
      decidedBy,
    };
  });
}

/*
 * ---------------------------------------------------------------------------
 * Views
 * ---------------------------------------------------------------------------
 */

export const TournamentSwissStandingRowViewSchema = z
  .object({
    entryId: IdSchema,
    displayName: z.string(),
    rank: z.int().min(1),
    score: z.int().min(0),
    played: z.int().min(0),
    won: z.int().min(0),
    lost: z.int().min(0),
    byes: z.int().min(0),
    buchholz: z.int().min(0),
    medianBuchholz: z.int().min(0),
    sonnebornBerger: z.int().min(0),
    decidedBy: SwissDeciderSchema.nullable(),
    /** The entry withdrew: it is no longer paired, and its games still count for its opponents. */
    withdrawn: z.boolean(),
  })
  .strict();
export type TournamentSwissStandingRowView = z.infer<typeof TournamentSwissStandingRowViewSchema>;

/** `GET /tournaments/:id/divisions/:divisionId/swiss`: rounds, byes and standings. */
export const TournamentSwissViewSchema = z
  .object({
    divisionId: IdSchema,
    rounds: z.int().min(1),
    roundsPaired: z.int().min(0),
    byeScore: z.int().min(0).max(1),
    tiebreaks: z.array(SwissTiebreakSchema),
    /** Every paired round is final and a round is left: the organizer may pair the next. */
    nextRoundReady: z.boolean(),
    /** Every round is paired and final. */
    complete: z.boolean(),
    byes: z.array(
      z.object({ round: z.int().min(1), entryId: IdSchema, displayName: z.string() }).strict(),
    ),
    rows: z.array(TournamentSwissStandingRowViewSchema),
  })
  .strict();
export type TournamentSwissView = z.infer<typeof TournamentSwissViewSchema>;

/** What a Swiss stage stores in `tournament_stages.settings`. */
export const SwissStageSettingsSchema = z
  .object({
    rounds: z.int().min(1).max(SWISS_ROUNDS_MAX),
    byeScore: z.union([z.literal(0), z.literal(1)]),
    tiebreaks: z.array(SwissTiebreakSchema),
    roundsPaired: z.int().min(0),
    byes: z.array(z.object({ round: z.int().min(1), entryId: IdSchema }).strict()),
  })
  .strict();
export type SwissStageSettings = z.infer<typeof SwissStageSettingsSchema>;
