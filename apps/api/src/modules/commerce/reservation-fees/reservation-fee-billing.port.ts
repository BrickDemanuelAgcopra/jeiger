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

export interface ReservationFeeBillingPort {
  /** Whether the venue has an account a transfer can be sent to. */
  payable(businessId: string): Promise<boolean>;
  charge(request: ReservationFeeChargeRequest): Promise<ReservationFeeChargeOutcome>;
  /** Where a `pending` charge stands now, asked of the provider. */
  settle(transactionId: string): Promise<'succeeded' | 'pending' | 'failed'>;
  /** Never throws: a transfer that could not be made is `paid: false` and can be retried. */
  payOut(request: ReservationFeePayoutRequest): Promise<ReservationFeePayoutOutcome>;
}
