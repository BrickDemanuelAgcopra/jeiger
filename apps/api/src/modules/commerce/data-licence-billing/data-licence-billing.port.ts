/**
 * `DATA_LICENCE_BILLING` — how `modules/monetization/data-licensing` takes
 * money for a licence's invoice, without reading a commerce table or holding
 * a Stripe customer (TASK-106j · `MON-3`; ADR-168 §3).
 *
 * `PARTNER_BILLING`'s shape, for its reason: a licence belongs to a business,
 * but every card JEIGER holds belongs to a **person**, so the licence names a
 * *payer* — whoever accepted the terms, or the member who took the bill over
 * since — and this port charges that person's saved card. Five methods:
 *
 * - `hasSavedMethod` — can an invoice be charged at all? Asked before a
 *   priced licence is accepted: whoever is charged accepts (the P101c rule).
 * - `chargeSaved` — an invoice, off-session on the payer's default card.
 *   Never throws for a decline: a decline is an outcome (`failed`), which is
 *   what makes the licence `past_due`.
 * - `checkout` — paying a failed invoice by hand, on-session. Answers the
 *   client secret.
 * - `refund` — money that arrives for an invoice already paid is returned in
 *   full, never kept (the P77 rule).
 * - `statusOf` — the ledger row's status now, for the billing run's
 *   reconciliation (the P86b rule: the envelope is not the guarantee).
 *
 * Every charge is one `transactions` row of type `data_licence` on stream
 * `data_licence`, with the licence and the period in the metadata. The price
 * is the licence's own negotiated term, so no `fee_schedule` row is cited
 * (PRD §12 q1123). Its intent carries `jeiger_data_licence_invoice`, so the
 * webhook's `data_licence.payment.updated` names the invoice without commerce
 * knowing what one is.
 */

import type { CurrencyCode, TransactionStatus } from '@jeiger/contracts';

export const DATA_LICENCE_BILLING = Symbol.for('jeiger:commerce:data-licence-billing');

export interface DataLicenceChargeRequest {
  /** The member whose saved card pays. */
  readonly payerUserId: string;
  readonly businessId: string;
  readonly amount: number;
  readonly currency: CurrencyCode;
  readonly region: string | null;
  /** The invoice id, carried to `data_licence.payment.updated`. */
  readonly reference: string;
  /** Unique per attempt: a retry of the same invoice is a new intent (the P77 rule). */
  readonly idempotencyKey: string;
  readonly metadata?: Readonly<Record<string, string>> | undefined;
}

export interface DataLicenceChargeOutcome {
  readonly status: 'succeeded' | 'pending' | 'failed' | 'no_method';
  readonly transactionId: string | null;
  /** The decline code for a `failed` charge. */
  readonly code?: string | undefined;
}

export interface DataLicenceCheckoutRequest extends Omit<
  DataLicenceChargeRequest,
  'idempotencyKey'
> {
  /** One of the payer's own saved methods; omitted, the client confirms. */
  readonly paymentMethodId?: string | undefined;
  readonly idempotencyKey?: string | undefined;
}

export interface DataLicenceCheckoutResult {
  readonly transactionId: string;
  readonly status: 'pending' | 'requires_action' | 'succeeded' | 'cancelled';
  readonly clientSecret: string | null;
}

/** A refusal data licensing answers as a 4xx/503. */
export class DataLicenceBillingRejectedError extends Error {
  constructor(
    readonly reason: 'payments_frozen' | 'not_configured' | 'unknown_method',
    message: string,
  ) {
    super(message);
    this.name = 'DataLicenceBillingRejectedError';
  }
}

export interface DataLicenceBillingPort {
  hasSavedMethod(userId: string): Promise<boolean>;
  chargeSaved(request: DataLicenceChargeRequest): Promise<DataLicenceChargeOutcome>;
  /** @throws DataLicenceBillingRejectedError */
  checkout(request: DataLicenceCheckoutRequest): Promise<DataLicenceCheckoutResult>;
  /** Refund a succeeded invoice payment in full. Idempotent per transaction. */
  refund(transactionId: string): Promise<void>;
  /** `null` when the row does not exist or is not a licence payment. */
  statusOf(transactionId: string): Promise<TransactionStatus | null>;
}
