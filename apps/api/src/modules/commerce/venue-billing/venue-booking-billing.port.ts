/**
 * `VENUE_BOOKING_BILLING` — the organizer's prepayment for courts, TASK-241d
 * (`EVT-22`; PRD §12 q1348, ADR-180 §5).
 *
 * `DONATION_BILLING`'s shape (TASK-103b): an on-session seller. The organizer
 * enters a card in Stripe Elements; the charge is the ledger's `venue_booking`
 * row on the `commission_venue_booking` stream, its fee the platform's share,
 * and the venue is paid the rest by a payout after the slot. The outcome comes
 * back as `venue.booking.payment.updated`; `modules/restaurant` re-reads the
 * row through `LEDGER`.
 */

import type { CurrencyCode } from '@jeiger/contracts';

export const VENUE_BOOKING_BILLING = Symbol.for('jeiger:commerce:venue-booking-billing');

export interface VenueBookingCheckoutRequest {
  readonly payerUserId: string;
  /** The court price, minor units. */
  readonly amount: number;
  /** The `commission_venue_booking` share of `amount`. */
  readonly feeAmount: number;
  readonly feeScheduleId: string | null;
  readonly currency: CurrencyCode;
  readonly region: string | null;
  /** The `venue_booking_payments` id, carried on the row and the intent. */
  readonly reference: string;
  readonly eventId: string;
  readonly idempotencyKey: string;
}

export interface VenueBookingCheckoutResult {
  readonly transactionId: string;
  readonly status: 'pending' | 'requires_action' | 'succeeded' | 'cancelled';
  readonly clientSecret: string | null;
}

export class VenueBookingBillingRejectedError extends Error {
  constructor(
    readonly reason: 'payments_frozen' | 'not_configured' | 'not_refundable',
    message: string,
  ) {
    super(message);
    this.name = 'VenueBookingBillingRejectedError';
  }
}

export interface VenueBookingBillingPort {
  /** @throws VenueBookingBillingRejectedError */
  checkout(request: VenueBookingCheckoutRequest): Promise<VenueBookingCheckoutResult>;
  /**
   * Refund `amount` of a succeeded charge, Stripe first. Idempotent per charge
   * and amount.
   *
   * @throws VenueBookingBillingRejectedError
   */
  refund(
    transactionId: string,
    amount: number,
    actorId: string | null,
  ): Promise<{ readonly refundTransactionId: string; readonly amount: number }>;
  /**
   * Ask Stripe what became of a charge still pending here, and record a
   * success. The organizer's read calls it, so a card Stripe took is paid at
   * once rather than when the webhook lands (prod walk, 2026-11-22: the card
   * went through, the panel stayed "due" and the hold lapsed meanwhile).
   * Never refuses; an unreachable Stripe leaves the row for the webhook.
   */
  reconcile(transactionId: string): Promise<void>;
}
