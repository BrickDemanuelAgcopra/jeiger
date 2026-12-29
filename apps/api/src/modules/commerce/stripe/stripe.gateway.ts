/**
 * `STRIPE_GATEWAY` — everything this module asks Stripe to do, as a narrow
 * port (`PAY-1`).
 *
 * The rule CLAUDE.md states for every store client applies here for the same
 * reason: "each service depends on a narrow port rather than a driver's whole
 * surface so unit tests supply a small fake". `stripe@22` exposes some two
 * hundred resources; this module uses eleven calls, and an interface that says
 * so is the difference between a unit test with a twelve-line fake and one that
 * mocks an HTTP client.
 *
 * It buys a second thing the store clients do not need, and it is the reason
 * this port exists rather than injecting `Stripe` directly: **this repository
 * has no Stripe test keys** (`docs/IMPLEMENTATION_PLAN.md` §5 lists them as a
 * prerequisite and `apps/api/.env` still holds `sk_test_replace_me`). The
 * integration suite therefore runs against `FakeStripeGateway`, which is
 * deterministic and needs no network, while
 * `commerce-stripe-live.integration.test.ts` runs the same chain against the
 * real API and skips itself until a real key is present.
 *
 * **Signature verification is deliberately *not* behind this port.** It is the
 * one piece of Stripe's surface that is a security control rather than an API
 * call, and a fake that "verified" a signature would make the integration test
 * prove nothing about the thing most worth proving. `StripeWebhookController`
 * calls `Stripe.webhooks.constructEvent` directly, against a real `whsec_`
 * secret, in every environment including the test one.
 *
 * ## Shapes
 *
 * The types below are JEIGER's, not Stripe's. A port whose methods returned
 * `Stripe.Subscription` would put the vendor's shape into every caller and
 * would make the fake a re-implementation of Stripe's types rather than of its
 * behaviour. Each carries the handful of fields this module reads, in minor
 * units, with instants as `Date`.
 */

import type { CurrencyCode, PlanInterval } from '@jeiger/contracts';

export const STRIPE_GATEWAY = Symbol('STRIPE_GATEWAY');

/** What a created or updated subscription looks like to this module. */
export interface GatewaySubscription {
  readonly id: string;
  readonly customerId: string;
  /** Stripe's own status word; `subscriptionStatusFromStripe` translates it. */
  readonly status: string;
  readonly currentPeriodStart: Date | null;
  readonly currentPeriodEnd: Date | null;
  readonly trialEnd: Date | null;
  readonly cancelAtPeriodEnd: boolean;
  readonly currency: CurrencyCode;
  /** The latest invoice, when Stripe created one with the subscription. */
  readonly latestInvoiceId: string | null;
}

export interface GatewayPaymentMethod {
  readonly id: string;
  readonly kind: string;
  readonly brand: string | null;
  readonly last4: string | null;
  readonly expMonth: number | null;
  readonly expYear: number | null;
}

export interface GatewayInvoice {
  readonly id: string;
  readonly number: string | null;
  readonly customerId: string | null;
  readonly subscriptionId: string | null;
  readonly status: string;
  readonly amountDue: number;
  readonly amountPaid: number;
  readonly taxAmount: number;
  readonly creditAmount: number;
  readonly currency: CurrencyCode;
  readonly periodStart: Date | null;
  readonly periodEnd: Date | null;
  /** Stripe's hosted PDF. Fetched by the worker and archived; never linked to a client. */
  readonly pdfUrl: string | null;
}

export interface GatewayRefund {
  readonly id: string;
  readonly amount: number;
  readonly currency: CurrencyCode;
  readonly status: string;
}

/** A one-off charge (P68 consumable packs), as this module reads it. */
export interface GatewayPaymentIntent {
  readonly id: string;
  /** Stripe's own status word — `requires_payment_method`, `requires_action`, `succeeded`, … */
  readonly status: string;
  /** For Stripe Elements to confirm. Returned to the payer and never logged. */
  readonly clientSecret: string | null;
  /** P77: minor units, so a reused intent can be checked against the share it pays. */
  readonly amount?: number | undefined;
}

export interface CreatePaymentIntentArgs {
  /**
   * The payer's Stripe customer. Optional since P77: a settlement share owed by
   * somebody invited by address, with no account, is paid through the link as a
   * guest — there is no customer to attach it to.
   */
  readonly customerId?: string | undefined;
  readonly amount: number;
  readonly currency: CurrencyCode;
  /** A saved method: the intent is confirmed at once. Absent, the client confirms. */
  readonly paymentMethodId?: string | undefined;
  /**
   * P77: the payer is not present (a scheduled settlement charge). Only with a
   * saved method; Stripe then refuses rather than asking for 3-D Secure, which
   * surfaces as a `StripeCallError` of kind `card_declined` and code
   * `authentication_required`.
   */
  readonly offSession?: boolean | undefined;
  readonly idempotencyKey?: string | undefined;
  readonly metadata?: Readonly<Record<string, string>> | undefined;
}

/** A Connect transfer (P76 · a redeemed gift's payout), as this module reads it. */
export interface GatewayTransfer {
  readonly id: string;
  readonly amount: number;
  readonly currency: CurrencyCode;
  readonly destination: string;
}

export interface ReverseTransferArgs {
  /** The transfer (`tr_…`) to take back from. */
  readonly transferId: string;
  /** Minor units, positive. */
  readonly amount: number;
  readonly idempotencyKey?: string | undefined;
  readonly metadata?: Readonly<Record<string, string>> | undefined;
}

export interface GatewayTransferReversal {
  readonly id: string;
  readonly amount: number;
}

export interface CreateTransferArgs {
  /** The connected account (`acct_…`) to pay. */
  readonly destination: string;
  /** Minor units, positive. */
  readonly amount: number;
  readonly currency: CurrencyCode;
  readonly transferGroup?: string | undefined;
  readonly idempotencyKey?: string | undefined;
  readonly metadata?: Readonly<Record<string, string>> | undefined;
}

export interface GatewayConnectAccount {
  readonly id: string;
  readonly country: string;
  readonly defaultCurrency: CurrencyCode | null;
  readonly chargesEnabled: boolean;
  readonly payoutsEnabled: boolean;
  readonly detailsSubmitted: boolean;
  readonly currentlyDue: readonly string[];
}

/** What a plan's price looks like once it exists in Stripe. */
export interface GatewayPrice {
  readonly id: string;
  readonly amount: number;
  readonly currency: CurrencyCode;
}

export interface CreateSubscriptionArgs {
  readonly customerId: string;
  readonly priceId: string;
  readonly paymentMethodId?: string | undefined;
  /**
   * TASK-092c · every discount on the subscription, in the order Stripe applies
   * them: an intro offer's repeating discount, then a subscriber's coupon.
   */
  readonly couponIds?: readonly string[] | undefined;
  readonly trialDays?: number | undefined;
  /** TASK-092f · the item's quantity — a per-group plan's groups. Omitted is 1. */
  readonly quantity?: number | undefined;
  /** Passed to Stripe as its own idempotency key — see the adapter. */
  readonly idempotencyKey?: string | undefined;
  readonly metadata?: Readonly<Record<string, string>> | undefined;
}

export interface ChangeSubscriptionArgs {
  readonly subscriptionId: string;
  readonly priceId: string;
  readonly prorationBehavior: 'create_prorations' | 'none' | 'always_invoice';
  /**
   * TASK-092f · required, because Stripe sets an item's quantity to 1 when its
   * price changes unless a quantity is sent — so a plan change that forgot it
   * would bill a ten-group organizer for one.
   */
  readonly quantity: number;
}

/** TASK-092f · a new quantity on the existing item, price unchanged. */
export interface SetSubscriptionQuantityArgs {
  readonly subscriptionId: string;
  readonly quantity: number;
  readonly prorationBehavior: 'create_prorations' | 'none' | 'always_invoice';
}

/** P77: confirm an existing intent with a saved method (a settlement retry). */
export interface ConfirmPaymentIntentArgs {
  readonly paymentIntentId: string;
  readonly paymentMethodId: string;
  readonly offSession: boolean;
  readonly idempotencyKey?: string | undefined;
}

export interface StripeGatewayPort {
  /**
   * Whether the deployment is configured to talk to Stripe at all.
   *
   * `false` when `STRIPE_SECRET_KEY` is absent or is the placeholder from
   * `.env.example`. Every route that would charge answers 503 rather than
   * throwing a provider error, for the reason `geo.geocoder_provider = 'none'`
   * answers 503: a deployment that has not been given payment credentials is
   * not broken, it is not finished.
   */
  isConfigured(): boolean;

  /** Create (or return) the Stripe customer for an account. */
  ensureCustomer(args: {
    readonly userId: string;
    readonly existingCustomerId: string | null;
    readonly email?: string | undefined;
    readonly country?: string | undefined;
  }): Promise<string>;

  /** A SetupIntent client secret for Stripe Elements. The only thing a card flow needs. */
  createSetupIntent(customerId: string): Promise<string>;

  /**
   * Delete the customer at Stripe — `AUTH-6`'s reach into the processor.
   *
   * Deleting the customer cancels its subscriptions and detaches its payment
   * methods, which is why erasure does not have to do those first. Stripe keeps
   * the *charges* under its own retention, which is the same position JEIGER
   * takes with `transactions`.
   */
  deleteCustomer(customerId: string): Promise<void>;

  listPaymentMethods(customerId: string): Promise<readonly GatewayPaymentMethod[]>;
  detachPaymentMethod(paymentMethodId: string): Promise<void>;
  setDefaultPaymentMethod(customerId: string, paymentMethodId: string): Promise<void>;

  /**
   * The price object for a plan, created on demand and cached by the caller.
   *
   * JEIGER's `plans` table is the authority on price; Stripe needs an object to
   * bill against. `ensurePrice` is idempotent on the plan id + amount +
   * currency + interval, so a plan whose price changes gets a new Stripe price
   * rather than an edit — Stripe prices are immutable, which is the same reason
   * `fee_schedule` rows are.
   */
  ensurePrice(args: {
    readonly planId: string;
    readonly planName: string;
    readonly amount: number;
    readonly currency: CurrencyCode;
    readonly interval: PlanInterval;
  }): Promise<GatewayPrice>;

  createSubscription(args: CreateSubscriptionArgs): Promise<GatewaySubscription>;
  changeSubscription(args: ChangeSubscriptionArgs): Promise<GatewaySubscription>;
  /** TASK-092f · re-quantify the subscription's one item (a group count moved). */
  setSubscriptionQuantity(args: SetSubscriptionQuantityArgs): Promise<GatewaySubscription>;
  /** `atPeriodEnd: false` cancels now and is the console's path, not the subscriber's. */
  cancelSubscription(subscriptionId: string, atPeriodEnd: boolean): Promise<GatewaySubscription>;
  /** Feature map §29's snooze — Stripe's `pause_collection`. */
  pauseSubscription(subscriptionId: string, resumesAt: Date | null): Promise<GatewaySubscription>;
  resumeSubscription(subscriptionId: string): Promise<GatewaySubscription>;

  /** A dunning retry: ask Stripe to attempt the open invoice again. */
  payInvoice(invoiceId: string): Promise<GatewayInvoice>;
  fetchInvoice(invoiceId: string): Promise<GatewayInvoice>;
  /** Streams the hosted PDF. Used by the worker only. */
  fetchInvoicePdf(url: string): Promise<Buffer>;

  /**
   * A one-off charge — the first JEIGER raises outside a subscription (P68).
   * `payment_intent.*` webhooks advance its ledger row; the caller records the
   * row as `pending` *before* calling this, the LEDGER rule.
   */
  createPaymentIntent(args: CreatePaymentIntentArgs): Promise<GatewayPaymentIntent>;

  /**
   * P77: an intent as Stripe holds it now — how the pay page reuses an open
   * intent (the client secret is returned to a secret-key caller) rather than
   * creating a second one a stale tab could also pay.
   */
  retrievePaymentIntent(paymentIntentId: string): Promise<GatewayPaymentIntent>;

  /** P77: confirm an open intent with a saved method. */
  confirmPaymentIntent(args: ConfirmPaymentIntentArgs): Promise<GatewayPaymentIntent>;

  /**
   * P77: cancel an open intent, so a charge the platform no longer wants (an
   * event cancelled, a share recorded unpaid) cannot be paid from a tab left
   * open. Throws when Stripe refuses — typically because it already succeeded.
   */
  cancelPaymentIntent(paymentIntentId: string): Promise<GatewayPaymentIntent>;

  refund(args: {
    readonly paymentIntentId: string;
    /** Minor units; omitted refunds the whole charge. */
    readonly amount?: number | undefined;
    readonly reason?: 'duplicate' | 'fraudulent' | 'requested_by_customer' | undefined;
    readonly idempotencyKey?: string | undefined;
  }): Promise<GatewayRefund>;

  /**
   * Mirror a discount into Stripe so the thing that bills applies it — a JEIGER
   * coupon, or (TASK-092c) an intro offer's repeating discount.
   *
   * Keyed by `id`, which the caller derives from everything that decides the
   * discount: an existing Stripe coupon with that id is returned, so a retry, a
   * second pod or a second subscriber never creates a second one. Stripe counts
   * a repeating discount in **months**; the caller converts a plan's periods.
   */
  ensureCoupon(args: {
    readonly id: string;
    readonly name: string;
    readonly kind: 'pct' | 'fixed';
    readonly value: number;
    readonly currency: CurrencyCode | null;
    readonly duration: 'once' | 'repeating' | 'forever';
    readonly durationInMonths: number | null;
  }): Promise<string>;

  createConnectAccount(args: {
    readonly country: string;
    readonly email?: string | undefined;
    readonly defaultCurrency?: CurrencyCode | undefined;
    readonly metadata?: Readonly<Record<string, string>> | undefined;
  }): Promise<GatewayConnectAccount>;

  /** The Express onboarding link. Short-lived by construction; Stripe expires it. */
  createAccountLink(args: {
    readonly accountId: string;
    readonly refreshUrl: string;
    readonly returnUrl: string;
  }): Promise<string>;

  fetchConnectAccount(accountId: string): Promise<GatewayConnectAccount>;

  /**
   * Move platform funds to a connected account — PDD §13's "payout uses Stripe
   * Connect transfers minus commission" (P76 gifts first; P77's settlements
   * next). The caller records the `payout` row `pending` first and passes an
   * idempotency key derived from what is being paid for, so a retry can never
   * pay twice.
   */
  createTransfer(args: CreateTransferArgs): Promise<GatewayTransfer>;

  /**
   * TASK-340 · take part or all of a transfer back from the connected account.
   * The provider refuses when the account no longer holds the money, or when
   * more is asked than is left on the transfer — the caller then carries the
   * amount as a debt against the payee's later payouts.
   */
  reverseTransfer(args: ReverseTransferArgs): Promise<GatewayTransferReversal>;
}

/**
 * Stripe answered, and the answer was an error the caller should see.
 *
 * Wrapped rather than propagated, for the reason every provider adapter in this
 * repository wraps: a `StripeCardError` reaching a controller would serialise
 * the vendor's shape — request ids, a `raw` object, sometimes a decline code
 * that is meant for the merchant rather than the cardholder — into a response
 * body. `declineCode` is carried through deliberately, because "your card was
 * declined" without it is a support ticket.
 */
export class StripeCallError extends Error {
  constructor(
    readonly operation: string,
    message: string,
    readonly kind: 'card_declined' | 'invalid_request' | 'rate_limited' | 'provider' = 'provider',
    readonly declineCode: string | null = null,
    /**
     * P77: what Stripe attached to a card error — the intent it left in
     * `requires_payment_method`, and the error code (`authentication_required`
     * for an off-session charge that needs 3-D Secure). Ids and codes only.
     */
    readonly details: { readonly paymentIntentId?: string; readonly code?: string } = {},
  ) {
    super(message);
    this.name = 'StripeCallError';
  }
}

/** The deployment has no usable Stripe credentials. Every charging route answers 503. */
export class StripeNotConfiguredError extends Error {
  constructor() {
    super(
      'This deployment has no Stripe credentials. Set STRIPE_SECRET_KEY (and STRIPE_WEBHOOK_SECRET) to take payments.',
    );
    this.name = 'StripeNotConfiguredError';
  }
}
