/**
 * The real `STRIPE_GATEWAY`, over `stripe@23.0.1` (API version `2026-09-30.endive`).
 *
 * Every call in this file was written against the installed type definitions
 * rather than from memory, and two of them are not what an older habit would
 * write:
 *
 * - **`current_period_start` / `current_period_end` are not on `Subscription`.**
 *   Since API version `2026-08-26.dahlia` (still so in `2026-09-30.endive`)
 *   they live on each `SubscriptionItem`, and `Subscription.items` is a
 *   paginated list. {@link periodOf} reads them off
 *   the first item, which is the only item every subscription this module
 *   creates has. A build that read the top-level fields would compile against
 *   `any` and hand every caller `undefined`.
 * - **An invoice's tax is `total_taxes[]`, not a `tax` field**, and its credit
 *   is the customer balance Stripe applied — `starting_balance - ending_balance`
 *   when that is positive. Both are feature map §28 columns ("taxes",
 *   "credits") and neither is a single field any more.
 *
 * ## Boot never depends on Stripe being reachable
 *
 * The same rule CLAUDE.md sets for every store client: construct, log, carry
 * on. The `Stripe` object performs no I/O in its constructor, so there is
 * nothing to fail — but {@link isConfigured} exists so a deployment with no
 * credentials answers 503 on the routes that would charge instead of throwing a
 * provider error from inside a request. The placeholder from `.env.example` is
 * treated as absent, because a key that says `replace_me` is not a key, and so
 * is any value not shaped like a secret or restricted key (TASK-146).
 *
 * ## Credentials Stripe refuses are "not configured" too
 *
 * A well-formed key Stripe does not accept (revoked, from another account, or
 * a made-up stand-in) can only be found by asking. Its 401/403 becomes
 * `StripeNotConfiguredError` rather than a provider fault, so every charging
 * route answers its 503 refusal (`payments_unavailable` on a gift) and never a
 * 500 — and nothing has been charged, because no call that moves money succeeds
 * with a refused key (TASK-146, PRD §12 q1238).
 *
 * ## Idempotency reaches Stripe
 *
 * The platform's own `Idempotency-Key` header is honoured by the global
 * interceptor and is a *JEIGER* guarantee: a replayed request returns the
 * recorded response without re-running the handler. That is not the same
 * guarantee as Stripe's, which protects against a retry that reaches Stripe
 * after JEIGER's own attempt timed out. Both are needed, so the key is passed
 * through on every call that moves money — `createSubscription` and `refund`.
 * A subscription created twice is the single most expensive bug this module
 * could have.
 *
 * ## Network retries are off
 *
 * `maxNetworkRetries: 0`. Stripe's client retries idempotently by default,
 * which is correct for its own reliability and wrong inside a request that has
 * its own timeout budget: two silent 80-second attempts is a request that times
 * out upstream while the charge succeeds. Retrying is BullMQ's job here, where
 * it is visible and bounded — the same reason the store clients do not retry in
 * band either.
 */

import { Injectable, Logger } from '@nestjs/common';
import { Stripe } from 'stripe';
import { PLAN_DURATIONS, type CurrencyCode, type PlanInterval } from '@jeiger/contracts';

import { EnvService } from '../../../env/env.service.js';
import {
  StripeCallError,
  StripeNotConfiguredError,
  type ChangeSubscriptionArgs,
  type SetSubscriptionQuantityArgs,
  type ConfirmPaymentIntentArgs,
  type CreatePaymentIntentArgs,
  type CreateTransferArgs,
  type GatewayTransferReversal,
  type ReverseTransferArgs,
  type CreateSubscriptionArgs,
  type GatewayConnectAccount,
  type GatewayInvoice,
  type GatewayPaymentIntent,
  type GatewayPaymentMethod,
  type GatewayPrice,
  type GatewayRefund,
  type GatewaySubscription,
  type GatewayTransfer,
  type StripeGatewayPort,
} from './stripe.gateway.js';

/**
 * Values `.env.example` ships so the schema validates on a clean checkout.
 *
 * Treated as absent rather than tried: a request to Stripe with
 * `sk_test_replace_me` returns a 401 that reads like an outage, and a developer
 * who has not been given keys should see "not configured" instead.
 */
const PLACEHOLDER_KEYS = new Set(['sk_test_replace_me', 'whsec_replace_me', 'ca_replace_me']);

/**
 * What a Stripe secret (`sk_`) or restricted (`rk_`) key looks like, test or
 * live. Anything else is not a key Stripe could accept (TASK-146).
 */
const SECRET_KEY_SHAPE = /^(?:sk|rk)_(?:test|live)_[0-9A-Za-z]{16,}$/u;

/** Stripe timestamps are seconds since the epoch, or null. */
function instant(seconds: number | null | undefined): Date | null {
  return seconds === null || seconds === undefined ? null : new Date(seconds * 1_000);
}

@Injectable()
export class StripeClient implements StripeGatewayPort {
  private readonly logger = new Logger(StripeClient.name);
  private readonly stripe: Stripe | null;

  constructor(private readonly env: EnvService) {
    const key = this.env.get('STRIPE_SECRET_KEY');
    if (key.length === 0 || PLACEHOLDER_KEYS.has(key)) {
      this.stripe = null;
      this.logger.warn(
        'STRIPE_SECRET_KEY is unset or is the .env.example placeholder; every charging route will answer 503.',
      );
      return;
    }
    if (!SECRET_KEY_SHAPE.test(key)) {
      this.stripe = null;
      this.logger.warn(
        'STRIPE_SECRET_KEY is not shaped like a Stripe secret key (sk_/rk_, test or live); every charging route will answer 503.',
      );
      return;
    }

    this.stripe = new Stripe(key, {
      // Pinned to the version these types describe. Omitting it would let
      // Stripe use the account's default, which can differ per environment and
      // would make `Subscription.items[].current_period_end` present in one and
      // absent in another.
      // TASK-191: endive, the version of the prod webhook destination (its
      // Snapshot payloads are rendered in it), and the literal stripe@23.0.1's
      // `LatestApiVersion` type accepts.
      apiVersion: '2026-09-30.endive',
      typescript: true,
      maxNetworkRetries: 0,
      timeout: 20_000,
      appInfo: { name: 'JEIGER', url: 'https://jeiger.com' },
    });
  }

  isConfigured(): boolean {
    return this.stripe !== null;
  }

  /** Every call goes through here, so no method has to remember the 503 case. */
  private client(): Stripe {
    if (this.stripe === null) throw new StripeNotConfiguredError();
    return this.stripe;
  }

  async ensureCustomer(args: {
    readonly userId: string;
    readonly existingCustomerId: string | null;
    readonly email?: string | undefined;
    readonly country?: string | undefined;
  }): Promise<string> {
    if (args.existingCustomerId !== null) return args.existingCustomerId;

    return this.call('customers.create', async () => {
      const customer = await this.client().customers.create(
        {
          ...(args.email === undefined ? {} : { email: args.email }),
          // The account id, so a Stripe dashboard user can find the JEIGER
          // account and a reconciliation can go the other way. No name, no
          // address: JEIGER does not hold them and must not start.
          metadata: { jeiger_user_id: args.userId },
        },
        // Stripe's own key, derived from the account: a retried registration
        // cannot produce two customers for one person.
        { idempotencyKey: `customer:${args.userId}` },
      );
      return customer.id;
    });
  }

  async createSetupIntent(customerId: string): Promise<string> {
    return this.call('setupIntents.create', async () => {
      const intent = await this.client().setupIntents.create({
        customer: customerId,
        // `off_session`: the saved method is for renewals the subscriber is not
        // present for, which is what a subscription is. Saving it as
        // `on_session` would make every renewal require authentication.
        usage: 'off_session',
        automatic_payment_methods: { enabled: true },
      });

      if (intent.client_secret === null) {
        throw new StripeCallError(
          'setupIntents.create',
          'Stripe returned a SetupIntent with no client secret.',
        );
      }
      return intent.client_secret;
    });
  }

  async deleteCustomer(customerId: string): Promise<void> {
    await this.call('customers.del', async () => this.client().customers.del(customerId));
  }

  async listPaymentMethods(customerId: string): Promise<readonly GatewayPaymentMethod[]> {
    return this.call('customers.listPaymentMethods', async () => {
      const page = await this.client().customers.listPaymentMethods(customerId, { limit: 50 });
      return page.data.map(toGatewayPaymentMethod);
    });
  }

  async detachPaymentMethod(paymentMethodId: string): Promise<void> {
    await this.call('paymentMethods.detach', async () =>
      this.client().paymentMethods.detach(paymentMethodId),
    );
  }

  async setDefaultPaymentMethod(customerId: string, paymentMethodId: string): Promise<void> {
    await this.call('customers.update', async () =>
      this.client().customers.update(customerId, {
        invoice_settings: { default_payment_method: paymentMethodId },
      }),
    );
  }

  async ensurePrice(args: {
    readonly planId: string;
    readonly planName: string;
    readonly amount: number;
    readonly currency: CurrencyCode;
    readonly interval: PlanInterval;
  }): Promise<GatewayPrice> {
    return this.call('prices.create', async () => {
      const recurring = recurringFor(args.interval);
      const price = await this.client().prices.create(
        {
          unit_amount: args.amount,
          currency: args.currency.toLowerCase(),
          product_data: { name: args.planName },
          ...(recurring === null ? {} : { recurring }),
          metadata: { jeiger_plan_id: args.planId },
        },
        /*
         * Keyed on everything that decides the price, so re-running this for an
         * unchanged plan returns the same object and a plan whose price changed
         * gets a new one. Stripe prices are immutable — the same property
         * `fee_schedule` rows have, and for the same reason.
         */
        {
          idempotencyKey: `price:${args.planId}:${args.amount}:${args.currency}:${args.interval}`,
        },
      );

      return {
        id: price.id,
        amount: price.unit_amount ?? args.amount,
        currency: (price.currency.toUpperCase() as CurrencyCode) ?? args.currency,
      };
    });
  }

  async createSubscription(args: CreateSubscriptionArgs): Promise<GatewaySubscription> {
    return this.call('subscriptions.create', async () => {
      const subscription = await this.client().subscriptions.create(
        {
          customer: args.customerId,
          items: [
            {
              price: args.priceId,
              ...(args.quantity === undefined ? {} : { quantity: args.quantity }),
            },
          ],
          ...(args.paymentMethodId === undefined
            ? {}
            : { default_payment_method: args.paymentMethodId }),
          ...(args.couponIds === undefined || args.couponIds.length === 0
            ? {}
            : { discounts: args.couponIds.map((coupon) => ({ coupon })) }),
          ...(args.trialDays === undefined || args.trialDays === 0
            ? {}
            : { trial_period_days: args.trialDays }),
          // The latest invoice's PaymentIntent comes back on the same response,
          // so a 3-D Secure challenge is known without a second round trip.
          expand: ['latest_invoice.payments'],
          ...(args.metadata === undefined ? {} : { metadata: { ...args.metadata } }),
        },
        args.idempotencyKey === undefined ? {} : { idempotencyKey: args.idempotencyKey },
      );
      return toGatewaySubscription(subscription);
    });
  }

  async changeSubscription(args: ChangeSubscriptionArgs): Promise<GatewaySubscription> {
    return this.call('subscriptions.update', async () => {
      const stripe = this.client();
      const existing = await stripe.subscriptions.retrieve(args.subscriptionId);
      const item = existing.items.data[0];
      if (item === undefined) {
        throw new StripeCallError(
          'subscriptions.update',
          `Subscription ${args.subscriptionId} has no items to change.`,
          'invalid_request',
        );
      }

      const updated = await stripe.subscriptions.update(args.subscriptionId, {
        // `id` on the item and no `deleted` flag: this *replaces* the price on
        // the existing line rather than adding a second one, which is what
        // makes an upgrade one subscription instead of two.
        items: [{ id: item.id, price: args.priceId, quantity: args.quantity }],
        proration_behavior: args.prorationBehavior,
      });
      return toGatewaySubscription(updated);
    });
  }

  async setSubscriptionQuantity(args: SetSubscriptionQuantityArgs): Promise<GatewaySubscription> {
    return this.call('subscriptions.update', async () => {
      const stripe = this.client();
      const existing = await stripe.subscriptions.retrieve(args.subscriptionId);
      const item = existing.items.data[0];
      if (item === undefined) {
        throw new StripeCallError(
          'subscriptions.update',
          `Subscription ${args.subscriptionId} has no items to re-quantify.`,
          'invalid_request',
        );
      }
      // `id` and no `price`: the same line, a new quantity. Proration follows
      // the same config row a plan change does.
      const updated = await stripe.subscriptions.update(args.subscriptionId, {
        items: [{ id: item.id, quantity: args.quantity }],
        proration_behavior: args.prorationBehavior,
      });
      return toGatewaySubscription(updated);
    });
  }

  async cancelSubscription(
    subscriptionId: string,
    atPeriodEnd: boolean,
  ): Promise<GatewaySubscription> {
    return this.call('subscriptions.cancel', async () => {
      const stripe = this.client();
      const result = atPeriodEnd
        ? await stripe.subscriptions.update(subscriptionId, { cancel_at_period_end: true })
        : await stripe.subscriptions.cancel(subscriptionId);
      return toGatewaySubscription(result);
    });
  }

  async pauseSubscription(
    subscriptionId: string,
    resumesAt: Date | null,
  ): Promise<GatewaySubscription> {
    return this.call('subscriptions.pause', async () => {
      const updated = await this.client().subscriptions.update(subscriptionId, {
        pause_collection: {
          // `void`: no invoices are generated while paused, so a snooze does
          // not produce a bill for the paused months when it resumes.
          // `keep_as_draft` would, which is not what "snooze" means.
          behavior: 'void',
          ...(resumesAt === null ? {} : { resumes_at: Math.floor(resumesAt.getTime() / 1_000) }),
        },
      });
      return toGatewaySubscription(updated);
    });
  }

  async resumeSubscription(subscriptionId: string): Promise<GatewaySubscription> {
    return this.call('subscriptions.resume', async () => {
      const updated = await this.client().subscriptions.update(subscriptionId, {
        pause_collection: '',
      });
      return toGatewaySubscription(updated);
    });
  }

  async payInvoice(invoiceId: string): Promise<GatewayInvoice> {
    return this.call('invoices.pay', async () => {
      const invoice = await this.client().invoices.pay(invoiceId);
      return toGatewayInvoice(invoice);
    });
  }

  async fetchInvoice(invoiceId: string): Promise<GatewayInvoice> {
    return this.call('invoices.retrieve', async () => {
      const invoice = await this.client().invoices.retrieve(invoiceId);
      return toGatewayInvoice(invoice);
    });
  }

  /**
   * Stream Stripe's hosted PDF.
   *
   * A bare `fetch` rather than a Stripe SDK call, because `invoice_pdf` is a
   * signed URL on Stripe's *file* host and is not an API resource. The URL is
   * only ever one this process read from a verified invoice object, never one
   * that arrived in a request — an SSRF guard is unnecessary because there is
   * no user-supplied input on this path, and the host is asserted anyway so a
   * future caller cannot make it one.
   */
  async fetchInvoicePdf(url: string): Promise<Buffer> {
    const parsed = new URL(url);
    if (!parsed.hostname.endsWith('.stripe.com')) {
      throw new StripeCallError(
        'invoices.pdf',
        `Refusing to fetch an invoice PDF from ${parsed.hostname}.`,
        'invalid_request',
      );
    }

    const response = await fetch(parsed, {
      headers: { authorization: `Bearer ${this.env.get('STRIPE_SECRET_KEY')}` },
    });
    if (!response.ok) {
      throw new StripeCallError(
        'invoices.pdf',
        `Stripe answered ${response.status} for the invoice PDF.`,
      );
    }
    return Buffer.from(await response.arrayBuffer());
  }

  async createPaymentIntent(args: CreatePaymentIntentArgs): Promise<GatewayPaymentIntent> {
    return this.call('paymentIntents.create', async () => {
      const intent = await this.client().paymentIntents.create(
        {
          amount: args.amount,
          currency: args.currency.toLowerCase(),
          ...(args.customerId === undefined ? {} : { customer: args.customerId }),
          // Redirect-based methods would need a `return_url` this API has no
          // page for; a card or wallet confirms in place.
          automatic_payment_methods: { enabled: true, allow_redirects: 'never' },
          ...(args.paymentMethodId === undefined
            ? {}
            : {
                payment_method: args.paymentMethodId,
                confirm: true,
                // P77: a scheduled settlement charge. Stripe allows it only with
                // `confirm: true`, which the line above sets.
                ...(args.offSession === true ? { off_session: true } : {}),
              }),
          ...(args.metadata === undefined ? {} : { metadata: { ...args.metadata } }),
        },
        args.idempotencyKey === undefined ? {} : { idempotencyKey: args.idempotencyKey },
      );
      return toIntent(intent);
    });
  }

  async retrievePaymentIntent(paymentIntentId: string): Promise<GatewayPaymentIntent> {
    return this.call('paymentIntents.retrieve', async () =>
      toIntent(await this.client().paymentIntents.retrieve(paymentIntentId)),
    );
  }

  async confirmPaymentIntent(args: ConfirmPaymentIntentArgs): Promise<GatewayPaymentIntent> {
    return this.call('paymentIntents.confirm', async () =>
      toIntent(
        await this.client().paymentIntents.confirm(
          args.paymentIntentId,
          { payment_method: args.paymentMethodId, off_session: args.offSession },
          args.idempotencyKey === undefined ? {} : { idempotencyKey: args.idempotencyKey },
        ),
      ),
    );
  }

  async cancelPaymentIntent(paymentIntentId: string): Promise<GatewayPaymentIntent> {
    return this.call('paymentIntents.cancel', async () =>
      toIntent(
        await this.client().paymentIntents.cancel(paymentIntentId, {
          cancellation_reason: 'abandoned',
        }),
      ),
    );
  }

  async reverseTransfer(args: ReverseTransferArgs): Promise<GatewayTransferReversal> {
    return this.call('transfers.createReversal', async () => {
      const reversal = await this.client().transfers.createReversal(
        args.transferId,
        {
          amount: args.amount,
          ...(args.metadata === undefined ? {} : { metadata: { ...args.metadata } }),
        },
        args.idempotencyKey === undefined ? {} : { idempotencyKey: args.idempotencyKey },
      );
      return { id: reversal.id, amount: reversal.amount };
    });
  }

  async createTransfer(args: CreateTransferArgs): Promise<GatewayTransfer> {
    return this.call('transfers.create', async () => {
      const transfer = await this.client().transfers.create(
        {
          amount: args.amount,
          currency: args.currency.toLowerCase(),
          destination: args.destination,
          ...(args.transferGroup === undefined ? {} : { transfer_group: args.transferGroup }),
          ...(args.metadata === undefined ? {} : { metadata: { ...args.metadata } }),
        },
        args.idempotencyKey === undefined ? {} : { idempotencyKey: args.idempotencyKey },
      );
      return {
        id: transfer.id,
        amount: transfer.amount,
        currency: transfer.currency.toUpperCase() as CurrencyCode,
        destination:
          typeof transfer.destination === 'string'
            ? transfer.destination
            : (transfer.destination?.id ?? args.destination),
      };
    });
  }

  async refund(args: {
    readonly paymentIntentId: string;
    readonly amount?: number | undefined;
    readonly reason?: 'duplicate' | 'fraudulent' | 'requested_by_customer' | undefined;
    readonly idempotencyKey?: string | undefined;
  }): Promise<GatewayRefund> {
    return this.call('refunds.create', async () => {
      const refund = await this.client().refunds.create(
        {
          payment_intent: args.paymentIntentId,
          ...(args.amount === undefined ? {} : { amount: args.amount }),
          ...(args.reason === undefined ? {} : { reason: args.reason }),
        },
        args.idempotencyKey === undefined ? {} : { idempotencyKey: args.idempotencyKey },
      );

      return {
        id: refund.id,
        amount: refund.amount,
        currency: refund.currency.toUpperCase() as CurrencyCode,
        status: refund.status ?? 'pending',
      };
    });
  }

  async ensureCoupon(args: {
    readonly id: string;
    readonly name: string;
    readonly kind: 'pct' | 'fixed';
    readonly value: number;
    readonly currency: CurrencyCode | null;
    readonly duration: 'once' | 'repeating' | 'forever';
    readonly durationInMonths: number | null;
  }): Promise<string> {
    return this.call('coupons.create', async () => {
      const stripe = this.client();
      /*
       * TASK-092c · the id is the key. A Stripe idempotency key lives 24 hours,
       * so it cannot be what stops a second coupon being created next week; the
       * coupon's own id can, and a retrieve that finds it is the whole of the
       * "already mirrored" case.
       */
      try {
        return (await stripe.coupons.retrieve(args.id)).id;
      } catch (error) {
        if (
          !(error instanceof Stripe.errors.StripeInvalidRequestError) ||
          error.code !== 'resource_missing'
        ) {
          throw error;
        }
      }
      const coupon = await stripe.coupons.create(
        {
          id: args.id,
          // JEIGER stores a percentage in basis points; Stripe wants a
          // percentage. The division is the only place a fraction appears in
          // this module, and it is on the way *out* to a vendor that models it
          // that way — nothing downstream of it is JEIGER's arithmetic.
          ...(args.kind === 'pct'
            ? { percent_off: args.value / 100 }
            : { amount_off: args.value, currency: (args.currency ?? 'USD').toLowerCase() }),
          duration: args.duration,
          ...(args.duration !== 'repeating' || args.durationInMonths === null
            ? {}
            : { duration_in_months: args.durationInMonths }),
          name: args.name,
        },
        { idempotencyKey: `coupon:${args.id}` },
      );
      return coupon.id;
    });
  }

  async createConnectAccount(args: {
    readonly country: string;
    readonly email?: string | undefined;
    readonly defaultCurrency?: CurrencyCode | undefined;
    readonly metadata?: Readonly<Record<string, string>> | undefined;
  }): Promise<GatewayConnectAccount> {
    return this.call('accounts.create', async () => {
      const account = await this.client().accounts.create({
        type: 'express',
        country: args.country,
        ...(args.email === undefined ? {} : { email: args.email }),
        ...(args.defaultCurrency === undefined
          ? {}
          : { default_currency: args.defaultCurrency.toLowerCase() }),
        capabilities: { transfers: { requested: true } },
        ...(args.metadata === undefined ? {} : { metadata: { ...args.metadata } }),
      });
      return toGatewayConnectAccount(account);
    });
  }

  async createAccountLink(args: {
    readonly accountId: string;
    readonly refreshUrl: string;
    readonly returnUrl: string;
  }): Promise<string> {
    return this.call('accountLinks.create', async () => {
      const link = await this.client().accountLinks.create({
        account: args.accountId,
        refresh_url: args.refreshUrl,
        return_url: args.returnUrl,
        type: 'account_onboarding',
      });
      return link.url;
    });
  }

  async fetchConnectAccount(accountId: string): Promise<GatewayConnectAccount> {
    return this.call('accounts.retrieve', async () => {
      const account = await this.client().accounts.retrieve(accountId);
      return toGatewayConnectAccount(account);
    });
  }

  /**
   * Wrap every Stripe error so a vendor shape never reaches a response body.
   *
   * `StripeCardError` keeps its `decline_code`, because "your card was
   * declined" without it is a support ticket; everything else is reduced to a
   * kind and a message.
   */
  private async call<T>(operation: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof StripeCallError || error instanceof StripeNotConfiguredError)
        throw error;

      if (error instanceof Stripe.errors.StripeCardError) {
        throw new StripeCallError(
          operation,
          error.message,
          'card_declined',
          // `?? null` is not enough, and P35 found out the hard way: the SDK's
          // `StripeCardError` constructor does `raw.decline_code ?? ''`, so the
          // field is an **empty string** when Stripe sent none and the nullish
          // coalescing never fires. A caller branching on `declineCode !== null`
          // would then render an empty reason as a present one.
          error.decline_code.length === 0 ? null : error.decline_code,
          {
            ...(error.payment_intent?.id === undefined
              ? {}
              : { paymentIntentId: error.payment_intent.id }),
            ...(error.code === undefined ? {} : { code: error.code }),
          },
        );
      }
      if (error instanceof Stripe.errors.StripeInvalidRequestError) {
        throw new StripeCallError(operation, error.message, 'invalid_request');
      }
      if (error instanceof Stripe.errors.StripeRateLimitError) {
        throw new StripeCallError(operation, error.message, 'rate_limited');
      }
      // TASK-146: Stripe refused this deployment's key. Not a provider fault and
      // not the caller's: the deployment cannot take payments, so the route
      // answers its "not configured" 503. Logged, because only an operator can fix it.
      if (
        error instanceof Stripe.errors.StripeAuthenticationError ||
        error instanceof Stripe.errors.StripePermissionError
      ) {
        this.logger.error(
          `${operation}: Stripe refused this deployment's credentials (${error.type})`,
        );
        throw new StripeNotConfiguredError();
      }

      this.logger.error(
        `${operation} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw new StripeCallError(operation, 'The payment provider could not be reached.');
    }
  }
}

/** A PaymentIntent as this module reads it. The client secret is never logged. */
function toIntent(intent: Stripe.PaymentIntent): GatewayPaymentIntent {
  return {
    id: intent.id,
    status: intent.status,
    clientSecret: intent.client_secret,
    amount: intent.amount,
  };
}

/**
 * A plan interval as Stripe's recurring shape — the duration catalogue
 * (`PLAN_DURATIONS`) as Stripe spells it, so a 3-month bundle bills every three
 * months (`interval_count: 3`) rather than being a separate product.
 *
 * `lifetime` returns `null` — a one-off price, not a recurring one. Nothing
 * subscribes to one (Stripe refuses a subscription on it, and
 * `SubscriptionService` refuses first with `one_off_plan`); a lifetime plan is
 * a PaymentIntent (`LifetimePurchaseService`, TASK-092b).
 */
export function recurringFor(
  interval: PlanInterval,
): { interval: 'week' | 'month' | 'year'; interval_count: number } | null {
  const duration = PLAN_DURATIONS[interval];
  return duration === null ? null : { interval: duration.unit, interval_count: duration.count };
}

/** The billing period, which lives on the item rather than the subscription. */
function periodOf(subscription: Stripe.Subscription): {
  start: Date | null;
  end: Date | null;
} {
  const item = subscription.items.data[0];
  if (item === undefined) return { start: null, end: null };
  return { start: instant(item.current_period_start), end: instant(item.current_period_end) };
}

function toGatewaySubscription(subscription: Stripe.Subscription): GatewaySubscription {
  const period = periodOf(subscription);
  const latestInvoice = subscription.latest_invoice;

  return {
    id: subscription.id,
    customerId:
      typeof subscription.customer === 'string' ? subscription.customer : subscription.customer.id,
    status: subscription.status,
    currentPeriodStart: period.start,
    currentPeriodEnd: period.end,
    trialEnd: instant(subscription.trial_end),
    cancelAtPeriodEnd: subscription.cancel_at_period_end,
    currency: subscription.currency.toUpperCase() as CurrencyCode,
    latestInvoiceId:
      latestInvoice === null
        ? null
        : typeof latestInvoice === 'string'
          ? latestInvoice
          : (latestInvoice.id ?? null),
  };
}

function toGatewayPaymentMethod(method: Stripe.PaymentMethod): GatewayPaymentMethod {
  const card = method.card ?? null;
  return {
    id: method.id,
    kind: method.type,
    brand: card?.brand ?? null,
    last4: card?.last4 ?? null,
    expMonth: card?.exp_month ?? null,
    expYear: card?.exp_year ?? null,
  };
}

function toGatewayInvoice(invoice: Stripe.Invoice): GatewayInvoice {
  const parent = invoice.parent?.subscription_details?.subscription ?? null;

  /*
   * Feature map §28's "taxes" and "credits", neither of which is a single field.
   *
   * Tax is the sum of `total_taxes[]`. Credit is the customer balance Stripe
   * consumed — `starting_balance - ending_balance` — floored at zero, because a
   * *negative* difference means the invoice added to the balance rather than
   * drew on it, and that is not a credit applied.
   */
  const taxAmount = (invoice.total_taxes ?? []).reduce((total, tax) => total + tax.amount, 0);
  const creditAmount = Math.max(0, invoice.starting_balance - (invoice.ending_balance ?? 0));

  return {
    id: invoice.id ?? '',
    number: invoice.number,
    customerId:
      typeof invoice.customer === 'string' ? invoice.customer : (invoice.customer?.id ?? null),
    subscriptionId: typeof parent === 'string' ? parent : (parent?.id ?? null),
    status: invoice.status ?? 'draft',
    amountDue: invoice.amount_due,
    amountPaid: invoice.amount_paid,
    taxAmount,
    creditAmount,
    currency: invoice.currency.toUpperCase() as CurrencyCode,
    periodStart: instant(invoice.period_start),
    periodEnd: instant(invoice.period_end),
    pdfUrl: invoice.invoice_pdf ?? null,
  };
}

function toGatewayConnectAccount(account: Stripe.Account): GatewayConnectAccount {
  return {
    id: account.id,
    country: (account.country ?? '').toUpperCase(),
    defaultCurrency:
      account.default_currency === undefined
        ? null
        : (account.default_currency.toUpperCase() as CurrencyCode),
    chargesEnabled: account.charges_enabled ?? false,
    payoutsEnabled: account.payouts_enabled ?? false,
    detailsSubmitted: account.details_submitted ?? false,
    currentlyDue: account.requirements?.currently_due ?? [],
  };
}
