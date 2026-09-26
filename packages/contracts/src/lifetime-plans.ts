/**
 * Lifetime plans — feature map §39 "Subscription bundles & lifetime plans"
 * ("lifetime plan (non-renewing, perpetual entitlement, refund policy),
 * store-product mapping (Apple/Google SKUs)"), `MON-3` (TASK-092b, ADR-122).
 *
 * A lifetime plan is a plan whose interval is `lifetime`: it is **sold once**
 * and **held for good**. Three things follow, and each is written down here
 * because each is a place a recurring-subscription assumption would break it:
 *
 * 1. **The sale is a payment, not a subscription.** Stripe's
 *    `subscriptions.create` refuses a price with no `recurring`, so a lifetime
 *    checkout is a PaymentIntent recorded `pending` before Stripe is asked (the
 *    consumable-pack order, P68); on the phone it is an App Store
 *    **non-consumable** or a Play **one-time product**. A lifetime sale is a
 *    `subscription` ledger row attributed like any other (P92a).
 * 2. **The entitlement is perpetual.** The purchase becomes one
 *    `billing_subscriptions` row with `perpetual = true`, which the database
 *    refuses a period end, a trial, a grace window, a retry, a snooze, a
 *    Stripe subscription and auto-renewal on — so no invoice, store
 *    notification, dunning job or sweep has anything to renew. It projects
 *    onto `user_subscriptions` with `renews_at` and `ends_at` both null.
 * 3. **The money decides whether it still entitles.** A lifetime purchase is
 *    held exactly as long as its payment stands:
 *    {@link lifetimePurchaseEntitles} reads the charge's ledger status, and a
 *    refund or a lost dispute ends the entitlement through the same rule
 *    whichever door the reversal came through (a console refund, the
 *    self-service window, a chargeback, a store refund).
 */

import { z } from 'zod';

import { AdUpgradePromptIdSchema } from './ad-tracking.js';
import { BillingSubscriptionSchema, CommerceSurfaceSchema } from './commerce.js';
import type { TransactionStatus } from './commerce.js';
import { CurrencyCodeSchema, IdSchema, MinorUnitsSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * The refund policy (`billing.lifetime_refund_policy`)
 * ---------------------------------------------------------------------------
 */

/** Which refund ends a lifetime entitlement. */
export const LIFETIME_REVOKE_ON = ['full_refund', 'any_refund'] as const;
export const LifetimeRevokeOnSchema = z.enum(LIFETIME_REVOKE_ON);
export type LifetimeRevokeOn = z.infer<typeof LifetimeRevokeOnSchema>;

/**
 * The config row beside `billing.refund_window_days`, for a one-off plan.
 *
 * - `windowDays` bounds the **self-service** refund of a lifetime purchase —
 *   like `billing.refund_window_days`, it bounds nothing an administrator with
 *   `permission.refund.issue` does. A separate number because the two are
 *   different decisions: a recurring plan refunds one period, a lifetime plan
 *   refunds everything the account will ever pay for it. `0` closes the
 *   self-service door.
 * - `revokeOn` says what a *partial* refund does. A full refund or a lost
 *   dispute always ends the entitlement — the money is back, so there is
 *   nothing left that was bought — and that half is not configurable.
 *   `full_refund` keeps the plan after a goodwill partial refund;
 *   `any_refund` ends it on the first refund of any size.
 */
export const LifetimeRefundPolicySchema = z
  .object({
    windowDays: z.int().min(0).max(365),
    revokeOn: LifetimeRevokeOnSchema,
  })
  .strict();
export type LifetimeRefundPolicy = z.infer<typeof LifetimeRefundPolicySchema>;

/**
 * Whether a lifetime purchase still entitles, given its charge's ledger status.
 *
 * - `succeeded` — yes.
 * - `disputed` — yes: the card network has not decided, and a won dispute
 *   reinstates the charge (PRD §12 q472). Ending the plan at `disputed` would
 *   take it from somebody who then wins.
 * - `partially_refunded` — per `policy.revokeOn`.
 * - `refunded`, `reversed` (a lost dispute) — no, whatever the policy.
 * - `pending`, `requires_action`, `failed`, `cancelled` — no: nothing has been
 *   paid. (A row is only ever created from a `succeeded` charge, so these
 *   arise only for a charge that was never settled.)
 */
export function lifetimePurchaseEntitles(
  status: TransactionStatus,
  policy: Pick<LifetimeRefundPolicy, 'revokeOn'>,
): boolean {
  switch (status) {
    case 'succeeded':
    case 'disputed':
      return true;
    case 'partially_refunded':
      return policy.revokeOn === 'full_refund';
    case 'refunded':
    case 'reversed':
    case 'pending':
    case 'requires_action':
    case 'failed':
    case 'cancelled':
      return false;
  }
}

/**
 * The instant the self-service refund window closes, or `null` when the
 * policy has closed the door (`windowDays: 0`).
 */
export function lifetimeRefundClosesAt(
  purchasedAt: Date,
  policy: Pick<LifetimeRefundPolicy, 'windowDays'>,
): Date | null {
  if (policy.windowDays === 0) return null;
  return new Date(purchasedAt.getTime() + policy.windowDays * 86_400_000);
}

/*
 * ---------------------------------------------------------------------------
 * The checkout
 * ---------------------------------------------------------------------------
 */

/**
 * `POST /me/lifetime-purchases` — buy a lifetime plan with Stripe.
 *
 * No coupon field: a coupon is a Stripe subscription discount, and a one-off
 * payment would need the platform's own arithmetic applied to a plan price —
 * a decision nobody has made (PRD §12 q790). Refused by shape rather than
 * silently ignored.
 */
export const LifetimePurchaseRequestSchema = z
  .object({
    planId: IdSchema,
    /** A saved method; omitted means Elements confirms with the client secret. */
    paymentMethodId: IdSchema.nullish(),
    surface: CommerceSurfaceSchema.default('checkout'),
    /** TASK-092g · as on `POST /me/subscriptions`: attributed when valid, ignored otherwise. */
    adPromptId: AdUpgradePromptIdSchema.nullish(),
  })
  .strict();
export type LifetimePurchaseRequest = z.infer<typeof LifetimePurchaseRequestSchema>;

/** What the checkout answers — the consumable pack's shape, with the plan. */
export const LifetimePurchaseResultSchema = z
  .object({
    transactionId: IdSchema,
    status: z.enum(['pending', 'requires_action', 'succeeded', 'failed', 'cancelled']),
    /** Stripe's client secret, for Elements to confirm. Never logged. */
    clientSecret: z.string().nullable(),
    plan: z
      .object({
        planId: IdSchema,
        name: z.string().min(1),
        amount: MinorUnitsSchema.nonnegative(),
        currency: CurrencyCodeSchema,
      })
      .strict(),
    /** The perpetual row, once the money has arrived; `null` until then. */
    subscription: BillingSubscriptionSchema.nullable(),
  })
  .strict();
export type LifetimePurchaseResult = z.infer<typeof LifetimePurchaseResultSchema>;
