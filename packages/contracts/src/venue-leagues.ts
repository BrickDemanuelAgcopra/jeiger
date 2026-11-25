/**
 * League billing — TASK-243m (`RST-6`, `RST-7`; PRD §12 q1351, ADR-181 §5).
 *
 * A league is a weekly series of bookings at one venue for a set number of
 * weeks. It is an event series (`EVT-8`) whose rule repeats **weekly** for a
 * **counted** number of times — every week is an occurrence, so every week is
 * an event with its own booking and its own facility payment (TASK-241d), and
 * nothing downstream learns what a league is.
 *
 * The organizer turns the series into a league once, with a saved card. The
 * league books each week through the offer's instant booking and charges that
 * week's facility payment **off-session** on the saved card at
 * `venue.league_charge_lead_hours` before the week starts, retried at
 * `venue.league_retry_hours` after that instant. It is a set number of weekly
 * charges, never an open-ended subscription: a week is charged once, the league
 * has as many weeks as the rule counts, and it stops after the last.
 *
 * The owner's rulings (2026-11-25):
 * - **A week nobody turns up for is still paid** by the organizer: the lanes
 *   were held for them. The charge falls before the week whatever happens.
 * - **Cancelling a league stops every later charge.** A week already paid and
 *   not yet played is refunded only under the rule every booking follows (in
 *   full before the offer's cancellation cut-off, otherwise not at all).
 * - **A failed charge leaves that week unpaid** — it never cancels the week's
 *   booking or the league.
 */

import { z } from 'zod';

import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema } from './primitives.js';
import { VENUE_HOLD_REFUSALS } from './venue-units.js';

export const VENUE_LEAGUE_STATUSES = ['active', 'cancelled', 'ended'] as const;
export const VenueLeagueStatusSchema = z.enum(VENUE_LEAGUE_STATUSES);
export type VenueLeagueStatus = z.infer<typeof VenueLeagueStatusSchema>;

/**
 * A week as the organizer reads it, derived from its booking and its payment:
 * - `scheduled` — booked, the charge not yet attempted;
 * - `unbooked` — the week's event exists but its lanes could not be booked
 *   (`bookingRefusal` says why); nothing is charged;
 * - `retrying` — a charge failed and another attempt is scheduled;
 * - `paid`, `refunded`;
 * - `unpaid` — every attempt failed: the week stands, unpaid;
 * - `cancelled` — the booking (or the league) was withdrawn before payment.
 */
export const VENUE_LEAGUE_WEEK_STATES = [
  'scheduled',
  'unbooked',
  'retrying',
  'paid',
  'refunded',
  'unpaid',
  'cancelled',
] as const;
export const VenueLeagueWeekStateSchema = z.enum(VENUE_LEAGUE_WEEK_STATES);
export type VenueLeagueWeekState = z.infer<typeof VenueLeagueWeekStateSchema>;

/**
 * Why a week could not be booked: a hold's own refusal (`VENUE_HOLD_REFUSALS`),
 * or `other` for a failure the hold did not word (logged).
 */
export const VENUE_LEAGUE_BOOKING_REFUSALS = [...VENUE_HOLD_REFUSALS, 'other'] as const;
export const VenueLeagueBookingRefusalSchema = z.enum(VENUE_LEAGUE_BOOKING_REFUSALS);
export type VenueLeagueBookingRefusal = z.infer<typeof VenueLeagueBookingRefusalSchema>;

/** Why the organizer may not turn a series into a league. */
export const VENUE_LEAGUE_REFUSALS = [
  'not_weekly',
  'no_venue',
  'not_instant',
  'not_priced',
  'no_saved_card',
  'already_league',
  'not_published',
] as const;
export const VenueLeagueRefusalSchema = z.enum(VENUE_LEAGUE_REFUSALS);
export type VenueLeagueRefusal = z.infer<typeof VenueLeagueRefusalSchema>;

/**
 * The number of weeks a series is, or `null` when it is not a league's shape:
 * `FREQ=WEEKLY`, every week (`INTERVAL` absent or 1), on one weekday at most,
 * and ended by a `COUNT` — a rule ended by `UNTIL` or by nothing is refused,
 * because a league's number of charges is fixed when it starts.
 * `maxOccurrences` is the series' stored cap (`min(COUNT, max)`).
 */
export function venueLeagueWeeksOf(rrule: string, maxOccurrences: number): number | null {
  const parts = new Map<string, string>();
  for (const part of rrule.split(';')) {
    const [key, value] = part.split('=');
    if (key !== undefined && value !== undefined) parts.set(key.toUpperCase(), value.toUpperCase());
  }
  if (parts.get('FREQ') !== 'WEEKLY') return null;
  const interval = parts.get('INTERVAL');
  if (interval !== undefined && interval !== '1') return null;
  if (parts.has('UNTIL')) return null;
  const byDay = parts.get('BYDAY');
  if (byDay !== undefined && byDay.split(',').length > 1) return null;
  const count = Number(parts.get('COUNT'));
  if (!Number.isInteger(count) || count < 2) return null;
  return Math.min(count, maxOccurrences);
}

const MS_PER_HOUR = 3_600_000;

/** When a week is first charged: `leadHours` before it starts. */
export function venueLeagueChargeAt(slotStart: Date, leadHours: number): Date {
  return new Date(slotStart.getTime() - leadHours * MS_PER_HOUR);
}

/**
 * When the next attempt at a week's charge is due, after `attemptsMade`
 * attempts: the charge instant for the first, then each retry offset from that
 * instant (never from the last attempt, so a slow run cannot push every later
 * retry back); `null` once the schedule is spent — the week is then unpaid.
 */
export function venueLeagueNextAttemptAt(
  chargeAt: Date,
  attemptsMade: number,
  retryHours: readonly number[],
): Date | null {
  if (attemptsMade <= 0) return chargeAt;
  const offset = retryHours[attemptsMade - 1];
  return offset === undefined ? null : new Date(chargeAt.getTime() + offset * MS_PER_HOUR);
}

/** The state a week reads as, from what its booking and its payment say. */
export function venueLeagueWeekState(week: {
  readonly bookingStatus: string | null;
  readonly paymentStatus: string | null;
  readonly attempts: number;
  readonly nextAttemptAt: Date | null;
  /** An attempt reached Stripe and has not settled yet. */
  readonly inFlight?: boolean;
}): VenueLeagueWeekState {
  if (week.paymentStatus === 'paid') return 'paid';
  if (week.paymentStatus === 'refunded') return 'refunded';
  if (week.bookingStatus === null) return 'unbooked';
  if (week.bookingStatus !== 'accepted' && week.bookingStatus !== 'held') return 'cancelled';
  if (week.paymentStatus === 'void') return 'cancelled';
  if (week.attempts === 0) return 'scheduled';
  return week.nextAttemptAt === null && week.inFlight !== true ? 'unpaid' : 'retrying';
}

export const VenueLeagueWeekSchema = z
  .object({
    week: z.int().min(1),
    eventId: IdSchema,
    bookingId: IdSchema.nullable(),
    startsAt: IsoDateTimeSchema,
    state: VenueLeagueWeekStateSchema,
    amountMinor: z.int().min(0).nullable(),
    chargeAt: IsoDateTimeSchema,
    attempts: z.int().min(0),
    nextAttemptAt: IsoDateTimeSchema.nullable(),
    /** Stripe's decline code (or `no_method`) of the last failed attempt. */
    lastFailure: z.string().max(80).nullable(),
    bookingRefusal: VenueLeagueBookingRefusalSchema.nullable(),
  })
  .strict();
export type VenueLeagueWeek = z.infer<typeof VenueLeagueWeekSchema>;

export const VenueLeagueSchema = z
  .object({
    id: IdSchema,
    seriesId: IdSchema,
    businessId: IdSchema,
    status: VenueLeagueStatusSchema,
    weeks: z.int().min(2),
    currency: CurrencyCodeSchema.nullable(),
    /** Every week's amount added up, paid or owed (refunded and cancelled weeks excluded). */
    totalMinor: z.int().min(0),
    paidMinor: z.int().min(0),
    createdAt: IsoDateTimeSchema,
    cancelledAt: IsoDateTimeSchema.nullable(),
    schedule: z.array(VenueLeagueWeekSchema),
  })
  .strict();
export type VenueLeague = z.infer<typeof VenueLeagueSchema>;

/** `GET /events/:id/venue-league` when no league exists: may one be started, and if not, why. */
export const VenueLeagueOfferSchema = z
  .object({
    weeks: z.int().min(2).nullable(),
    refusal: VenueLeagueRefusalSchema.nullable(),
  })
  .strict();
export type VenueLeagueOffer = z.infer<typeof VenueLeagueOfferSchema>;

export const VenueLeagueViewSchema = z
  .object({
    league: VenueLeagueSchema.nullable(),
    offer: VenueLeagueOfferSchema.nullable(),
  })
  .strict();
export type VenueLeagueView = z.infer<typeof VenueLeagueViewSchema>;
