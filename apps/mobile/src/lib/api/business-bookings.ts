/**
 * The booking book and the line at the door, from the phone (TASK-311 ·
 * `BIZ-14`, `RST-1`, `RST-4`; PDD §8.16).
 *
 * The dashboard's own routes with the member's own session. The API asks
 * `permission.reservation.manage` on every one, and re-checks each act under
 * the row's lock whatever a screen offered.
 */

import {
  BusinessReservationRulesSchema,
  BusinessReservationSchema,
  BusinessWaitlistPartySchema,
  VenueBookingSchema,
  VenueUnitChoicesSchema,
  type BusinessReservation,
  type BusinessWaitlistParty,
  type ReservationHostActionName,
  type VenueBooking,
  type VenueBookingAccept,
  type VenueBookingNote,
  type VenueBookingProposeTime,
  type VenueBookingStatus,
  type VenueUnitChoices,
  type WaitlistHostActionName,
} from '@jeiger/contracts';
import { z } from 'zod';

import { api, query } from './client';
import { countedListOf, listOf } from './shapes';

/** Each list's own largest page (`VenueBookingListQuerySchema`, `RestaurantPageQueryDto`). */
export const VENUE_BOOKING_PAGE = 100;
export const RESERVATION_PAGE = 200;

interface Page<T> {
  readonly items: readonly T[];
  readonly total: number;
}

/** ISO instants; what overlaps `[from, to)`. */
export interface Window {
  readonly from?: string;
  readonly to?: string;
}

const base = (businessId: string): string => `/businesses/${encodeURIComponent(businessId)}`;

/* --------------------------------------------------------------- the venue */

const VenueFactsSchema = z
  .object({ timezone: z.string().nullable(), venueCapacity: z.int().nullable() })
  .loose();
export type VenueFacts = z.infer<typeof VenueFactsSchema>;

/** The listing's own clock, and how many people it holds. */
export async function venueFacts(businessId: string): Promise<VenueFacts> {
  return api({ path: base(businessId) }, VenueFactsSchema);
}

/* ---------------------------------------------------------- venue bookings */

export async function venueBookings(
  businessId: string,
  filter: Window & { readonly status?: VenueBookingStatus },
): Promise<Page<VenueBooking>> {
  return api(
    {
      path: `${base(businessId)}/venue-bookings${query({ ...filter, limit: VENUE_BOOKING_PAGE })}`,
    },
    countedListOf(VenueBookingSchema.loose()),
  );
}

export async function venueBooking(businessId: string, bookingId: string): Promise<VenueBooking> {
  return api(
    { path: `${base(businessId)}/venue-bookings/${encodeURIComponent(bookingId)}` },
    VenueBookingSchema.loose(),
  );
}

/** The courts an acceptance may give, or `null` (an empty body) when there are none to choose. */
export async function venueBookingUnits(
  businessId: string,
  bookingId: string,
): Promise<VenueUnitChoices | null> {
  const choices = await api(
    { path: `${base(businessId)}/venue-bookings/${encodeURIComponent(bookingId)}/units` },
    VenueUnitChoicesSchema.nullish(),
  );
  return choices ?? null;
}

export type VenueAnswer =
  | { readonly decision: 'accept'; readonly body: VenueBookingAccept }
  | { readonly decision: 'decline'; readonly body: VenueBookingNote }
  | { readonly decision: 'propose-time'; readonly body: VenueBookingProposeTime };

export async function answerVenueBooking(
  businessId: string,
  bookingId: string,
  answer: VenueAnswer,
): Promise<VenueBooking> {
  return api(
    {
      method: 'POST',
      path: `${base(businessId)}/venue-bookings/${encodeURIComponent(bookingId)}/${answer.decision}`,
      body: answer.body,
    },
    VenueBookingSchema.loose(),
  );
}

/* ------------------------------------------------------------ reservations */

export async function reservationsIn(
  businessId: string,
  window: Window,
): Promise<Page<BusinessReservation>> {
  return api(
    { path: `${base(businessId)}/reservations${query({ ...window, limit: RESERVATION_PAGE })}` },
    countedListOf(BusinessReservationSchema.loose()),
  );
}

/** Minutes after the start before a no-show may be recorded here. */
export async function noShowGraceMinutes(businessId: string): Promise<number> {
  const rules = await api(
    { path: `${base(businessId)}/reservations/rules` },
    BusinessReservationRulesSchema.pick({ noShowGraceMinutes: true }).loose(),
  );
  return rules.noShowGraceMinutes;
}

export async function actOnReservation(
  businessId: string,
  reservationId: string,
  action: ReservationHostActionName,
): Promise<BusinessReservation> {
  return api(
    {
      method: 'POST',
      path: `${base(businessId)}/reservations/${encodeURIComponent(reservationId)}/action`,
      body: { action },
    },
    BusinessReservationSchema.loose(),
  );
}

/* ---------------------------------------------------------------- the line */

/** Parties in the line, first in line first, then those that left in the last hours. */
export async function waitlistParties(
  businessId: string,
): Promise<readonly BusinessWaitlistParty[]> {
  const { items } = await api(
    { path: `${base(businessId)}/waitlist` },
    listOf(BusinessWaitlistPartySchema.loose()),
  );
  return items;
}

/** A table is free: the API tells the first party in line it seats. */
export async function notifyNextParty(
  businessId: string,
  tableSize: number | null,
): Promise<BusinessWaitlistParty> {
  return api(
    { method: 'POST', path: `${base(businessId)}/waitlist/notify-next`, body: { tableSize } },
    BusinessWaitlistPartySchema.loose(),
  );
}

export async function actOnParty(
  businessId: string,
  partyId: string,
  action: WaitlistHostActionName,
): Promise<BusinessWaitlistParty> {
  return api(
    {
      method: 'POST',
      path: `${base(businessId)}/waitlist/${encodeURIComponent(partyId)}/action`,
      body: { action },
    },
    BusinessWaitlistPartySchema.loose(),
  );
}
