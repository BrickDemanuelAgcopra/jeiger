/**
 * `PARTNER_BILLING` — how `modules/monetization/partners` takes money for a
 * Certified Partner Program statement, without reading a commerce table or
 * holding a Stripe customer (P106b · `MON-3`; ADR-163 §3).
 *
 * `API_BILLING`'s shape, for its reason: a certification belongs to a
 * business, but every card JEIGER holds belongs to a **person**, so the
 * business names a *billing member* and this port charges that member's saved
 * card. Five methods:
 *
 * - `hasSavedMethod` — can a statement be charged at all?
 * - `chargeSaved` — a statement, off-session on the billing member's default
 *   card. Never throws for a decline: a decline is an outcome (`failed`), which
 *   is what makes the certification `past_due`.
 * - `checkout` — paying a failed statement by hand, on-session. Answers the
 *   client secret.
 * - `refund` — money that arrives for a statement already paid is returned in
 *   full, never kept (the P77 rule).
 * - `statusOf` — the ledger row's status now, for the billing run's
 *   reconciliation (the P86b rule: the envelope is not the guarantee).
 *
 * Every charge is one `transactions` row of type `partner_statement` on stream
 * `certified_membership`, membership and commission together, with the split
 * in the metadata (q759's "one PaymentIntent is one row"; PRD §12 q1103). When
 * the statement cites the membership's `fee_schedule` row the ledger copies its
 * `partner_id` (the program) onto the row. Its intent carries
 * `jeiger_partner_statement`, so the webhook's `partner.payment.updated` names
 * the statement without commerce knowing what one is.
 */

import type { CurrencyCode, TransactionStatus } from '@jeiger/contracts';

export const PARTNER_BILLING = Symbol.for('jeiger:commerce:partner-billing');

export interface PartnerChargeRequest {
  /** The billing member whose saved card pays. */
  readonly payerUserId: string;
  readonly businessId: string;
  readonly amount: number;
  readonly currency: CurrencyCode;
  readonly region: string | null;
  /** The statement id, carried to `partner.payment.updated`. */
  readonly reference: string;
  /** The membership's `certified_membership` row, when the statement cites one. */
  readonly feeScheduleId: string | null;
  /** Unique per attempt: a retry of the same statement is a new intent (the P77 rule). */
  readonly idempotencyKey: string;
  readonly metadata?: Readonly<Record<string, string>> | undefined;
}

export interface PartnerChargeOutcome {
  readonly status: 'succeeded' | 'pending' | 'failed' | 'no_method';
  readonly transactionId: string | null;
  /** The decline code for a `failed` charge. */
  readonly code?: string | undefined;
}

export interface PartnerCheckoutRequest extends Omit<PartnerChargeRequest, 'idempotencyKey'> {
  /** One of the payer's own saved methods; omitted, the client confirms. */
  readonly paymentMethodId?: string | undefined;
  readonly idempotencyKey?: string | undefined;
}

export interface PartnerCheckoutResult {
  readonly transactionId: string;
  readonly status: 'pending' | 'requires_action' | 'succeeded' | 'cancelled';
  readonly clientSecret: string | null;
}

/** A refusal the partners module answers as a 4xx/503. */
export class PartnerBillingRejectedError extends Error {
  constructor(
    readonly reason: 'payments_frozen' | 'not_configured' | 'unknown_method',
    message: string,
  ) {
    super(message);
    this.name = 'PartnerBillingRejectedError';
  }
}

export interface PartnerBillingPort {
  hasSavedMethod(userId: string): Promise<boolean>;
  chargeSaved(request: PartnerChargeRequest): Promise<PartnerChargeOutcome>;
  /** @throws PartnerBillingRejectedError */
  checkout(request: PartnerCheckoutRequest): Promise<PartnerCheckoutResult>;
  /** Refund a succeeded statement payment in full. Idempotent per transaction. */
  refund(transactionId: string): Promise<void>;
  /** `null` when the row does not exist or is not a statement payment. */
  statusOf(transactionId: string): Promise<TransactionStatus | null>;
}
