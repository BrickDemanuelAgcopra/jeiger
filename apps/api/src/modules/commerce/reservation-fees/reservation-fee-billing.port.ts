/**
 * `RESERVATION_FEE_BILLING` — how `modules/restaurant` charges a no-show or
 * late-cancellation fee and pays the venue (TASK-330 · `RST-8`, PRD §12 q1518).
 *
 * The restaurant module decides **whether** a fee is charged — a person with
 * the reservation permission, inside the window, for no more than the policy
 * fixed at confirmation. This port only moves the money that decision names:
 *
 * 1. `charge` takes it from **the card the guest held the table with**, off
 *    session. Never another card: the policy was shown beside that one.
 * 2. `payOut` sends the venue the amount less the platform's fee, once the
 *    charge has succeeded — the platform-charge-then-transfer shape gifts and
 *    venue bookings use.
 *
 * A venue that cannot be paid is refused the charge (`payable`), because money
 * taken for a payee that may never exist is a liability with no owner.
 *
 * 3. `refund` gives the guest the whole charge back through `RefundService` —
 *    the finance desk's own path, so the `refund` row, the provider's refund
 *    and the recovery of the venue's share (`PAYEE_RECOVERIES.chargeReturned`,
 *    TASK-340) happen in one place. `payOut` says which charge its transfer
 *    paid, which is what lets that recovery find it.
 */

import type { CurrencyCode } from '@jeiger/contracts';

export const RESERVATION_FEE_BILLING = Symbol.for('jeiger:commerce:reservation-fee-billing');

export interface ReservationFeeChargeRequest {
  readonly reservationId: string;
  readonly businessId: string;
  readonly payerUserId: string;
  /** The guest's saved method the reservation was held with (its JEIGER id). */
  readonly cardMethodId: string;
  readonly amount: number;
  /** The platform's share, already resolved from `fee_schedule`. */
  readonly feeAmount: number;
  readonly feeScheduleId: string | null;
  readonly currency: CurrencyCode;
  readonly region: string | null;
  /** One per decision: a retried press reuses the recorded attempt. */
  readonly idempotencyKey: string;
}

export interface ReservationFeeChargeOutcome {
  readonly status: 'succeeded' | 'pending' | 'failed' | 'no_method';
  readonly transactionId: string | null;
  /** Why it failed, as the provider or the platform named it. */
  readonly code?: string | undefined;
}

export interface ReservationFeePayoutRequest {
  /** The decision the payout is for; the transfer's idempotency key is built from it. */
  readonly chargeId: string;
  /**
   * The charge's own ledger row. With it the payout says which charge it paid
   * (TASK-340), so a refund or a lost dispute later can be taken back from this
   * transfer; without it the venue is paid exactly as before and nothing is said.
   */
  readonly chargeTransactionId?: string | null | undefined;
  readonly reservationId: string;
  readonly businessId: string;
  readonly amount: number;
  readonly feeAmount: number;
  readonly feeScheduleId: string | null;
  readonly currency: CurrencyCode;
  readonly region: string | null;
  /** The payout's ledger row from an earlier attempt, so a retry reuses it. */
  readonly payoutTransactionId: string | null;
}

export interface ReservationFeePayoutOutcome {
  readonly payoutTransactionId: string | null;
  readonly paid: boolean;
}

export interface ReservationFeeRefundRequest {
  /** The charge's ledger row: what is refunded, whole. */
  readonly transactionId: string;
  /** The staff member who asked. */
  readonly actorId: string;
  readonly reservationId: string;
  /** The charge decision, carried on the `refund` row. */
  readonly chargeId: string;
  /** One per refund decision: a retried press reuses the recorded attempt. */
  readonly idempotencyKey: string;
}

export type ReservationFeeRefundOutcome =
  | {
      /**
       * The money has gone back, or is on its way. `refundTransactionId` is
       * `null` when it had already gone back by another door (the finance desk,
       * or this same refund asked twice at once).
       */
      readonly status: 'refunded';
      readonly refundTransactionId: string | null;
    }
  | {
      readonly status: 'failed';
      /** `not_configured`, `not_refundable`, or the platform's word for it. */
      readonly code: string;
    };

export interface ReservationFeeBillingPort {
  /** Whether the venue has an account a transfer can be sent to. */
  payable(businessId: string): Promise<boolean>;
  charge(request: ReservationFeeChargeRequest): Promise<ReservationFeeChargeOutcome>;
  /** Where a `pending` charge stands now, asked of the provider. */
  settle(transactionId: string): Promise<'succeeded' | 'pending' | 'failed'>;
  /** Never throws: a transfer that could not be made is `paid: false` and can be retried. */
  payOut(request: ReservationFeePayoutRequest): Promise<ReservationFeePayoutOutcome>;
  /**
   * Give the guest the whole charge back. A refusal is an outcome; only a fault
   * nobody named (the provider unreachable) throws, and the same key may then
   * be asked again.
   */
  refund(request: ReservationFeeRefundRequest): Promise<ReservationFeeRefundOutcome>;
}
