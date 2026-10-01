/**
 * `API_BILLING` — how `modules/monetization/public-api` takes money for a
 * closed month of API use, without reading a commerce table or holding a
 * Stripe customer (P91b · `MON-3`, `MON-1`; ADR-119 §3).
 *
 * `AD_BILLING`'s shape, for `AD_BILLING`'s reason: an API application belongs to
 * a business, but every card JEIGER holds belongs to a **person**, so the
 * business names a *billing member* and this port charges that member's saved
 * card. Five methods:
 *
 * - `hasSavedMethod` — can an invoice be charged at all?
 * - `chargeSaved` — an invoice, off-session on the billing member's default
 *   card. Never throws for a decline: a decline is an outcome (`failed`), which
 *   is what makes the application `past_due`.
 * - `checkout` — paying a failed invoice by hand, on-session. Answers the client
 *   secret.
 * - `refund` — money that arrives for an invoice already paid (two tabs, two
 *   cards) is returned in full, never kept (the P77 rule).
 * - `statusOf` — the ledger row's status now. The billing run's reconciliation
 *   asks it of every charge still pending, so a lost `api.payment.updated`
 *   costs an hour rather than an invoice (the P86b rule: the envelope is not the
 *   guarantee).
 *
 * Every charge is one `transactions` row of type `api_overage` on stream
 * `api_overage`, tier price and overage together, with the split in the
 * metadata (q512's "one PaymentIntent is one row"; PRD §12 q759). Its intent
 * carries `jeiger_api_invoice`, so the webhook's `api.payment.updated` names the
 * invoice without commerce knowing what one is.
 */

import type { CurrencyCode, TransactionStatus } from '@jeiger/contracts';

export const API_BILLING = Symbol.for('jeiger:commerce:api-billing');

export interface ApiChargeRequest {
  /** The billing member whose saved card pays. */
  readonly payerUserId: string;
  /**
   * The business whose API use this pays for; `null` for a Pro Network's
   * (P100h, PRD §12 q922), whose `network_id` travels in `metadata`.
   */
  readonly businessId: string | null;
  readonly amount: number;
  readonly currency: CurrencyCode;
  readonly region: string | null;
  /** The invoice id, carried to `api.payment.updated`. */
  readonly reference: string;
  /** Unique per attempt: a retry of the same invoice is a new intent (the P77 rule). */
  readonly idempotencyKey: string;
  readonly metadata?: Readonly<Record<string, string>> | undefined;
}

export interface ApiChargeOutcome {
  readonly status: 'succeeded' | 'pending' | 'failed' | 'no_method';
  readonly transactionId: string | null;
  /** The decline code for a `failed` charge. */
  readonly code?: string | undefined;
}

export interface ApiCheckoutRequest extends Omit<ApiChargeRequest, 'idempotencyKey'> {
  /** One of the payer's own saved methods; omitted, the client confirms. */
  readonly paymentMethodId?: string | undefined;
  readonly idempotencyKey?: string | undefined;
}

export interface ApiCheckoutResult {
  readonly transactionId: string;
  readonly status: 'pending' | 'requires_action' | 'succeeded' | 'cancelled';
  readonly clientSecret: string | null;
}

/** A refusal the public API answers as a 4xx/503. */
export class ApiBillingRejectedError extends Error {
  constructor(
    readonly reason: 'payments_frozen' | 'not_configured' | 'unknown_method',
    message: string,
  ) {
    super(message);
    this.name = 'ApiBillingRejectedError';
  }
}

export interface ApiBillingPort {
  hasSavedMethod(userId: string): Promise<boolean>;
  chargeSaved(request: ApiChargeRequest): Promise<ApiChargeOutcome>;
  /** @throws ApiBillingRejectedError */
  checkout(request: ApiCheckoutRequest): Promise<ApiCheckoutResult>;
  /** Refund a succeeded API invoice payment in full. Idempotent per transaction. */
  refund(transactionId: string): Promise<void>;
  /** `null` when the row does not exist or is not an API invoice payment. */
  statusOf(transactionId: string): Promise<TransactionStatus | null>;
}
