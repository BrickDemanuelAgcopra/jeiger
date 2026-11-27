/**
 * Season circuits (`TRN-3`; TASK-248, PRD §12 q1400–q1401).
 *
 * A circuit links divisions of several tournaments (its **stops**) into one
 * season; a player earns points at each stop by where their entry finished,
 * per the circuit's **points schedule** — data the organizer writes on the
 * circuit, never code — and the table is **computed on read** from the stops'
 * final places, never stored. A circuit may name the venue league
 * (`venue_leagues`, TASK-243m) its season is played in; the link is read
 * through the restaurant module's port and changes nothing there (q1401).
 *
 * Points belong to **people**, not entries: each accepted player of an entry
 * (never a coach) scores its place, so a doubles player who changes partner
 * keeps their season. A stop whose division is not finished scores nothing yet.
 */

import { z } from 'zod';

import { IdSchema, IsoDateTimeSchema } from './primitives.js';
import type { MatchSide } from './tournament-rulesets.js';
import { TournamentFormatSchema } from './tournament-rulesets.js';
import { courtKey } from './tournament-scoring.js';
import { TournamentStatusSchema } from './tournament-states.js';

/** The most stops one circuit links, and the longest points schedule. */
export const TOURNAMENT_CIRCUIT_STOPS_MAX = 52;
export const TOURNAMENT_CIRCUIT_PLACES_MAX = 64;
export const TOURNAMENT_CIRCUIT_POINTS_MAX = 100_000;

/**
 * A points schedule: `places[0]` for first, `places[1]` for second, …; an entry
 * placed below the list, or not placed by its format (a pool knockout's
 * non-qualifiers), scores `participation`. `bestOf` counts only a player's best
 * N stops (`null`: every stop).
 */
export const TournamentCircuitPointsSchema = z
  .object({
    places: z
      .array(z.int().min(0).max(TOURNAMENT_CIRCUIT_POINTS_MAX))
      .min(1)
      .max(TOURNAMENT_CIRCUIT_PLACES_MAX),
    participation: z.int().min(0).max(TOURNAMENT_CIRCUIT_POINTS_MAX),
    bestOf: z.int().min(1).max(TOURNAMENT_CIRCUIT_STOPS_MAX).nullable(),
  })
  .strict();
export type TournamentCircuitPoints = z.infer<typeof TournamentCircuitPointsSchema>;

/** The schedule the organizer's form starts from (a common club ladder: 100, 70, 50, 40 …). */
export const TOURNAMENT_CIRCUIT_POINTS_DEFAULT: TournamentCircuitPoints = {
  places: [100, 70, 50, 50, 30, 30, 30, 30],
  participation: 10,
  bestOf: null,
};

/** The points one place scores under a schedule (1-based place; `null`: not placed). */
export function circuitPointsFor(points: TournamentCircuitPoints, place: number | null): number {
  if (place === null) return points.participation;
  return points.places[place - 1] ?? points.participation;
}

/** A final match of a single-elimination stage, as the placer reads it. */
export interface PlacedMatch {
  readonly round: number;
  readonly thirdPlace: boolean;
  readonly status: string;
  readonly entryA: string | null;
  readonly entryB: string | null;
  readonly winnerSide: MatchSide | null;
}

/** A final match's winner and loser; nobody for a void one. */
function sides(match: PlacedMatch): { winner: string | null; loser: string | null } {
  if (match.status !== 'final' || match.winnerSide === null) return { winner: null, loser: null };
  return match.winnerSide === 'a'
    ? { winner: match.entryA, loser: match.entryB }
    : { winner: match.entryB, loser: match.entryA };
}

/**
 * Finishing places of a single-elimination bracket: the champion 1, the
 * finalist 2, the losers of round `r` of `R` share place `2^(R−r) + 1` (3, 5,
 * 9 …), and a third-place match splits its pair into 3 and 4. `null` until
 * every match is final or void.
 */
export function eliminationPlaces(matches: readonly PlacedMatch[]): Map<string, number> | null {
  if (matches.length === 0) return null;
  if (!matches.every((match) => match.status === 'final' || match.status === 'void')) return null;
  const main = matches.filter((match) => !match.thirdPlace);
  const last = Math.max(...main.map((match) => match.round));
  const places = new Map<string, number>();
  for (const match of main) {
    const { winner, loser } = sides(match);
    if (loser !== null) places.set(loser, 2 ** (last - match.round) + 1);
    if (match.round === last && winner !== null) places.set(winner, 1);
  }
  for (const match of matches.filter((other) => other.thirdPlace)) {
    const { winner, loser } = sides(match);
    if (winner !== null) places.set(winner, 3);
    if (loser !== null) places.set(loser, 4);
  }
  return places;
}

/** A final match of a double-elimination stage (TASK-248a): its bracket too. */
export interface PlacedBracketMatch extends PlacedMatch {
  readonly bracket: 'winners' | 'losers' | 'grand_final' | null;
}

/**
 * TASK-248a (q1421): finishing places of a double elimination. The last grand
 * final played (the reset when it was played, else the first) gives 1 and 2;
 * with no grand final (`grandFinalReset: none`) the winners' bracket champion
 * is 1 and the losers' bracket champion 2. An entry knocked out in losers'
 * round `r` shares place `3 + (entries knocked out in later losers' rounds)` —
 * so an eight-entry draw places 1, 2, 3, 4, 5, 5, 7, 7. Without a losers'
 * bracket (two entrants) the winners' final's loser is 2. `null` until every
 * match is final or void.
 */
export function doubleEliminationPlaces(
  matches: readonly PlacedBracketMatch[],
): Map<string, number> | null {
  if (matches.length === 0) return null;
  if (!matches.every((match) => match.status === 'final' || match.status === 'void')) return null;
  const places = new Map<string, number>();
  const losers = matches.filter((match) => match.bracket === 'losers');
  const lastLosers = Math.max(0, ...losers.map((match) => match.round));
  let knockedOutLater = 0;
  for (let round = lastLosers; round >= 1; round -= 1) {
    const out = losers
      .filter((match) => match.round === round)
      .flatMap((match) => {
        const { loser } = sides(match);
        return loser === null ? [] : [loser];
      });
    for (const entry of out) places.set(entry, 3 + knockedOutLater);
    knockedOutLater += out.length;
  }
  const grandFinals = matches
    .filter((match) => match.bracket === 'grand_final' && match.status === 'final')
    .toSorted((x, y) => y.round - x.round);
  const decider = grandFinals[0];
  if (decider !== undefined) {
    const { winner, loser } = sides(decider);
    if (winner !== null) places.set(winner, 1);
    if (loser !== null) places.set(loser, 2);
    return places;
  }
  const winners = matches.filter((match) => match.bracket === 'winners');
  const lastWinners = Math.max(0, ...winners.map((match) => match.round));
  const winnersFinal = winners.find((match) => match.round === lastWinners);
  const losersFinal = losers.find((match) => match.round === lastLosers);
  if (winnersFinal !== undefined) {
    const { winner, loser } = sides(winnersFinal);
    if (winner !== null) places.set(winner, 1);
    if (losersFinal === undefined && loser !== null) places.set(loser, 2);
  }
  if (losersFinal !== undefined) {
    const { winner } = sides(losersFinal);
    if (winner !== null) places.set(winner, 2);
  }
  return places;
}

/** A leaderboard line as the placer reads it (TASK-248a): the engine's shared position. */
export interface PlacedLeaderboardRow {
  readonly entryId: string;
  /** 1-based, ties sharing; `null` while the entry has rounds to play. */
  readonly position: number | null;
}

/**
 * TASK-248a (q1421): finishing places of an aggregate (golf, bowling) division:
 * the leaderboard's own positions (ties share), once **every** line has one —
 * `null` while anybody has a round left or the board is empty. A bowling
 * stepladder, when the division plays one (`stepladder` given), must be
 * finished, and its placings replace the finalists' qualifying positions
 * (`placings[i]` is the seed placed `i + 1`, `finalists[seed − 1]` its entry).
 */
export function aggregatePlaces(input: {
  readonly rows: readonly PlacedLeaderboardRow[];
  readonly stepladder: {
    readonly finalists: readonly string[];
    readonly placings: readonly (number | null)[];
    readonly done: boolean;
  } | null;
}): Map<string, number> | null {
  if (input.rows.length === 0) return null;
  const places = new Map<string, number>();
  for (const row of input.rows) {
    if (row.position === null) return null;
    places.set(row.entryId, row.position);
  }
  const ladder = input.stepladder;
  if (ladder !== null) {
    if (!ladder.done) return null;
    ladder.placings.forEach((seed, index) => {
      const entry = seed === null ? undefined : ladder.finalists[seed - 1];
      if (entry !== undefined) places.set(entry, index + 1);
    });
  }
  return places;
}

/** One person's finish at one stop. */
export interface CircuitFinish {
  /** The account the points belong to (never shown on a public table). */
  readonly playerKey: string;
  readonly displayName: string;
  /** 1-based; `null`: took part, not placed by the format. */
  readonly place: number | null;
}

export interface CircuitStopFinishes {
  readonly stopId: string;
  /** `null` while the stop's division is not finished. */
  readonly finishes: readonly CircuitFinish[] | null;
}

export interface CircuitTableRow {
  readonly playerKey: string;
  readonly displayName: string;
  readonly rank: number;
  readonly points: number;
  readonly results: readonly {
    readonly stopId: string;
    readonly place: number | null;
    readonly points: number;
    readonly counted: boolean;
  }[];
}

/**
 * The season table: each player's counted points (their best `bestOf` stops),
 * ranked by points, then countback (more firsts, then more seconds …), then
 * name. Equal on everything shares a rank.
 */
export function circuitTable(
  stops: readonly CircuitStopFinishes[],
  points: TournamentCircuitPoints,
): CircuitTableRow[] {
  const players = new Map<
    string,
    { displayName: string; results: { stopId: string; place: number | null; points: number }[] }
  >();
  for (const stop of stops) {
    for (const finish of stop.finishes ?? []) {
      const row = players.get(finish.playerKey) ?? { displayName: finish.displayName, results: [] };
      row.displayName = finish.displayName;
      row.results.push({
        stopId: stop.stopId,
        place: finish.place,
        points: circuitPointsFor(points, finish.place),
      });
      players.set(finish.playerKey, row);
    }
  }
  const rows = [...players.entries()].map(([playerKey, row]) => {
    const best = row.results
      .map((result, index) => ({ index, points: result.points }))
      .toSorted((x, y) => y.points - x.points || x.index - y.index)
      .slice(0, points.bestOf ?? row.results.length);
    const counted = new Set(best.map((entry) => entry.index));
    return {
      playerKey,
      displayName: row.displayName,
      points: best.reduce((total, entry) => total + entry.points, 0),
      places: row.results
        .filter((_, index) => counted.has(index))
        .flatMap((result) => (result.place === null ? [] : [result.place])),
      results: row.results.map((result, index) => ({ ...result, counted: counted.has(index) })),
    };
  });
  const countback = (x: (typeof rows)[number], y: (typeof rows)[number]): number => {
    for (let place = 1; place <= TOURNAMENT_CIRCUIT_PLACES_MAX; place += 1) {
      const difference =
        y.places.filter((p) => p === place).length - x.places.filter((p) => p === place).length;
      if (difference !== 0) return difference;
    }
    return 0;
  };
  const sorted = rows.toSorted(
    (x, y) =>
      y.points - x.points ||
      countback(x, y) ||
      x.displayName.localeCompare(y.displayName) ||
      x.playerKey.localeCompare(y.playerKey),
  );
  let rank = 0;
  return sorted.map((row, index) => {
    const above = sorted[index - 1];
    if (above === undefined || above.points !== row.points || countback(above, row) !== 0) {
      rank = index + 1;
    }
    return {
      playerKey: row.playerKey,
      displayName: row.displayName,
      rank,
      points: row.points,
      results: row.results,
    };
  });
}

/*
 * ---------------------------------------------------------------------------
 * Wire
 * ---------------------------------------------------------------------------
 */

export const TOURNAMENT_CIRCUIT_NAME_MAX = 120;
export const TOURNAMENT_CIRCUIT_DESCRIPTION_MAX = 2000;

/** `POST /tournament-circuits` and `PATCH /tournament-circuits/:id`. */
export const TournamentCircuitInputSchema = z
  .object({
    name: z.string().trim().min(1).max(TOURNAMENT_CIRCUIT_NAME_MAX),
    description: z.string().trim().max(TOURNAMENT_CIRCUIT_DESCRIPTION_MAX).nullable(),
    points: TournamentCircuitPointsSchema,
    /** The venue league (TASK-243m) whose season this is; the organizer's own. */
    venueLeagueId: IdSchema.nullable(),
  })
  .strict();
export type TournamentCircuitInput = z.infer<typeof TournamentCircuitInputSchema>;

/** `POST /tournament-circuits/:id/stops`: one division of one of the organizer's tournaments. */
export const TournamentCircuitStopInputSchema = z
  .object({ tournamentId: IdSchema, divisionId: IdSchema })
  .strict();
export type TournamentCircuitStopInput = z.infer<typeof TournamentCircuitStopInputSchema>;

/*
 * ---------------------------------------------------------------------------
 * A stop played in a venue-league week (TASK-248b, PRD §12 q1424, q1426)
 * ---------------------------------------------------------------------------
 */

/** The highest week number a stop may name (the `smallint` column's bound). */
export const TOURNAMENT_CIRCUIT_LEAGUE_WEEK_MAX = 32_767;

/**
 * `PUT /tournament-circuits/:id/stops/:stopId/league-week`: the week of the
 * circuit's venue league the stop is played in, or `null` for none.
 */
export const TournamentCircuitStopWeekInputSchema = z
  .object({ week: z.int().min(1).max(TOURNAMENT_CIRCUIT_LEAGUE_WEEK_MAX).nullable() })
  .strict();
export type TournamentCircuitStopWeekInput = z.infer<typeof TournamentCircuitStopWeekInputSchema>;

/**
 * `GET /tournament-circuits/:id/stops/:stopId/league-week`: the courts and the
 * window the venue booked for that week, as the restaurant module answers them
 * (`VENUE_LEAGUE_FACTS.weekOf`); `booking` is `null` when the week is not
 * booked (or cannot be read here), and then the stop's matches cannot be
 * scheduled.
 */
export const TournamentCircuitLeagueWeekViewSchema = z
  .object({
    stopId: IdSchema,
    venueLeagueId: IdSchema.nullable(),
    week: z.int().min(1).max(TOURNAMENT_CIRCUIT_LEAGUE_WEEK_MAX).nullable(),
    booking: z
      .object({
        courts: z.array(z.string()),
        startsAt: IsoDateTimeSchema,
        endsAt: IsoDateTimeSchema,
      })
      .strict()
      .nullable(),
  })
  .strict();
export type TournamentCircuitLeagueWeekView = z.infer<typeof TournamentCircuitLeagueWeekViewSchema>;

/** A league week's booked courts and window, as the scheduler reads them. */
export interface LeagueWeekBooking {
  readonly week: number;
  /** The booked units' labels, compared to a match's court by `courtKey`. */
  readonly courts: readonly string[];
  /** Epoch milliseconds, half-open: a match ends at or before `endMs`. */
  readonly startMs: number;
  readonly endMs: number;
}

/** A scheduled match as the league-week check reads it. */
export interface LeagueWeekSlot {
  readonly matchId: string;
  readonly startMs: number;
  readonly minutes: number;
  readonly court: string | null;
}

export const LEAGUE_WEEK_PROBLEM_KINDS = ['league_week_court', 'league_week_window'] as const;
export type LeagueWeekProblemKind = (typeof LEAGUE_WEEK_PROBLEM_KINDS)[number];

export interface LeagueWeekProblem {
  readonly kind: LeagueWeekProblemKind;
  readonly matchId: string;
  readonly week: number;
}

/**
 * TASK-248b (q1426): what keeps these matches of a stop out of its league
 * week — a court the week did not book (`league_week_court`), or a match that
 * starts before the booked window or ends after it (`league_week_window`). A
 * match with no court yet is checked for its time only. Empty: they fit.
 */
export function leagueWeekProblems(
  slots: readonly LeagueWeekSlot[],
  booking: LeagueWeekBooking,
): LeagueWeekProblem[] {
  const courts = new Set(booking.courts.map(courtKey));
  return slots.flatMap((slot): LeagueWeekProblem[] => {
    const problems: LeagueWeekProblem[] = [];
    if (slot.court !== null && !courts.has(courtKey(slot.court))) {
      problems.push({ kind: 'league_week_court', matchId: slot.matchId, week: booking.week });
    }
    const end = slot.startMs + slot.minutes * 60_000;
    if (slot.startMs < booking.startMs || end > booking.endMs) {
      problems.push({ kind: 'league_week_window', matchId: slot.matchId, week: booking.week });
    }
    return problems;
  });
}

export const TournamentCircuitStopViewSchema = z
  .object({
    id: IdSchema,
    tournamentId: IdSchema,
    divisionId: IdSchema,
    tournamentTitle: z.string(),
    divisionName: z.string(),
    format: TournamentFormatSchema,
    startsAt: IsoDateTimeSchema,
    tournamentStatus: TournamentStatusSchema,
    /** The division is finished and its places score. */
    scored: z.boolean(),
    /**
     * TASK-248b (q1426): the circuit's venue-league week this stop is played in;
     * omitted when it names none, so an app built before it still parses the stop.
     */
    leagueWeek: z.int().min(1).max(TOURNAMENT_CIRCUIT_LEAGUE_WEEK_MAX).optional(),
  })
  .strict();
export type TournamentCircuitStopView = z.infer<typeof TournamentCircuitStopViewSchema>;

export const TournamentCircuitRowViewSchema = z
  .object({
    rank: z.int().min(1),
    displayName: z.string(),
    points: z.int().min(0),
    results: z.array(
      z
        .object({
          stopId: IdSchema,
          place: z.int().min(1).nullable(),
          points: z.int().min(0),
          counted: z.boolean(),
        })
        .strict(),
    ),
  })
  .strict();
export type TournamentCircuitRowView = z.infer<typeof TournamentCircuitRowViewSchema>;

/** `GET /tournament-circuits/:id`: the circuit, its stops and its table. */
export const TournamentCircuitViewSchema = z
  .object({
    id: IdSchema,
    name: z.string(),
    description: z.string().nullable(),
    points: TournamentCircuitPointsSchema,
    venueLeagueId: IdSchema.nullable(),
    stops: z.array(TournamentCircuitStopViewSchema),
    table: z.array(TournamentCircuitRowViewSchema),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type TournamentCircuitView = z.infer<typeof TournamentCircuitViewSchema>;

/** `GET /me/tournament-circuits`: the organizer's circuits, newest first. */
export const TournamentCircuitSummarySchema = z
  .object({
    id: IdSchema,
    name: z.string(),
    stops: z.int().min(0),
    venueLeagueId: IdSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type TournamentCircuitSummary = z.infer<typeof TournamentCircuitSummarySchema>;
