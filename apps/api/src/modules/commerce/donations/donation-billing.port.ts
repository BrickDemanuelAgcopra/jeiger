/**
 * `DONATION_BILLING` — how `modules/rsvp` takes a gift to a fundraising
 * campaign without holding a Stripe customer or reading a commerce table
 * (P103b · `RSVP-5`; PDD §13; ADR-151 §3).
 *
 * `DUES_BILLING`'s on-session half and nothing more. A donation is never
 * charged while nobody is there, so there is no saved-card method: the donor
 * enters a card on the page (Stripe Elements) and the answer is a client
 * secret. Two methods:
 *
 * - `checkout` — record the `donation` row `pending` **before** Stripe, open an
 *   intent carrying `jeiger_donation_id`, answer the client secret.
 * - `refund` — Stripe first, then the reversal (`RefundService`'s order), so a
 *   refusal never leaves a `refund` row for money that did not move.
 *
 * The payee is the event's organizer and the fee is the `donation_fee` the rsvp
 * module resolved through `FEE_ENGINE`; the type and stream are fixed —
 * `donation` on `donation_fee` — so the caller cannot record anything else.
 * The outcome leaves as `donation.payment.updated` (`DonationPaymentAnnouncer`),
 * and the fundraising sweep's `LEDGER.findById` is the guarantee.
 */

import type { CurrencyCode } from '@jeiger/contracts';

export const DONATION_BILLING = Symbol.for('jeiger:commerce:donation-billing');

export interface DonationCheckoutRequest {
  readonly payerUserId: string;
  /** The event's organizer, who is paid the gift; `null` once erased. */
  readonly payeeUserId: string | null;
  /** The whole charge: gift plus fee, minor units. */
  readonly amount: number;
  /** The `donation_fee` share of `amount`. */
  readonly feeAmount: number;
  readonly feeScheduleId: string | null;
  readonly currency: CurrencyCode;
  readonly region: string | null;
  /** The `event_donations` id, carried on the row and the intent. */
  readonly reference: string;
  readonly idempotencyKey: string;
  readonly metadata?: Readonly<Record<string, string>> | undefined;
}

export interface DonationCheckoutResult {
  readonly transactionId: string;
  readonly status: 'pending' | 'requires_action' | 'succeeded' | 'cancelled';
  readonly clientSecret: string | null;
}

/** A refusal the rsvp module answers as a 4xx/503. */
export class DonationBillingRejectedError extends Error {
  constructor(
    readonly reason: 'payments_frozen' | 'not_configured' | 'not_refundable',
    message: string,
  ) {
    super(message);
    this.name = 'DonationBillingRejectedError';
  }
}

export interface DonationRefundOutcome {
  readonly refundTransactionId: string;
  readonly amount: number;
}

export interface DonationBillingPort {
  /** @throws DonationBillingRejectedError */
  checkout(request: DonationCheckoutRequest): Promise<DonationCheckoutResult>;
  /**
   * Refund `amount` (minor units) of a succeeded donation. Idempotent per
   * transaction and amount.
   *
   * @throws DonationBillingRejectedError
   */
  refund(
    transactionId: string,
    amount: number,
    actorId: string | null,
  ): Promise<DonationRefundOutcome>;
}
