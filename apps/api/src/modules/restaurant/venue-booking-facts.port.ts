/**
 * `VENUE_BOOKING_FACTS` — what a settlement needs to know about an event's
 * venue booking (`CS-8`, `PAY-3`; PDD §13 "venue payout", §20 "venue refund
 * rules"; P77, ADR-085).
 *
 * `modules/commerce` pays the venue and may not read `venue_bookings`. Two of
 * its rules turn on the booking: the venue is paid only for a booking it
 * **accepted**, and an organizer's cancellation keeps the venue's deposit only
 * once it did. Read-only: nothing a settlement decides moves a booking.
 */

import type { VenueBookingStatus } from '@jeiger/contracts';

export interface VenueBookingFact {
  readonly bookingId: string;
  readonly businessId: string;
  readonly status: VenueBookingStatus;
  readonly decidedAt: Date | null;
  /**
   * TASK-241d: the organizer prepaid the court, so the settlement pays the
   * organizer, never the venue a second time. Optional: a fake reads as not.
   */
  readonly prepaid?: boolean;
  /**
   * The court charge the organizer owes or paid for this booking (TASK-241d),
   * so the cost share's venue line is what the venue actually charges. Absent
   * or null: the venue prices no courts. Optional: a fake reads as none.
   */
  readonly court?: { readonly amountMinor: number; readonly currency: string } | null;
}

export interface VenueBookingFactsPort {
  /** The newest booking for the event, whatever its status, or `null`. */
  bookingFor(eventId: string): Promise<VenueBookingFact | null>;
}

export const VENUE_BOOKING_FACTS = Symbol.for('jeiger:restaurant:venue-booking-facts');
