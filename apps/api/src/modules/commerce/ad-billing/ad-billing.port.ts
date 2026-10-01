/**
 * `AD_BILLING` — how `modules/ads` takes money, without reading a commerce
 * table or holding a Stripe customer (P79 · `ADS-1`, `ADS-2`; PDD §13;
 * ADR-087 §4).
 *
 * The advertiser is a business, but every card JEIGER holds belongs to a
 * **person** (`billing_profiles` is keyed on `user_id`), and a business plan
 * is paid the same way. So an advertiser names a *billing member* and this
 * port charges that member's saved card — the one billing identity the
 * platform already has, rather than a second one for businesses (q501).
 *
 * Four methods, each one thing the ads module decides and commerce carries out:
 *
 * - `hasSavedMethod` — can the daily invoice be charged at all?
 * - `chargeSaved` — an **invoice** of auction spend, off-session on the
 *   billing member's default card. Never throws for a decline: a decline is
 *   an outcome (`failed`), which is what moves the advertiser to `past_due`.
 * - `checkout` — an **on-session** payment: a promotion (`boost`) bought on
 *   a screen, or a `past_due` invoice paid by hand. Answers the client secret.
 * - `refund` — a promotion rejected in review is returned in full.
 *
 * Every charge is a `transactions` row recorded `pending` **before** Stripe
 * (the `LEDGER` rule), and its intent carries `jeiger_ad_reference` — the
 * invoice or campaign id — so the webhook's `ad.payment.updated` names what it
 * settled without commerce knowing what an invoice is.
 */

import type { CurrencyCode } from '@jeiger/contracts';

export const AD_BILLING = Symbol.for('jeiger:commerce:ad-billing');

/** What an advertising payment is for — the ledger `type` it is recorded as. */
export type AdPaymentType = 'ad_spend' | 'boost';

export interface AdChargeRequest {
  /** The billing member whose saved card pays. */
  readonly payerUserId: string;
  /** The business the spend is a sale to; `null` for an organization's contract invoice (P101c). */
  readonly businessId: string | null;
  readonly amount: number;
  readonly currency: CurrencyCode;
  readonly region: string | null;
  /** The invoice id, carried to `ad.payment.updated`. */
  readonly reference: string;
  /** Unique per attempt: a retry of the same invoice is a new intent (the P77 rule). */
  readonly idempotencyKey: string;
  readonly metadata?: Readonly<Record<string, string>> | undefined;
}

export interface AdChargeOutcome {
  readonly status: 'succeeded' | 'pending' | 'failed' | 'no_method';
  readonly transactionId: string | null;
  /** The decline code for a `failed` charge. */
  readonly code?: string | undefined;
}

export interface AdCheckoutRequest {
  readonly type: AdPaymentType;
  readonly payerUserId: string;
  /**
   * The advertiser, when there is one. `null` for P87a's Event Boost bought by
   * an **organizer**: the payer is the advertiser, so there is no second party
   * to name, no `advertisers` row and no billing member.
   */
  readonly businessId: string | null;
  readonly amount: number;
  readonly currency: CurrencyCode;
  readonly region: string | null;
  /** The campaign (promotion) or invoice id. */
  readonly reference: string;
  /** One of the payer's own saved methods; omitted, the client confirms. */
  readonly paymentMethodId?: string | undefined;
  readonly idempotencyKey?: string | undefined;
  readonly metadata?: Readonly<Record<string, string>> | undefined;
}

export interface AdCheckoutResult {
  readonly transactionId: string;
  readonly status: 'pending' | 'requires_action' | 'succeeded' | 'cancelled';
  readonly clientSecret: string | null;
}

/** A refusal the ads module answers as a 4xx/503. */
export class AdBillingRejectedError extends Error {
  constructor(
    readonly reason: 'payments_frozen' | 'not_configured' | 'unknown_method',
    message: string,
  ) {
    super(message);
    this.name = 'AdBillingRejectedError';
  }
}

export interface AdBillingPort {
  hasSavedMethod(userId: string): Promise<boolean>;
  chargeSaved(request: AdChargeRequest): Promise<AdChargeOutcome>;
  /** @throws AdBillingRejectedError */
  checkout(request: AdCheckoutRequest): Promise<AdCheckoutResult>;
  /** Refund what is left of a succeeded advertising payment. Idempotent per transaction. */
  refund(transactionId: string, actorId: string | null): Promise<void>;
}
