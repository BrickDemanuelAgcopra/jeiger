import 'server-only';

/**
 * The plan, the card, the invoices and the payout account (`PAY-1`, `PLAN-1`,
 * `PLAN-3`; feature map §28, §29).
 *
 * ## Billing is per **account**, not per listing
 *
 * `/me/subscriptions`, `/me/billing` and `/me/billing/invoices` are all keyed
 * on the signed-in user. That is the API's shape and this module does not
 * pretend otherwise: a person who owns two listings has one card and one
 * subscription, and a screen that implied per-listing billing would be a screen
 * whose "cancel" button does something bigger than it says.
 *
 * The **payout** account is the exception and is genuinely per business —
 * `/businesses/:id/payouts` — because money owed for an event at one venue goes
 * to that venue. The billing screen says which is which.
 *
 * ## `permission.billing.manage` gates the screen, not this module
 *
 * These reads are `/me/…` and need no permission: they are about the caller.
 * What the permission decides is whether the Billing *section* is drawn and
 * whether the actions behind it run — and for the payout half, the API enforces
 * it at the scope.
 */

import {
  ListingPlansSchema,
  liveSubscriptionOf,
  type BillingSubscription,
  type ListingPlans,
  type PaymentMethod,
} from '@jeiger/contracts';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

/** One plan on the catalogue, as `GET /plans` publishes it (`TASK-033`). */
export interface PublicPlan {
  readonly id: string;
  readonly slug: string;
  readonly audience: string;
  readonly name: string;
  readonly description: string | null;
  readonly price: { readonly amount: number; readonly currency: string } | null;
  readonly interval: string;
  readonly trialDays: number;
  readonly introOffer: {
    readonly price: { amount: number; currency: string };
    readonly periods: number;
  } | null;
  readonly upgradePath: string | null;
  readonly isDefault: boolean;
}

/** One invoice with a short-lived link to the archived PDF. */
export interface InvoiceView {
  readonly id: string;
  readonly number: string | null;
  readonly status: string;
  readonly amountDue: number;
  readonly amountPaid: number;
  readonly taxAmount: number;
  readonly creditAmount: number;
  readonly currency: string;
  readonly periodStart: string | null;
  readonly periodEnd: string | null;
  /** Null until the archiver has fetched the document — a state, not an error. */
  readonly pdfUrl: string | null;
  readonly createdAt: string;
}

/** The connected account money is paid out to (feature map §28). */
export interface PayoutAccount {
  readonly id: string;
  readonly ownerType: string;
  readonly ownerId: string;
  readonly country: string;
  readonly defaultCurrency: string | null;
  readonly status: string;
  readonly chargesEnabled: boolean;
  readonly payoutsEnabled: boolean;
  readonly detailsSubmitted: boolean;
  /** What Stripe is still waiting for, so the screen says more than "restricted". */
  readonly currentlyDue: readonly string[];
  readonly createdAt: string;
}

export async function businessPlans(): Promise<ReadResult<PublicPlan[]>> {
  return readApi<PublicPlan[]>(`/plans${queryString({ audience: 'business' })}`);
}

/** TASK-324 · the add-ons this listing holds and the plans that may be added to it. */
export async function listingPlans(businessId: string): Promise<ReadResult<ListingPlans>> {
  const read = await readApi<unknown>(
    `/businesses/${encodeURIComponent(businessId)}/plan-subscriptions`,
  );
  if (!read.ok) return read;
  const parsed = ListingPlansSchema.safeParse(read.data);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, reason: 'unavailable' };
}

export async function subscriptions(): Promise<ReadResult<{ items: BillingSubscription[] }>> {
  return readApi<{ items: BillingSubscription[] }>('/me/subscriptions');
}

export async function paymentMethods(): Promise<ReadResult<{ items: PaymentMethod[] }>> {
  return readApi<{ items: PaymentMethod[] }>('/me/billing/payment-methods');
}

export async function invoices(): Promise<ReadResult<{ items: InvoiceView[] }>> {
  return readApi<{ items: InvoiceView[] }>('/me/billing/invoices');
}

/**
 * This listing's payout account, or `not_found` when nothing is connected.
 *
 * `not_found` is the ordinary first state rather than a failure, which is why
 * the screen branches on the reason rather than treating every non-`ok` as an
 * error.
 */
export async function payoutAccount(businessId: string): Promise<ReadResult<PayoutAccount>> {
  return readApi<PayoutAccount>(`/businesses/${encodeURIComponent(businessId)}/payouts/account`);
}

/**
 * The live subscription, if there is one — `liveSubscriptionOf` in
 * `@jeiger/contracts`, which the consumer plan screen applies too (TASK-094a).
 *
 * `active`, `trialing`, `grace` and `past_due` all count: a card that failed has
 * not ended the plan, and a screen that showed "no plan" during dunning would
 * send somebody to subscribe again on top of what they already have. (This
 * copy had left `grace` out until the rule moved.)
 */
export function currentSubscription(
  items: readonly BillingSubscription[],
): BillingSubscription | undefined {
  return liveSubscriptionOf(items);
}
