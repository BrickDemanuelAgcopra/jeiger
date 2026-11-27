/**
 * `VENUE_TOURNAMENT_HOLDS` — what the tournament module may ask of a golf
 * course's tee sheet (TASK-247b, PRD §12 q1412, q1413).
 *
 * A tournament asks the course to keep a round's window — its tee times, or its
 * shotgun — as a **venue booking whose subject is the tournament**
 * (`venue_bookings.tournament_id`). The course decides it on its own console,
 * as it decides an event's request; once it accepts, the window is a
 * `tournament` block on the tee sheet, so no tee time inside it is sold. The
 * port asks and withdraws, and reads what was asked: it never accepts, and
 * never writes the sheet itself (q1407: a hold on another module's resource is
 * the owner's to accept).
 *
 * Narrow on purpose: ids, instants and a label — nothing of the tournament's
 * rules, entries or people crosses it.
 *
 * TASK-247c (PRD §12 q1416): a bowling centre's **lanes** too. The start list
 * names lanes by number; lane `n` is the centre's `n`-th lane
 * (`venueLanesByNumber`), and acceptance holds those units' cells for the
 * window, as an event booking's acceptance holds its courts.
 */

import type {
  TournamentVenueHoldLane,
  TournamentVenueHoldStart,
  VenueBookingStatus,
} from '@jeiger/contracts';

export interface VenueTournamentHoldAsk {
  readonly tournamentId: string;
  /** The tournament's own name for the window (a division's round), opaque here. */
  readonly holdKey: string;
  /** What the course reads the request as ("Spring Open — Men, round 1"). */
  readonly label: string;
  readonly businessId: string;
  readonly venueTypeId: string;
  readonly start: TournamentVenueHoldStart;
  readonly startsAt: Date;
  readonly endsAt: Date;
  readonly players: number;
  readonly actorUserId: string;
  /** TASK-247c (q1416): the lanes a bowling round uses, by the centre's numbers; with `start: 'lanes'` only. */
  readonly lanes?: { readonly first: number; readonly last: number };
}

export interface VenueTournamentHoldFact {
  readonly bookingId: string;
  readonly tournamentId: string;
  readonly holdKey: string;
  readonly label: string;
  readonly businessId: string;
  readonly venueTypeId: string;
  readonly start: TournamentVenueHoldStart;
  readonly startsAt: Date;
  readonly endsAt: Date;
  readonly players: number;
  readonly status: VenueBookingStatus;
  /** Whether the window is closed on the tee sheet (accepted, block written). */
  readonly held: boolean;
  readonly decidedAt: Date | null;
  readonly notes: string | null;
  /** TASK-247c (q1416): a lanes hold's lanes and the centre's units; absent for a tee sheet's. */
  readonly lanes?: readonly TournamentVenueHoldLane[];
}

/** Why a request or a withdrawal was refused. */
export type VenueTournamentHoldRefusal =
  /** The course offers no tee sheet for that venue type (or tee sheets are absent here). */
  | 'no_tee_sheet'
  /** TASK-247c: the centre does not book that offer's units by lane, or has fewer lanes than asked. */
  | 'no_lanes'
  /** This round already has a request the course has not refused. */
  | 'already_held'
  /** No such booking of this tournament, or it can no longer be withdrawn. */
  | 'not_found'
  | 'illegal_transition';

export type VenueTournamentHoldAnswer =
  | { readonly ok: true; readonly hold: VenueTournamentHoldFact }
  | { readonly ok: false; readonly refusal: VenueTournamentHoldRefusal };

export interface VenueTournamentHoldsPort {
  /** Ask the course to keep the window; a request it then accepts or declines. */
  request(ask: VenueTournamentHoldAsk): Promise<VenueTournamentHoldAnswer>;
  /** Every request the tournament made, newest first. */
  holdsFor(tournamentId: string): Promise<VenueTournamentHoldFact[]>;
  /** Withdraw a request (or an accepted hold, reopening the sheet). */
  withdraw(
    tournamentId: string,
    bookingId: string,
    actorUserId: string,
  ): Promise<VenueTournamentHoldAnswer>;
}

export const VENUE_TOURNAMENT_HOLDS = Symbol.for('jeiger:restaurant:venue-tournament-holds');
