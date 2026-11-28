import 'server-only';

/**
 * Venue event bookings (`RST-4`, feature map §22's last row; P54).
 *
 * ## One record, two screens, and the API decides which
 *
 * The same booking is drawn in two places, because two different permissions
 * answer two different questions about it (PRD §12 q231):
 *
 * - **Bookings** (`permission.reservation.manage`) — the queue and the
 *   calendar. A Restaurant Host runs the booking book and is not on the inbox
 *   thread at all.
 * - **Inbox** (`permission.inbox.manage`) — the Venue request thread, where the
 *   organizer and the venue can actually talk.
 *
 * Every route below is the reservation one, which is why the thread page reads
 * them too and renders the card without the buttons when the viewer holds only
 * the inbox permission: the refusal is honest rather than a button that 403s.
 *
 * ## The reads carry no entitlement
 *
 * `GET …/venue-bookings` and `…/routing` are gated on the permission alone —
 * only the three *decisions* carry `@Requires('venue.book')`. So a venue whose
 * plan lapses can still see what it has already agreed to, and simply cannot
 * answer anything new. That is deliberate at the API and this file does not
 * second-guess it (PRD §12 q320).
 *
 * ## Why the window matters
 *
 * The list filter is overlap-shaped — `from` selects bookings whose slot *ends
 * after* it and `to` those whose slot *starts before* it — so every accepted
 * booking overlapping any slot on screen is in the page the calendar reads.
 * That is what lets `occupancyOf` compute the capacity view from the page
 * itself instead of a per-row request (PRD §12 q318).
 */

import {
  VenueBookingExtensionListSchema,
  VenueCalendarSchema,
  VenueQuoteSchema,
  VenueRainCheckSchema,
  VenueTournamentHoldSchema,
  VenueUnitChoicesSchema,
  type VenueBooking,
  type VenueBookingExtension,
  type VenueBookingStatus,
  type VenueCalendar,
  type VenueRouting,
  type VenueQuote,
  type VenueRainCheck,
  type VenueTournamentHold,
  type VenueUnitChoices,
} from '@jeiger/contracts';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

export interface VenueBookingPage {
  readonly items: readonly VenueBooking[];
  readonly total: number;
}

/** The API's own default, restated so a caller sees what it gets. */
const DEFAULT_LIMIT = 100;

export async function venueBookings(
  businessId: string,
  filter: {
    readonly status?: VenueBookingStatus | undefined;
    /** ISO instants. Bookings whose slot ends after `from` and starts before `to`. */
    readonly from?: string | undefined;
    readonly to?: string | undefined;
    readonly limit?: number;
    readonly offset?: number;
  } = {},
): Promise<ReadResult<VenueBookingPage>> {
  const query = queryString({
    status: filter.status,
    from: filter.from,
    to: filter.to,
    limit: filter.limit ?? DEFAULT_LIMIT,
    offset: filter.offset ?? 0,
  });
  return readApi<VenueBookingPage>(
    `/businesses/${encodeURIComponent(businessId)}/venue-bookings${query}`,
  );
}

export async function venueBooking(
  businessId: string,
  bookingId: string,
): Promise<ReadResult<VenueBooking>> {
  return readApi<VenueBooking>(
    `/businesses/${encodeURIComponent(businessId)}/venue-bookings/${encodeURIComponent(bookingId)}`,
  );
}

/**
 * How requests reach this inbox — read-only.
 *
 * Feature map §24 puts the routing *rules* in the Super Admin column and no
 * PRD or PDD row gives a business editable ones, so this panel explains the
 * routing in force rather than offering to change it (PRD §12 q317).
 */
export async function venueRouting(businessId: string): Promise<ReadResult<VenueRouting>> {
  return readApi<VenueRouting>(
    `/businesses/${encodeURIComponent(businessId)}/venue-bookings/routing`,
  );
}

/**
 * TASK-241a (`RST-5`): the venue's units and the bookings on each over the
 * week shown — the per-court calendar. Read only while `venue_units` is on.
 */
export async function venueCalendar(
  businessId: string,
  window: { readonly from: string; readonly to: string },
): Promise<ReadResult<VenueCalendar>> {
  return readApi(
    `/businesses/${encodeURIComponent(businessId)}/venue-bookings/calendar${queryString({
      from: window.from,
      to: window.to,
    })}`,
    VenueCalendarSchema,
  );
}

/**
 * TASK-241a follow-up: the courts an acceptance may give this booking. `null`
 * when units are not in play (the route answers an empty body) or unreadable.
 */
export async function venueBookingUnits(
  businessId: string,
  bookingId: string,
): Promise<VenueUnitChoices | null> {
  const result = await readApi(
    `/businesses/${encodeURIComponent(businessId)}/venue-bookings/${encodeURIComponent(bookingId)}/units`,
    VenueUnitChoicesSchema,
  );
  return result.ok ? result.data : null;
}

/**
 * TASK-243e: the latest quote on a request. The API answers an empty body
 * before one is sent, which reads as `null`; a read that failed is a reason.
 */
export async function venueQuote(
  businessId: string,
  bookingId: string,
): Promise<ReadResult<VenueQuote | null>> {
  const result = await readApi(
    `/businesses/${encodeURIComponent(businessId)}/venue-bookings/${encodeURIComponent(bookingId)}/quote`,
    VenueQuoteSchema.nullish(),
  );
  return result.ok ? { ok: true, data: result.data ?? null } : result;
}

/**
 * TASK-247c (`TRN-6`, `RST-7`; PRD §12 q1412, q1417): the tournaments' requests
 * to keep a round on this venue's tee sheet or lanes, by window — their own
 * route and wire, since a tournament's booking names no event. The permission
 * alone: reading what was asked sells nothing.
 */
export async function tournamentHolds(
  businessId: string,
): Promise<ReadResult<VenueTournamentHold[]>> {
  return readApi(
    `/businesses/${encodeURIComponent(businessId)}/tournament-holds`,
    VenueTournamentHoldSchema.array(),
  );
}

/**
 * TASK-243f: the rain checks a booking's page shows — issued for it, spent on
 * it, and every one its organizer holds at this venue.
 */
export async function venueRainChecks(
  businessId: string,
  bookingId: string,
): Promise<ReadResult<VenueRainCheck[]>> {
  return readApi(
    `/businesses/${encodeURIComponent(businessId)}/venue-rain-checks?bookingId=${encodeURIComponent(bookingId)}`,
    VenueRainCheckSchema.array(),
  );
}

/** TASK-243o: a booking's session extensions, oldest first. */
export async function venueBookingExtensions(
  businessId: string,
  bookingId: string,
): Promise<ReadResult<VenueBookingExtension[]>> {
  return readApi(
    `/businesses/${encodeURIComponent(businessId)}/venue-bookings/${encodeURIComponent(bookingId)}/extensions`,
    VenueBookingExtensionListSchema,
  );
}
