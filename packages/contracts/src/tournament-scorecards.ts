/**
 * Scorecards, start lists, leaderboards and the stepladder on the wire
 * (`TRN-3`, `TRN-10`; TASK-247, PRD §12 q1387–q1395).
 *
 * An aggregate division (golf, bowling) draws no matches: each confirmed entry
 * has one **card per round** (`tournament_scorecards`), which also carries the
 * entry's start — a tee time and starting hole, or a squad and lane pair — and
 * the handicap inputs as entered (a Handicap Index with its source and date, or
 * a bowling average with its games). Leaderboards are computed from the cards
 * on read (`golfLeaderboard`, `bowlingLeaderboard`), never stored.
 */

import { z } from 'zod';

import { IdSchema } from './primitives.js';
import {
  BOWLING_GAME_MAX,
  BowlingScoringSchema,
  StepladderGameSchema,
} from './tournament-bowling.js';
import {
  GOLF_HANDICAP_INDEX_MAX,
  GOLF_HANDICAP_INDEX_MIN,
  GOLF_HOLE_STROKES_MAX,
  GolfCompetitionSchema,
} from './tournament-golf.js';

/** The sports whose divisions are aggregate leaderboards rather than matches. */
export const AGGREGATE_SPORTS = ['golf', 'bowling'] as const;
export type AggregateSport = (typeof AGGREGATE_SPORTS)[number];

export function isAggregateSport(sport: string): sport is AggregateSport {
  return (AGGREGATE_SPORTS as readonly string[]).includes(sport);
}

/** The most scores one bowling card holds: a summed team of 5 members × 12 games (q1411). */
export const BOWLING_CARD_SLOTS_MAX = 60;

const IsoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u, 'a date YYYY-MM-DD');

/** One golfer's entered handicap (q1356): the index, where it came from and its date. */
export const GolfHandicapEntrySchema = z
  .object({
    handicapIndex: z.number().min(GOLF_HANDICAP_INDEX_MIN).max(GOLF_HANDICAP_INDEX_MAX),
    /** The authority that issued it (e.g. "GHIN", "NGAP"), as the player states it. */
    source: z.string().trim().min(1).max(80),
    date: IsoDateSchema,
  })
  .strict();
export type GolfHandicapEntry = z.infer<typeof GolfHandicapEntrySchema>;

/** One bowler's entered average (Rule 319a): `null` when they have none. */
export const BowlingAverageEntrySchema = z
  .object({
    average: z.int().min(0).max(BOWLING_GAME_MAX).nullable(),
    averageGames: z.int().min(0).max(5000),
  })
  .strict();
export type BowlingAverageEntry = z.infer<typeof BowlingAverageEntrySchema>;

/**
 * `PUT /tournaments/:id/divisions/:divisionId/scorecards/:entryId/rounds/:round`:
 * the whole card as it now stands (holes or games not played yet are `null`),
 * with the handicap inputs of every player on the entry. `version` is the
 * card's version as read (0 for a card nobody has recorded yet): a stale write
 * is refused, so two scorers never overwrite each other unseen.
 */
export const TournamentScorecardInputSchema = z.discriminatedUnion('sport', [
  z
    .object({
      sport: z.literal('golf'),
      scores: z.array(z.int().min(0).max(GOLF_HOLE_STROKES_MAX).nullable()).max(18),
      players: z.array(GolfHandicapEntrySchema).min(1).max(4),
      version: z.int().min(0),
    })
    .strict(),
  z
    .object({
      sport: z.literal('bowling'),
      // TASK-247b (q1411): a summed team's card is every member's series (5 × 12 at most).
      scores: z.array(z.int().min(0).max(BOWLING_GAME_MAX).nullable()).max(BOWLING_CARD_SLOTS_MAX),
      players: z.array(BowlingAverageEntrySchema).min(1).max(5),
      version: z.int().min(0),
    })
    .strict(),
]);
export type TournamentScorecardInput = z.infer<typeof TournamentScorecardInputSchema>;

/** What a card stores in `handicaps` (jsonb), per sport. */
export const ScorecardHandicapsSchema = z.union([
  z.array(GolfHandicapEntrySchema).max(4),
  z.array(BowlingAverageEntrySchema).max(5),
]);

export const TournamentScorecardViewSchema = z
  .object({
    /** `null` for a card nobody has recorded or placed yet (its version is 0). */
    id: IdSchema.nullable(),
    entryId: IdSchema,
    displayName: z.string(),
    round: z.int().min(1),
    /** A tee time or a squad's start; `null` before the start list. */
    startsAt: z.string().nullable(),
    startHole: z.int().nullable(),
    group: z.int().nullable(),
    squad: z.int().nullable(),
    lane: z.int().nullable(),
    /** Golf holes or bowling games, `null` where nothing is entered yet. */
    scores: z.array(z.int().nullable()),
    golfPlayers: z.array(GolfHandicapEntrySchema),
    bowlingPlayers: z.array(BowlingAverageEntrySchema),
    version: z.int(),
    recordedAt: z.string().nullable(),
    /** Whether the viewer may write this card (staff, or a player of the entry). */
    canRecord: z.boolean(),
  })
  .strict();
export type TournamentScorecardView = z.infer<typeof TournamentScorecardViewSchema>;

export const TournamentScorecardsViewSchema = z
  .object({
    divisionId: IdSchema,
    sport: z.enum(AGGREGATE_SPORTS),
    rounds: z.int().min(1),
    /** Holes per golf card, or games per bowling round. */
    slots: z.int().min(1),
    /** Players on one card (1, or the scramble / Baker team size). */
    players: z.int().min(1),
    cards: z.array(TournamentScorecardViewSchema),
    /**
     * TASK-247b (q1411): `summed` when each member bowls a series of `slots`
     * games, so a card holds `slots × players` scores, member by member.
     * Omitted otherwise, so an app built before it still parses the view.
     */
    teamFormat: z.literal('summed').optional(),
    /**
     * TASK-247c (q1415): `true` when each card is a four-ball side's — every
     * partner's `slots` holes, partner by partner. Omitted otherwise, so an app
     * built before it still parses the view.
     */
    fourBall: z.literal(true).optional(),
  })
  .strict();
export type TournamentScorecardsView = z.infer<typeof TournamentScorecardsViewSchema>;

/**
 * `POST /tournaments/:id/divisions/:divisionId/rounds/:round/start-list`
 * (q1389, q1393): tee times off one tee or two, a shotgun, or bowling squads on
 * lane pairs. Entries are placed in draw-seed order.
 */
export const TournamentStartListInputSchema = z.discriminatedUnion('start', [
  z
    .object({
      start: z.literal('tee_times'),
      firstTeeAt: z.iso.datetime({ offset: true }),
      /** Absent: the ruleset's `teeIntervalMinutes`. */
      intervalMinutes: z.int().min(4).max(30).optional(),
      tees: z.union([z.tuple([z.literal(1)]), z.tuple([z.literal(1), z.literal(10)])]),
    })
    .strict(),
  z
    .object({
      start: z.literal('shotgun'),
      at: z.iso.datetime({ offset: true }),
      groupsPerHole: z.union([z.literal(1), z.literal(2)]),
    })
    .strict(),
  z
    .object({
      start: z.literal('lanes'),
      firstSquadAt: z.iso.datetime({ offset: true }),
      squadMinutes: z.int().min(30).max(480),
      firstLane: z.int().min(1).max(199),
      pairs: z.int().min(1).max(60),
    })
    .strict(),
]);
export type TournamentStartListInput = z.infer<typeof TournamentStartListInputSchema>;

/** `PUT /tournaments/:id/divisions/:divisionId/course` answers the course with its par. */
export const TournamentGolfCourseViewSchema = z
  .object({
    name: z.string(),
    tee: z.string(),
    courseRating: z.number(),
    slopeRating: z.int(),
    par: z.int(),
    holes: z.array(z.object({ par: z.int(), strokeIndex: z.int() }).strict()),
  })
  .strict();
export type TournamentGolfCourseView = z.infer<typeof TournamentGolfCourseViewSchema>;

const GolfRoundLineViewSchema = z
  .object({
    round: z.int(),
    thru: z.int(),
    gross: z.int().nullable(),
    playingHandicap: z.int(),
    value: z.int().nullable(),
  })
  .strict();

export const GolfLeaderboardRowViewSchema = z
  .object({
    entryId: IdSchema,
    displayName: z.string(),
    position: z.int().nullable(),
    total: z.int().nullable(),
    toPar: z.int().nullable(),
    rounds: z.array(GolfRoundLineViewSchema),
    countback: z.int().nullable(),
  })
  .strict();
export type GolfLeaderboardRowView = z.infer<typeof GolfLeaderboardRowViewSchema>;

export const BowlingLeaderboardRowViewSchema = z
  .object({
    entryId: IdSchema,
    displayName: z.string(),
    position: z.int().nullable(),
    scratch: z.int(),
    handicap: z.int(),
    total: z.int(),
    gamesBowled: z.int(),
    handicapPerGame: z.int(),
  })
  .strict();
export type BowlingLeaderboardRowView = z.infer<typeof BowlingLeaderboardRowViewSchema>;

export const StepladderViewSchema = z
  .object({
    finalists: z.array(
      z
        .object({
          seed: z.int().min(1),
          entryId: IdSchema,
          displayName: z.string(),
          handicap: z.int(),
        })
        .strict(),
    ),
    games: z.array(
      z
        .object({
          step: z.int().min(1),
          a: z.int().min(1),
          b: z.int().min(1),
          aPins: z.int(),
          bPins: z.int(),
          winner: z.enum(['a', 'b']),
        })
        .strict(),
    ),
    next: z.object({ step: z.int(), a: z.int(), b: z.int() }).strict().nullable(),
    champion: z.int().nullable(),
    version: z.int(),
  })
  .strict();
export type StepladderView = z.infer<typeof StepladderViewSchema>;

/** `GET /tournaments/:id/divisions/:divisionId/leaderboard` (public). */
export const TournamentLeaderboardViewSchema = z
  .object({
    divisionId: IdSchema,
    sport: z.enum(AGGREGATE_SPORTS),
    golf: z
      .object({
        course: TournamentGolfCourseViewSchema.nullable(),
        competitions: z.array(
          z
            .object({
              competition: GolfCompetitionSchema,
              lowerIsBetter: z.boolean(),
              allowancePercent: z.int(),
              rows: z.array(GolfLeaderboardRowViewSchema),
            })
            .strict(),
        ),
      })
      .strict()
      .nullable(),
    bowling: z
      .object({
        scoring: BowlingScoringSchema,
        rows: z.array(BowlingLeaderboardRowViewSchema),
        stepladder: StepladderViewSchema.nullable(),
        /** TASK-247b (q1411): `summed` for a summed team division; omitted otherwise. */
        teamFormat: z.literal('summed').optional(),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type TournamentLeaderboardView = z.infer<typeof TournamentLeaderboardViewSchema>;

/** `POST …/stepladder/games`: the next step's totals (scratch pins), with `version` as read. */
export const StepladderGameInputSchema = StepladderGameSchema.extend({
  version: z.int().min(0),
}).strict();
export type StepladderGameInput = z.infer<typeof StepladderGameInputSchema>;
