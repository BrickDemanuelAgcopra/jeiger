/**
 * Rotating-partner rounds (`TRN-3`; TASK-248, PRD §12 q1399).
 *
 * The social doubles night of pickleball and tennis clubs ("round robin with
 * rotating partners", the king-of-the-court mixer): **individuals** register,
 * every round each court gets two teams of two drawn so that partners and
 * opponents change, and standings are **individual**. Distinct from Swiss
 * (q1396) and from Americano/Mexicano scoring, which nothing here models.
 *
 * Each round is generated from the rounds before it:
 * 1. **Who sits out.** Four players a court; when the courts or the count
 *    leave players over, the ones who have sat out least sit out (ties by a
 *    rotation of the registration order), so sit-outs never differ by more
 *    than one between any two players.
 * 2. **Partners** are paired with the fewest repeated partnerships any pairing
 *    of the round could have (`pairFewestRepeats`, exact), preferring the
 *    registration order otherwise.
 * 3. **Opponents**: the teams are paired into games with the fewest games in
 *    which anybody faces somebody they faced before — counted per game, not
 *    per pair of players, which keeps it one exact matching.
 *
 * **Stored since TASK-248a (q1420):** a `rotating_partners` division registers
 * individuals (`singles` entries); each game is an ordinary `tournament_matches`
 * row whose `entry_a`/`entry_b` are each team's first player, and the second
 * player of each team is a `tournament_match_partners` row of that match and
 * side — so the match machinery (report, confirm, dispute, ruling, offline
 * replay) scores a game of four unchanged, and any of the four may report.
 * The organizer generates each round (`rotatingHistoryOf` rebuilds the history
 * from the stored games and the stage's sit-outs) and standings are individual.
 */

import { z } from 'zod';

import { IdSchema } from './primitives.js';
import { pairFewestRepeats, pairKey } from './tournament-matching.js';
import { MatchSideSchema } from './tournament-rulesets.js';
import { TournamentMatchStatusSchema } from './tournament-states.js';

export interface RotatingGame {
  readonly teamA: readonly [string, string];
  readonly teamB: readonly [string, string];
}

export interface RotatingRound {
  readonly games: readonly RotatingGame[];
  readonly sitOut: readonly string[];
  /** Partnerships that repeat an earlier round's: the fewest any pairing of this round has. */
  readonly repeatedPartners: number;
}

export interface RotatingHistory {
  readonly rounds: readonly RotatingRound[];
}

/** A team's key (`a NUL b`) back to its two players. */
function membersOf(team: string): [string, string] {
  const [a = '', b = ''] = team.split('\u0000');
  return [a, b];
}

function inOrder(players: readonly string[], ids: readonly string[]): string[] {
  const wanted = new Set(ids);
  return players.filter((id) => wanted.has(id));
}

/**
 * The next round for `players` (registration order) on at most `courts`
 * courts (`null`: as many as four-somes fit).
 */
export function rotatingPartnerRound(
  players: readonly string[],
  history: RotatingHistory,
  courts: number | null = null,
): RotatingRound {
  const fit = Math.floor(players.length / 4);
  const games = courts === null ? fit : Math.min(fit, courts);
  if (games < 1) throw new RangeError('a rotating-partner round needs four players and a court');
  const round = history.rounds.length;
  const sat = new Map<string, number>(players.map((id) => [id, 0]));
  const partnered = new Set<string>();
  const faced = new Set<string>();
  for (const past of history.rounds) {
    for (const id of past.sitOut) sat.set(id, (sat.get(id) ?? 0) + 1);
    for (const game of past.games) {
      partnered.add(pairKey(...game.teamA));
      partnered.add(pairKey(...game.teamB));
      for (const a of game.teamA) for (const b of game.teamB) faced.add(pairKey(a, b));
    }
  }
  const out = players.length - games * 4;
  // Ties go to the end of the registration order, moved on by `out` places each round.
  const rotation = (index: number): number => (index + round * out) % players.length;
  const sitOut = players
    .map((id, index) => ({ id, index }))
    .toSorted(
      (x, y) =>
        (sat.get(x.id) ?? 0) - (sat.get(y.id) ?? 0) || rotation(y.index) - rotation(x.index),
    )
    .slice(0, out)
    .map((row) => row.id);
  const playing = players.filter((id) => !sitOut.includes(id));

  const partners = pairFewestRepeats(
    playing,
    (a, b) => partnered.has(pairKey(a, b)),
    (_first, rest) => rest,
  );
  const teams = partners.pairs.map(([a, b]) => `${a}\u0000${b}`);
  const opposed = pairFewestRepeats(
    teams,
    (x, y) => membersOf(x).some((a) => membersOf(y).some((b) => faced.has(pairKey(a, b)))),
    (_first, rest) => rest,
  );
  return {
    games: opposed.pairs.map(([x, y]) => ({ teamA: membersOf(x), teamB: membersOf(y) })),
    sitOut: inOrder(players, sitOut),
    repeatedPartners: partners.repeats,
  };
}

/** `rounds` rounds in a row, each generated from the ones before it. */
export function rotatingPartnerSchedule(
  players: readonly string[],
  rounds: number,
  courts: number | null = null,
): RotatingRound[] {
  const schedule: RotatingRound[] = [];
  for (let index = 0; index < rounds; index += 1) {
    schedule.push(rotatingPartnerRound(players, { rounds: schedule }, courts));
  }
  return schedule;
}

/** One scored game of a rotating-partner round. */
export interface RotatingResult {
  readonly game: RotatingGame;
  readonly pointsA: number;
  readonly pointsB: number;
  /**
   * TASK-248a: the side the accepted result names (a best-of match, a walkover
   * or a retirement can be won by the side with fewer points; `null`: nobody).
   * Absent: the side with more points won, nobody on equal points (TASK-248).
   */
  readonly winner?: 'a' | 'b' | null;
}

export interface RotatingStanding {
  readonly id: string;
  readonly rank: number;
  readonly played: number;
  readonly won: number;
  readonly pointDifference: number;
}

/**
 * Individual standings: games won, then point difference, then registration
 * order. A tied game (equal points) is a game played and won by nobody.
 */
export function rotatingStandings(
  players: readonly string[],
  results: readonly RotatingResult[],
): RotatingStanding[] {
  const rows = new Map(
    players.map((id, index) => [id, { id, index, played: 0, won: 0, pointDifference: 0 }]),
  );
  for (const result of results) {
    const sides = [
      { side: 'a', team: result.game.teamA, own: result.pointsA, other: result.pointsB },
      { side: 'b', team: result.game.teamB, own: result.pointsB, other: result.pointsA },
    ] as const;
    for (const side of sides) {
      const won = result.winner === undefined ? side.own > side.other : result.winner === side.side;
      for (const id of side.team) {
        const row = rows.get(id);
        if (row === undefined) continue;
        row.played += 1;
        if (won) row.won += 1;
        row.pointDifference += side.own - side.other;
      }
    }
  }
  return [...rows.values()]
    .toSorted((x, y) => y.won - x.won || y.pointDifference - x.pointDifference || x.index - y.index)
    .map((row, index) => ({
      id: row.id,
      rank: index + 1,
      played: row.played,
      won: row.won,
      pointDifference: row.pointDifference,
    }));
}

/*
 * ---------------------------------------------------------------------------
 * Stored divisions (TASK-248a, PRD §12 q1420–q1422)
 * ---------------------------------------------------------------------------
 */

/** The most rounds a rotating-partner division plays, and the most courts it names. */
export const ROTATING_ROUNDS_MAX = 30;
export const ROTATING_COURTS_MAX = 64;

/** The fewest individuals a rotating-partner division holds: one game of four. */
export const ROTATING_PLAYERS_MIN = 4;

/**
 * A rotating-partner division's settings (`format_settings.rotating`): how many
 * rounds it plays and on how many courts at most (`null`: as many games as
 * four-somes fit).
 */
export const RotatingSettingsSchema = z
  .object({
    rounds: z.int().min(1).max(ROTATING_ROUNDS_MAX),
    courts: z.int().min(1).max(ROTATING_COURTS_MAX).nullable(),
  })
  .strict();
export type RotatingSettings = z.infer<typeof RotatingSettingsSchema>;

/** The settings the organizer's form starts from: seven rounds (eight players meet everybody once). */
export const ROTATING_SETTINGS_DEFAULT: RotatingSettings = { rounds: 7, courts: null };

/** What a rotating-partner stage stores in `tournament_stages.settings`. */
export const RotatingStageSettingsSchema = z
  .object({
    rounds: z.int().min(1).max(ROTATING_ROUNDS_MAX),
    courts: z.int().min(1).max(ROTATING_COURTS_MAX).nullable(),
    roundsPaired: z.int().min(0),
    /** Who sat each generated round out, in registration order. */
    sitOuts: z.array(z.object({ round: z.int().min(1), entryIds: z.array(IdSchema) }).strict()),
  })
  .strict();
export type RotatingStageSettings = z.infer<typeof RotatingStageSettingsSchema>;

/** A stored game: its round and its two teams (each match entry first, then its partner). */
export interface StoredRotatingGame {
  readonly round: number;
  readonly teamA: readonly [string, string];
  readonly teamB: readonly [string, string];
}

/**
 * The history the engine reads, rebuilt from the stored games and the stage's
 * sit-outs: rounds `1…roundsPaired`, in order. A void game still counts as a
 * partnership and a meeting — it was drawn, and the promise is about draws.
 */
export function rotatingHistoryOf(
  games: readonly StoredRotatingGame[],
  sitOuts: RotatingStageSettings['sitOuts'],
  roundsPaired: number,
): RotatingHistory {
  const rounds: RotatingRound[] = [];
  for (let round = 1; round <= roundsPaired; round += 1) {
    rounds.push({
      games: games
        .filter((game) => game.round === round)
        .map((game) => ({ teamA: game.teamA, teamB: game.teamB })),
      sitOut: sitOuts.filter((row) => row.round === round).flatMap((row) => row.entryIds),
      repeatedPartners: 0,
    });
  }
  return { rounds };
}

/** The points each side scored over a match's rows (`{a, b}` per game). */
export function rotatingPointsOf(games: readonly { readonly a: number; readonly b: number }[]): {
  readonly pointsA: number;
  readonly pointsB: number;
} {
  return {
    pointsA: games.reduce((total, game) => total + game.a, 0),
    pointsB: games.reduce((total, game) => total + game.b, 0),
  };
}

/*
 * ---------------------------------------------------------------------------
 * Views
 * ---------------------------------------------------------------------------
 */

const RotatingPlayerRefSchema = z.object({ entryId: IdSchema, displayName: z.string() }).strict();

export const TournamentRotatingGameViewSchema = z
  .object({
    matchId: IdSchema,
    slot: z.int().min(0),
    teamA: z.tuple([RotatingPlayerRefSchema, RotatingPlayerRefSchema]),
    teamB: z.tuple([RotatingPlayerRefSchema, RotatingPlayerRefSchema]),
    status: TournamentMatchStatusSchema,
    /** The accepted result's side once final; `null` otherwise. */
    winnerSide: MatchSideSchema.nullable(),
    /** Each side's points over the match's rows once a result is recorded; `null` before. */
    pointsA: z.int().min(0).nullable(),
    pointsB: z.int().min(0).nullable(),
    courtLabel: z.string().nullable(),
  })
  .strict();
export type TournamentRotatingGameView = z.infer<typeof TournamentRotatingGameViewSchema>;

export const TournamentRotatingStandingRowViewSchema = z
  .object({
    entryId: IdSchema,
    displayName: z.string(),
    rank: z.int().min(1),
    played: z.int().min(0),
    won: z.int().min(0),
    pointDifference: z.int(),
    sitOuts: z.int().min(0),
    /** Withdrew: drawn into no later round; the games played still count. */
    withdrawn: z.boolean(),
  })
  .strict();
export type TournamentRotatingStandingRowView = z.infer<
  typeof TournamentRotatingStandingRowViewSchema
>;

/** `GET /tournaments/:id/divisions/:divisionId/rotating`: rounds, games and individual standings. */
export const TournamentRotatingViewSchema = z
  .object({
    divisionId: IdSchema,
    rounds: z.int().min(1),
    roundsPaired: z.int().min(0),
    courts: z.int().min(1).nullable(),
    /** Every game of the rounds so far is final or void and a round is left. */
    nextRoundReady: z.boolean(),
    /** Every round is generated and played. */
    complete: z.boolean(),
    schedule: z.array(
      z
        .object({
          round: z.int().min(1),
          games: z.array(TournamentRotatingGameViewSchema),
          sitOut: z.array(RotatingPlayerRefSchema),
        })
        .strict(),
    ),
    rows: z.array(TournamentRotatingStandingRowViewSchema),
  })
  .strict();
export type TournamentRotatingView = z.infer<typeof TournamentRotatingViewSchema>;
