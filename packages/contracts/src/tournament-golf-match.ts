/**
 * Golf match play on the wire, and a tournament's hold on a venue's tee sheet
 * (`TRN-6`, `TRN-10`, `RST-7`; TASK-247b, PRD §12 q1408–q1413).
 *
 * A golf division drawn as a match-play knockout (`single_elimination` with the
 * ruleset's `matchPlay`) plays ordinary bracket matches. The **card** of a
 * match — each side's players, their Handicap Index as entered and their gross
 * strokes per hole — is its own row (`tournament_golf_match_cards`), read and
 * written through `…/matches/:matchId/golf-card`. The bracket's result row is
 * derived from it (`golfMatchDecision`): the holes each side won, one `{a, b}`
 * row the match wire already carries, so no strict match view widens.
 *
 * A tournament's **venue hold** asks the course to keep a round's tee times (or
 * its shotgun; TASK-247c: a bowling centre its lanes) for the tournament: a venue booking whose subject is the
 * tournament (`venue_bookings.tournament_id`), decided by the venue on its
 * usual requests; once accepted, the window is a block on the tee sheet.
 */

import { z } from 'zod';

import { IdSchema } from './primitives.js';
import {
  GOLF_HOLE_STROKES_MAX,
  GolfHalvedMatchSchema,
  GolfMatchPlayCompetitionSchema,
} from './tournament-golf.js';
import {
  GolfHandicapEntrySchema,
  TournamentGolfCourseViewSchema,
} from './tournament-scorecards.js';
import { VenueBookingStatusSchema } from './venue-booking.js';

/** The most holes a match card carries: a round and as many extra holes again. */
export const GOLF_MATCH_CARD_HOLES_MAX = 36;

/** One player on a side: the handicap as entered and gross strokes per hole (`null` = not yet). */
export const GolfMatchCardPlayerInputSchema = z
  .object({
    ...GolfHandicapEntrySchema.shape,
    holes: z
      .array(z.int().min(0).max(GOLF_HOLE_STROKES_MAX).nullable())
      .max(GOLF_MATCH_CARD_HOLES_MAX),
  })
  .strict();
export type GolfMatchCardPlayerInput = z.infer<typeof GolfMatchCardPlayerInputSchema>;

/**
 * `PUT /tournaments/:id/matches/:matchId/golf-card`: the whole card as it now
 * stands — one player a side in singles, two in four-ball — and the card's
 * `version` as read (0 before anybody recorded it).
 */
export const TournamentGolfMatchCardInputSchema = z
  .object({
    a: z.array(GolfMatchCardPlayerInputSchema).min(1).max(2),
    b: z.array(GolfMatchCardPlayerInputSchema).min(1).max(2),
    version: z.int().min(0),
  })
  .strict();
export type TournamentGolfMatchCardInput = z.infer<typeof TournamentGolfMatchCardInputSchema>;

const GolfMatchCardPlayerViewSchema = z
  .object({
    ...GolfHandicapEntrySchema.shape,
    /** Strokes received in the match (Appendix C, of the difference from the lowest). */
    strokes: z.int(),
    holes: z.array(z.int().nullable()),
  })
  .strict();

const GolfMatchCardSideViewSchema = z
  .object({
    entry: z.object({ id: IdSchema, displayName: z.string() }).strict().nullable(),
    players: z.array(GolfMatchCardPlayerViewSchema),
  })
  .strict();

/** `GET …/matches/:matchId/golf-card`: the card, its hole-by-hole state and how it stands. */
export const TournamentGolfMatchCardViewSchema = z
  .object({
    matchId: IdSchema,
    divisionId: IdSchema,
    competition: GolfMatchPlayCompetitionSchema,
    allowancePercent: z.int(),
    halvedMatch: GolfHalvedMatchSchema,
    course: TournamentGolfCourseViewSchema.nullable(),
    sides: z.object({ a: GolfMatchCardSideViewSchema, b: GolfMatchCardSideViewSchema }).strict(),
    /** Each hole played until the match was decided, the round's holes first. */
    holes: z.array(z.enum(['a', 'b', 'halved'])),
    /** Holes up for side a after the round (negative: side b leads). */
    up: z.int(),
    thru: z.int(),
    extraHoles: z.int().min(0),
    holesWon: z.object({ a: z.int(), b: z.int() }).strict(),
    winner: z.enum(['a', 'b']).nullable(),
    /** "3&2", "1 up", "AS" after the round; `null` while it goes on. */
    result: z.string().nullable(),
    decidedBy: z.enum(['holes', 'extra_holes', 'seed']).nullable(),
    version: z.int().min(0),
    recordedAt: z.string().nullable(),
    /** Whether the viewer may write the card now (staff or a player, before a result is reported). */
    canRecord: z.boolean(),
  })
  .strict();
export type TournamentGolfMatchCardView = z.infer<typeof TournamentGolfMatchCardViewSchema>;

/** Which sentence a match card's state is told in, and the values it names (web and phone). */
export type GolfMatchStateKey =
  'notStarted' | 'up' | 'allSquare' | 'won' | 'wonExtra' | 'wonSeed' | 'halved';

/**
 * How a match stands, as both clients word it: not started, "{up} up through
 * {thru}", all square, won "3&2", won at the {hole}th, won on the seed rule, or
 * all square after the round waiting on extra holes. `side` is the side leading
 * (or the winner); `null` while level.
 */
export function golfMatchStateOf(card: TournamentGolfMatchCardView): {
  readonly key: GolfMatchStateKey;
  readonly side: 'a' | 'b' | null;
  readonly values: Readonly<Record<string, string | number>>;
} {
  const leading: 'a' | 'b' | null = card.winner ?? (card.up > 0 ? 'a' : card.up < 0 ? 'b' : null);
  if (card.thru === 0) return { key: 'notStarted', side: null, values: {} };
  if (card.decidedBy === 'extra_holes') {
    return {
      key: 'wonExtra',
      side: leading,
      values: { hole: (card.course?.holes.length ?? card.thru) + card.extraHoles },
    };
  }
  if (card.decidedBy === 'seed') return { key: 'wonSeed', side: leading, values: {} };
  if (card.result !== null && card.winner !== null) {
    return { key: 'won', side: leading, values: { result: card.result } };
  }
  if (card.result === 'AS') return { key: 'halved', side: null, values: {} };
  if (card.up === 0) return { key: 'allSquare', side: null, values: { thru: card.thru } };
  return { key: 'up', side: leading, values: { up: Math.abs(card.up), thru: card.thru } };
}

/*
 * ---------------------------------------------------------------------------
 * A tournament's hold on a venue's tee sheet (q1412, q1413)
 * ---------------------------------------------------------------------------
 */

/** `POST …/divisions/:divisionId/rounds/:round/venue-hold`: the course and the golf offer. */
export const TournamentVenueHoldInputSchema = z
  .object({ businessId: IdSchema, venueTypeId: IdSchema })
  .strict();
export type TournamentVenueHoldInput = z.infer<typeof TournamentVenueHoldInputSchema>;

/**
 * How a round's start occupies the venue: a golf course's tee sheet (tee
 * times or a shotgun), or — TASK-247c (q1416) — a bowling centre's lanes.
 */
export const TOURNAMENT_VENUE_HOLD_STARTS = ['tee_times', 'shotgun', 'lanes'] as const;
export type TournamentVenueHoldStart = (typeof TOURNAMENT_VENUE_HOLD_STARTS)[number];

/**
 * TASK-247c (q1416): one of a bowling round's lanes and the venue's unit it is —
 * the start list's lane `n` is the venue's `n`-th lane (`venueLanesByNumber`).
 */
export const TournamentVenueHoldLaneSchema = z
  .object({ lane: z.int().min(1), unitId: IdSchema, label: z.string() })
  .strict();
export type TournamentVenueHoldLane = z.infer<typeof TournamentVenueHoldLaneSchema>;

export const TournamentVenueHoldViewSchema = z
  .object({
    bookingId: IdSchema,
    businessId: IdSchema,
    venueTypeId: IdSchema,
    round: z.int().min(1),
    start: z.enum(TOURNAMENT_VENUE_HOLD_STARTS),
    /** The window the tee sheet is asked to keep: the first tee time to the last group off. */
    startsAt: z.string(),
    endsAt: z.string(),
    players: z.int().min(1),
    status: VenueBookingStatusSchema,
    /** Whether the window is closed on the venue's tee sheet (accepted, block written). */
    held: z.boolean(),
    decidedAt: z.string().nullable(),
    /** The venue's note with its answer. */
    notes: z.string().nullable(),
    /**
     * TASK-247c (q1416): a bowling round's lanes, each with the venue's unit —
     * **omitted** for a tee sheet's hold, so an app built before it still
     * parses every golf hold.
     */
    lanes: z.array(TournamentVenueHoldLaneSchema).optional(),
  })
  .strict();
export type TournamentVenueHoldView = z.infer<typeof TournamentVenueHoldViewSchema>;

/**
 * `GET /businesses/:businessId/tournament-holds`: a tournament's request as the
 * course reads it — what the organizer named it, the window and the players —
 * answered by `POST …/tournament-holds/:bookingId/accept|decline`.
 */
export const VenueTournamentHoldSchema = z
  .object({
    bookingId: IdSchema,
    tournamentId: IdSchema,
    label: z.string(),
    venueTypeId: IdSchema,
    start: z.enum(TOURNAMENT_VENUE_HOLD_STARTS),
    startsAt: z.string(),
    endsAt: z.string(),
    players: z.int().min(1),
    status: VenueBookingStatusSchema,
    held: z.boolean(),
    decidedAt: z.string().nullable(),
    notes: z.string().nullable(),
    /** TASK-247c (q1416): a bowling round's lanes; omitted for a tee sheet's hold. */
    lanes: z.array(TournamentVenueHoldLaneSchema).optional(),
  })
  .strict();
export type VenueTournamentHold = z.infer<typeof VenueTournamentHoldSchema>;
