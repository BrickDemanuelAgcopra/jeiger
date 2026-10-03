/**
 * `DUES_BILLING` — how `modules/rsvp` collects membership dues without reading
 * a commerce table or holding a Stripe customer (P103a · `RSVP-5`, `MON-2`;
 * PDD §13; ADR-150 §3).
 *
 * Dues renew while nobody is there, so — unlike a ticket (ADR-104 §6) — they
 * need the member's **saved card**, and the only code that knows which card a
 * person saved is `BillingService`, behind this module's boundary. This port is
 * the seam, `AD_BILLING`'s shape with two differences that are both about whose
 * money it is:
 *
 * - **There is a payee.** The ledger row names the group's organizer as payee
 *   and the `dues_fee` the rsvp module resolved through `FEE_ENGINE` as the fee;
 *   an advertising charge is all JEIGER's, a dues charge is mostly not.
 * - **The type and stream are fixed** — `dues` on `dues_fee` — so the caller
 *   cannot record anything else through it.
 *
 * Four methods:
 *
 * - `hasSavedMethod` — can a renewal be charged at all? Asked before anybody is
 *   let into a cycle that will need one.
 * - `chargeSaved` — a **renewal or a retry**, off-session on the member's
 *   default card. Never throws for a decline: a decline is an outcome
 *   (`failed`, with Stripe's code), which is what moves dues to `past_due`.
 * - `checkout` — **on-session**: the first period, or an unpaid one paid by
 *   hand. Confirms on the default card and answers the client secret when the
 *   card wants the member (3-D Secure).
 * - `refund` — Stripe first, then the reversal (`RefundService`'s order), so a
 *   refusal never leaves a `refund` row for money that did not move.
 *
 * Every charge is a `transactions` row recorded `pending` **before** Stripe, and
 * its intent carries `jeiger_dues_charge_id`; the outcome leaves as
 * `dues.payment.updated` (`DuesPaymentAnnouncer`), and the dues sweep re-reads
 * `LEDGER.findById`, which is the guarantee.
 */

import type { CurrencyCode } from '@jeiger/contracts';

export const DUES_BILLING = Symbol.for('jeiger:commerce:dues-billing');

export interface DuesChargeRequest {
  /** The member whose saved card pays. */
  readonly payerUserId: string;
  /** The group's organizer, who is paid the dues; `null` once erased. */
  readonly payeeUserId: string | null;
  /** The whole charge: dues plus fee, minor units. */
  readonly amount: number;
  /** The `dues_fee` share of `amount`. */
  readonly feeAmount: number;
  readonly feeScheduleId: string | null;
  readonly currency: CurrencyCode;
  readonly region: string | null;
  /** The `member_dues_charges` id, carried on the row and the intent. */
  readonly reference: string;
  /** Unique per attempt: a retry of one period is a new intent (the P77 rule). */
  readonly idempotencyKey: string;
  readonly metadata?: Readonly<Record<string, string>> | undefined;
}

export interface DuesChargeOutcome {
  readonly status: 'succeeded' | 'pending' | 'failed' | 'no_method';
  readonly transactionId: string | null;
  /** The decline code for a `failed` charge. */
  readonly code?: string | undefined;
}

export type DuesCheckoutRequest = DuesChargeRequest;

export interface DuesCheckoutResult {
  readonly transactionId: string;
  readonly status: 'pending' | 'requires_action' | 'succeeded' | 'cancelled';
  readonly clientSecret: string | null;
}

/** A refusal the rsvp module answers as a 4xx/503. */
export class DuesBillingRejectedError extends Error {
  constructor(
    readonly reason: 'payments_frozen' | 'not_configured' | 'no_method' | 'not_refundable',
    message: string,
  ) {
    super(message);
    this.name = 'DuesBillingRejectedError';
  }
}

export interface DuesRefundOutcome {
  readonly refundTransactionId: string;
  readonly amount: number;
}

export interface DuesBillingPort {
  hasSavedMethod(userId: string): Promise<boolean>;
  chargeSaved(request: DuesChargeRequest): Promise<DuesChargeOutcome>;
  /** @throws DuesBillingRejectedError */
  checkout(request: DuesCheckoutRequest): Promise<DuesCheckoutResult>;
  /**
   * Refund `amount` (minor units) of a succeeded dues charge. Idempotent per
   * transaction and amount.
   *
   * @throws DuesBillingRejectedError
   */
  refund(transactionId: string, amount: number, actorId: string | null): Promise<DuesRefundOutcome>;
}
