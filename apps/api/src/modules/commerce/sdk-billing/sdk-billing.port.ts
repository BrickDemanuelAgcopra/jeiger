/**
 * `SDK_BILLING` — how `modules/monetization/sdk` takes money for a licence's
 * invoice or rev-share statement, without reading a commerce table or holding
 * a Stripe customer (TASK-107d · `MON-4`; ADR-173 §3).
 *
 * `DATA_LICENCE_BILLING`'s five methods, for its reason: a licence belongs to
 * a business, but every card JEIGER holds belongs to a **person**, so the
 * licence names a *payer* — a member holding `permission.billing.manage` who
 * took the bill on — and this port charges that person's saved card:
 *
 * - `hasSavedMethod` — asked before a member becomes the payer;
 * - `chargeSaved` — a bill, off-session on the payer's default card. Never
 *   throws for a decline: a decline is an outcome (`failed`), which is what
 *   makes the licence `past_due`;
 * - `checkout` — paying a failed bill by hand, on-session;
 * - `refund` — money that arrives for a bill already paid is returned in
 *   full, never kept (the P77 rule);
 * - `statusOf` — the ledger row's status now, for the billing run's
 *   reconciliation (the P86b rule).
 *
 * Every attempt is one `transactions` row of type `sdk_licence`, on stream
 * `sdk_licence` for an invoice and `sdk_rev_share` for a statement, citing
 * the `fee_schedule` row that priced it — so the ledger records the licensee
 * partner as the row's partner (P92a). Its intent carries `jeiger_sdk_invoice`,
 * so the webhook's `sdk.payment.updated` names the bill without commerce
 * knowing what one is.
 */

import type { CurrencyCode, SdkInvoiceKind, TransactionStatus } from '@jeiger/contracts';

export const SDK_BILLING = Symbol.for('jeiger:commerce:sdk-billing');

export interface SdkChargeRequest {
  /** Which bill: the stream it is recorded on follows from it. */
  readonly kind: SdkInvoiceKind;
  /** The member whose saved card pays. */
  readonly payerUserId: string;
  readonly businessId: string;
  readonly amount: number;
  readonly currency: CurrencyCode;
  readonly region: string | null;
  /** The bill's id, carried to `sdk.payment.updated`. */
  readonly reference: string;
  /** The `sdk_licence` or `sdk_rev_share` row that priced the bill. */
  readonly feeScheduleId: string;
  /** Unique per attempt: a retry of the same bill is a new intent (the P77 rule). */
  readonly idempotencyKey: string;
  readonly metadata?: Readonly<Record<string, string>> | undefined;
}

export interface SdkChargeOutcome {
  readonly status: 'succeeded' | 'pending' | 'failed' | 'no_method';
  readonly transactionId: string | null;
  /** The decline code for a `failed` charge. */
  readonly code?: string | undefined;
}

export interface SdkCheckoutRequest extends Omit<SdkChargeRequest, 'idempotencyKey'> {
  /** One of the payer's own saved methods; omitted, the client confirms. */
  readonly paymentMethodId?: string | undefined;
  readonly idempotencyKey?: string | undefined;
}

export interface SdkCheckoutResult {
  readonly transactionId: string;
  readonly status: 'pending' | 'requires_action' | 'succeeded' | 'cancelled';
  readonly clientSecret: string | null;
}

/** A refusal SDK licensing answers as a 409/503. */
export class SdkBillingRejectedError extends Error {
  constructor(
    readonly reason: 'payments_frozen' | 'not_configured' | 'unknown_method',
    message: string,
  ) {
    super(message);
    this.name = 'SdkBillingRejectedError';
  }
}

export interface SdkBillingPort {
  hasSavedMethod(userId: string): Promise<boolean>;
  chargeSaved(request: SdkChargeRequest): Promise<SdkChargeOutcome>;
  /** @throws SdkBillingRejectedError */
  checkout(request: SdkCheckoutRequest): Promise<SdkCheckoutResult>;
  /** Refund a succeeded bill payment in full. Idempotent per transaction. */
  refund(transactionId: string): Promise<void>;
  /** `null` when the row does not exist or is not an SDK bill payment. */
  statusOf(transactionId: string): Promise<TransactionStatus | null>;
}
