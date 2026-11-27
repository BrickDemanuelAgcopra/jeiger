/**
 * The course's answer to a tournament's request (TASK-247c, `TRN-6`, `RST-7`;
 * PRD §12 q1412, q1417) — the pure half, shared by the console page, the inbox
 * thread's panel, the actions and their tests.
 *
 * A tournament asks a venue to keep a round's tee times, shotgun or lanes as a
 * venue booking whose subject is the tournament. The course decides it on
 * `/businesses/:id/tournament-holds/:bookingId/accept|decline`; what the screen
 * offers is the contracts machine the API asks under its lock
 * (`canTransitionVenueBooking`), never a hand-written list.
 *
 * No `'use server'` and nothing from `lib/server`: a Client Component and a
 * test import it.
 */

import { canTransitionVenueBooking, IdSchema, type VenueBookingStatus } from '@jeiger/contracts';

import { businessPath } from '@/lib/routes';

/** The two decisions, each its own action so a button cannot be re-pointed at the other. */
export const TOURNAMENT_HOLD_DECISIONS = ['accept', 'decline'] as const;
export type TournamentHoldDecision = (typeof TOURNAMENT_HOLD_DECISIONS)[number];

/** Where a decision lands (`?done=`), read back through this closed list. */
export const TOURNAMENT_HOLD_OUTCOMES = ['accepted', 'declined'] as const;
export type TournamentHoldOutcome = (typeof TOURNAMENT_HOLD_OUTCOMES)[number];

/** The refusals the decision routes name in `details.reason`, each worded by the surface. */
export const TOURNAMENT_HOLD_REFUSALS = [
  'not_found',
  'illegal_transition',
  'unit_taken',
  'not_bookable',
] as const;
export type TournamentHoldRefusal = (typeof TOURNAMENT_HOLD_REFUSALS)[number];

/** The screens a decision is taken from: the console, or the request's inbox thread. */
export const TOURNAMENT_HOLD_ORIGINS = ['console', 'thread'] as const;
export type TournamentHoldOrigin = (typeof TOURNAMENT_HOLD_ORIGINS)[number];

const TARGET: Readonly<Record<TournamentHoldDecision, VenueBookingStatus>> = {
  accept: 'accepted',
  decline: 'declined',
};

/** The decisions the machine allows from `status` (the API asks the same table again). */
export function tournamentHoldDecisionsFor(
  status: VenueBookingStatus,
): readonly TournamentHoldDecision[] {
  return TOURNAMENT_HOLD_DECISIONS.filter((decision) =>
    canTransitionVenueBooking(status, TARGET[decision]),
  );
}

/** What a decision lands on as `?done=`. */
export function tournamentHoldOutcomeOfDecision(
  decision: TournamentHoldDecision,
): TournamentHoldOutcome {
  return decision === 'accept' ? 'accepted' : 'declined';
}

/** A `?done=` the list knows, or nothing; a stray value is not an error. */
export function tournamentHoldOutcomeOf(
  value: string | string[] | undefined,
): TournamentHoldOutcome | undefined {
  if (typeof value !== 'string') return undefined;
  return (TOURNAMENT_HOLD_OUTCOMES as readonly string[]).includes(value)
    ? (value as TournamentHoldOutcome)
    : undefined;
}

/** A refusal reason the surface words, or `undefined` for anything else (the API's own sentence). */
export function tournamentHoldRefusalOf(reason: unknown): TournamentHoldRefusal | undefined {
  return typeof reason === 'string' &&
    (TOURNAMENT_HOLD_REFUSALS as readonly string[]).includes(reason)
    ? (reason as TournamentHoldRefusal)
    : undefined;
}

/** The console's own path. */
export function tournamentHoldsPath(businessId: string): string {
  return businessPath(businessId, 'bookings/tournaments');
}

/**
 * Where a decision lands: back on the screen it was taken from, with the
 * outcome. A thread is named by its id only when that id is one; anything else
 * lands on the console, never on a path the browser chose.
 */
export function tournamentHoldLanding(
  businessId: string,
  origin: string,
  conversationId: string,
  outcome: TournamentHoldOutcome,
): string {
  const thread = origin === 'thread' && IdSchema.safeParse(conversationId).success;
  const base = thread
    ? businessPath(businessId, `inbox/${encodeURIComponent(conversationId)}`)
    : tournamentHoldsPath(businessId);
  return `${base}?done=${outcome}`;
}
