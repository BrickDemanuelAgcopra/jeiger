/* oxlint-disable no-await-in-loop -- in-memory fakes whose methods are `async`
   only because the real ones are. The loops await nothing that touches a
   socket, so `Promise.all` would buy nothing and would make the ordering the
   tests assert on nondeterministic. */
/**
 * In-memory stand-ins for everything `modules/commerce` and
 * `modules/monetization` reach outside themselves.
 *
 * The arrangement `test/modules/trust/support/trust-fakes.ts` established, and
 * for its reason: every dependency these modules have *is* a narrow surface in
 * production — `ConfigStore.get`, `FEE_ENGINE.resolveFee`,
 * `RESTRICTIONS.isRestricted`, `SUBSCRIPTION_WRITER.project`,
 * `PLAN_PRICING.priceFor`, `NotificationsService.trigger`, `QueueService.add`
 * — which is what makes each of these a few lines rather than a Testcontainers
 * boot. The integration suite covers the SQL and the triggers; these cover the
 * rules.
 *
 * **`FakeStripeGateway` is the one that carries weight.** This repository has
 * no Stripe test keys, so it is what the unit *and* integration suites run
 * against. It models Stripe's *behaviour* — idempotency keys returning the same
 * object, a subscription's period living on the item, a card that declines when
 * told to — rather than re-implementing its types, which is exactly what the
 * `STRIPE_GATEWAY` port exists to make possible.
 *
 * It deliberately does **not** fake signature verification: that is a security
 * control, and `StripeWebhookController` calls the real
 * `Stripe.webhooks.constructEvent` in every environment including this one.
 * {@link signedStripeDelivery} produces a genuinely signed payload for it.
 */

import { Stripe } from 'stripe';
import type {
  BillingStore,
  CurrencyCode,
  FeatureAudience,
  ProviderSubscriptionState,
  PlanInterval,
} from '@jeiger/contracts';

import { OrganizerSeatsService } from '../../../../src/modules/commerce/subscriptions/organizer-seats.service.js';
import type { SubscriptionStore } from '../../../../src/modules/commerce/subscriptions/subscription.store.js';
import type { OrganizerGroupsPort } from '../../../../src/modules/group/organizer-groups.port.js';

import type {
  ChangeSubscriptionArgs,
  SetSubscriptionQuantityArgs,
  ConfirmPaymentIntentArgs,
  CreatePaymentIntentArgs,
  CreateSubscriptionArgs,
  GatewayConnectAccount,
  GatewayInvoice,
  GatewayPaymentIntent,
  GatewayPaymentMethod,
  GatewayPrice,
  GatewayRefund,
  GatewaySubscription,
  GatewayTransfer,
  CreateTransferArgs,
  GatewayTransferReversal,
  ReverseTransferArgs,
  StripeGatewayPort,
} from '../../../../src/modules/commerce/stripe/stripe.gateway.js';
import { StripeCallError } from '../../../../src/modules/commerce/stripe/stripe.gateway.js';
import type {
  PlanPricingPort,
  PriceQuoteContext,
  ResolvedPlanPrice,
  StorePlan,
} from '../../../../src/modules/entitlement/subscriptions/plan-pricing.port.js';
import type {
  SubscriptionWriteResult,
  SubscriptionWriterPort,
} from '../../../../src/modules/entitlement/subscriptions/subscription-writer.port.js';

export { fakeConfig, FakeConfigStore } from '../../business/support/fakes.js';

export const ALICE = 'aaaaaaaa-2626-4626-8626-262626262626';
export const BOB = 'bbbbbbbb-2626-4626-8626-262626262626';
export const ADMIN = 'cccccccc-2626-4626-8626-262626262626';
export const PREMIUM_PLAN = 'dddddddd-2626-4626-8626-262626262626';
export const PLUS_PLAN = 'eeeeeeee-2626-4626-8626-262626262626';
export const BUSINESS = 'ffffffff-2626-4626-8626-262626262626';
export const TXN = '11111111-2626-4626-8626-262626262626';

/** A `DataSource` whose `transaction` just runs the callback. */
export const fakeDataSource = () =>
  ({
    transaction: async <T>(work: (manager: unknown) => Promise<T> | T): Promise<T> => work({}),
  }) as never;

/*
 * ---------------------------------------------------------------------------
 * Stripe
 * ---------------------------------------------------------------------------
 */

/** A Stripe webhook secret that is structurally real, for signing test payloads. */
export const TEST_WEBHOOK_SECRET = 'whsec_jeiger_test_secret_for_signature_verification';

/**
 * A payload and the `stripe-signature` header that actually verifies against it.
 *
 * `Stripe.webhooks.generateTestHeaderString` is the library's own signer, so a
 * test using this exercises the real HMAC and the real timestamp tolerance —
 * which is the half of the webhook path most worth proving and the half a faked
 * gateway would have skipped.
 */
export function signedStripeDelivery(event: Record<string, unknown>): {
  readonly body: string;
  readonly signature: string;
} {
  const body = JSON.stringify(event);
  return {
    body,
    signature: Stripe.webhooks.generateTestHeaderString({
      payload: body,
      secret: TEST_WEBHOOK_SECRET,
    }),
  };
}

/** A Stripe event envelope, with only the fields the handlers read. */
export function stripeEvent(
  type: string,
  object: Record<string, unknown>,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: `evt_${type.replaceAll('.', '_')}_1`,
    object: 'event',
    // The prod destination's version (TASK-191): a Snapshot payload is
    // rendered in the destination's API version, not the SDK's.
    api_version: '2026-09-30.endive',
    livemode: false,
    type,
    created: Math.floor(Date.now() / 1_000),
    data: { object },
    ...overrides,
  };
}

/**
 * Stripe, as far as this module is concerned.
 *
 * Every method records what it was asked and answers something shaped like the
 * real response. Two behaviours are modelled rather than stubbed because the
 * code under test depends on them:
 *
 * - **idempotency keys** — the same key returns the same object, which is what
 *   makes "a double-submitted checkout charges once" testable;
 * - **declines** — `declineNext()` makes the next charge throw a
 *   `StripeCallError` of kind `card_declined`, which is what the dunning path
 *   is built around.
 */
export class FakeStripeGateway implements StripeGatewayPort {
  configured = true;
  readonly calls: { method: string; args: unknown }[] = [];
  readonly customers = new Map<string, string>();
  readonly subscriptions = new Map<string, GatewaySubscription>();
  /** TASK-092f · each subscription's item quantity, as Stripe would hold it. */
  readonly quantities = new Map<string, number>();
  readonly paymentMethods: GatewayPaymentMethod[] = [];
  readonly coupons = new Map<string, string>();
  readonly accounts = new Map<string, GatewayConnectAccount>();
  readonly invoices = new Map<string, GatewayInvoice>();
  readonly deletedCustomers: string[] = [];

  private readonly byIdempotencyKey = new Map<string, GatewaySubscription | GatewayRefund>();
  private declining = false;
  private sequence = 0;

  /** Make the next charge decline, as a card genuinely would. */
  declineNext(): this {
    this.declining = true;
    return this;
  }

  isConfigured(): boolean {
    return this.configured;
  }

  async ensureCustomer(args: {
    userId: string;
    existingCustomerId: string | null;
  }): Promise<string> {
    this.record('ensureCustomer', args);
    if (args.existingCustomerId !== null) return args.existingCustomerId;
    const existing = this.customers.get(args.userId);
    if (existing !== undefined) return existing;
    const id = `cus_${this.next()}`;
    this.customers.set(args.userId, id);
    return id;
  }

  async createSetupIntent(customerId: string): Promise<string> {
    this.record('createSetupIntent', customerId);
    return `seti_${this.next()}_secret_test`;
  }

  async deleteCustomer(customerId: string): Promise<void> {
    this.record('deleteCustomer', customerId);
    this.deletedCustomers.push(customerId);
  }

  async listPaymentMethods(customerId: string): Promise<readonly GatewayPaymentMethod[]> {
    this.record('listPaymentMethods', customerId);
    return this.paymentMethods;
  }

  async detachPaymentMethod(paymentMethodId: string): Promise<void> {
    this.record('detachPaymentMethod', paymentMethodId);
    const index = this.paymentMethods.findIndex((method) => method.id === paymentMethodId);
    if (index >= 0) this.paymentMethods.splice(index, 1);
  }

  async setDefaultPaymentMethod(customerId: string, paymentMethodId: string): Promise<void> {
    this.record('setDefaultPaymentMethod', { customerId, paymentMethodId });
  }

  async ensurePrice(args: {
    planId: string;
    amount: number;
    currency: CurrencyCode;
    interval: PlanInterval;
  }): Promise<GatewayPrice> {
    this.record('ensurePrice', args);
    return {
      id: `price_${args.planId}_${args.amount}`,
      amount: args.amount,
      currency: args.currency,
    };
  }

  async createSubscription(args: CreateSubscriptionArgs): Promise<GatewaySubscription> {
    this.record('createSubscription', args);

    if (args.idempotencyKey !== undefined) {
      const seen = this.byIdempotencyKey.get(args.idempotencyKey);
      if (seen !== undefined) return seen as GatewaySubscription;
    }
    if (this.declining) {
      this.declining = false;
      throw new StripeCallError(
        'subscriptions.create',
        'Your card was declined.',
        'card_declined',
        'generic_decline',
      );
    }

    const now = Date.now();
    const subscription: GatewaySubscription = {
      id: `sub_${this.next()}`,
      customerId: args.customerId,
      status: args.trialDays !== undefined && args.trialDays > 0 ? 'trialing' : 'active',
      currentPeriodStart: new Date(now),
      currentPeriodEnd: new Date(now + 30 * 24 * 60 * 60 * 1_000),
      trialEnd:
        args.trialDays === undefined || args.trialDays === 0
          ? null
          : new Date(now + args.trialDays * 24 * 60 * 60 * 1_000),
      cancelAtPeriodEnd: false,
      currency: 'USD',
      latestInvoiceId: `in_${this.next()}`,
    };

    this.subscriptions.set(subscription.id, subscription);
    this.quantities.set(subscription.id, args.quantity ?? 1);
    if (args.idempotencyKey !== undefined) {
      this.byIdempotencyKey.set(args.idempotencyKey, subscription);
    }
    return subscription;
  }

  async changeSubscription(args: ChangeSubscriptionArgs): Promise<GatewaySubscription> {
    this.record('changeSubscription', args);
    const existing = this.require(args.subscriptionId);
    this.quantities.set(args.subscriptionId, args.quantity);
    return this.put({ ...existing, status: 'active' });
  }

  /** TASK-092f · fails once when set, like `declining`. */
  failNextQuantity = false;

  async setSubscriptionQuantity(args: SetSubscriptionQuantityArgs): Promise<GatewaySubscription> {
    this.record('setSubscriptionQuantity', args);
    const existing = this.require(args.subscriptionId);
    if (this.failNextQuantity) {
      this.failNextQuantity = false;
      throw new StripeCallError('subscriptions.update', 'Stripe is unavailable.', 'provider');
    }
    this.quantities.set(args.subscriptionId, args.quantity);
    return existing;
  }

  async cancelSubscription(
    subscriptionId: string,
    atPeriodEnd: boolean,
  ): Promise<GatewaySubscription> {
    this.record('cancelSubscription', { subscriptionId, atPeriodEnd });
    const existing = this.require(subscriptionId);
    return this.put({
      ...existing,
      cancelAtPeriodEnd: atPeriodEnd,
      status: atPeriodEnd ? existing.status : 'canceled',
    });
  }

  async pauseSubscription(
    subscriptionId: string,
    resumesAt: Date | null,
  ): Promise<GatewaySubscription> {
    this.record('pauseSubscription', { subscriptionId, resumesAt });
    return this.put({ ...this.require(subscriptionId), status: 'paused' });
  }

  async resumeSubscription(subscriptionId: string): Promise<GatewaySubscription> {
    this.record('resumeSubscription', subscriptionId);
    return this.put({ ...this.require(subscriptionId), status: 'active' });
  }

  async payInvoice(invoiceId: string): Promise<GatewayInvoice> {
    this.record('payInvoice', invoiceId);
    if (this.declining) {
      this.declining = false;
      throw new StripeCallError('invoices.pay', 'Your card was declined.', 'card_declined');
    }
    return this.fetchInvoice(invoiceId);
  }

  async fetchInvoice(invoiceId: string): Promise<GatewayInvoice> {
    this.record('fetchInvoice', invoiceId);
    return (
      this.invoices.get(invoiceId) ?? {
        id: invoiceId,
        number: 'JEIGER-0001',
        customerId: null,
        subscriptionId: null,
        status: 'paid',
        amountDue: 1_000,
        amountPaid: 1_000,
        taxAmount: 0,
        creditAmount: 0,
        currency: 'USD',
        periodStart: null,
        periodEnd: null,
        pdfUrl: 'https://files.stripe.com/invoice.pdf',
      }
    );
  }

  async fetchInvoicePdf(url: string): Promise<Buffer> {
    this.record('fetchInvoicePdf', url);
    return Buffer.from('%PDF-1.4 fake');
  }

  /** Intents created, keyed by id — a test settles one by replaying its webhook. */
  readonly paymentIntents = new Map<string, GatewayPaymentIntent>();
  /** P76: every transfer made, by id. */
  readonly transfers = new Map<string, GatewayTransfer>();
  private readonly transfersByKey = new Map<string, GatewayTransfer>();
  private failingTransfer = false;

  /** Make the next transfer fail, as an account with payouts paused would. */
  failNextTransfer(): this {
    this.failingTransfer = true;
    return this;
  }

  private failingReversal = false;

  /** Make the next transfer reversal fail, as an account that has spent the money would. */
  failNextReversal(): this {
    this.failingReversal = true;
    return this;
  }

  async reverseTransfer(args: ReverseTransferArgs): Promise<GatewayTransferReversal> {
    this.record('reverseTransfer', args);
    if (this.failingReversal) {
      this.failingReversal = false;
      throw new StripeCallError('transfers.createReversal', 'Insufficient funds in the account.');
    }
    return { id: `trr_${this.next()}`, amount: args.amount };
  }

  async createTransfer(args: CreateTransferArgs): Promise<GatewayTransfer> {
    this.record('createTransfer', args);
    if (args.idempotencyKey !== undefined) {
      const seen = this.transfersByKey.get(args.idempotencyKey);
      if (seen !== undefined) return seen;
    }
    if (this.failingTransfer) {
      this.failingTransfer = false;
      throw new StripeCallError('transfers.create', 'The destination cannot receive transfers.');
    }
    const transfer: GatewayTransfer = {
      id: `tr_${this.next()}`,
      amount: args.amount,
      currency: args.currency,
      destination: args.destination,
    };
    this.transfers.set(transfer.id, transfer);
    if (args.idempotencyKey !== undefined) this.transfersByKey.set(args.idempotencyKey, transfer);
    return transfer;
  }
  private readonly intentsByKey = new Map<string, GatewayPaymentIntent>();

  /** P77: the code the next decline carries (`authentication_required` for 3-D Secure). */
  private declineCode = 'card_declined';

  /** P77: make the next charge decline with Stripe's error code, as an off-session card would. */
  declineNextWith(code: string): this {
    this.declining = true;
    this.declineCode = code;
    return this;
  }

  async createPaymentIntent(args: CreatePaymentIntentArgs): Promise<GatewayPaymentIntent> {
    this.record('createPaymentIntent', args);
    if (args.idempotencyKey !== undefined) {
      const seen = this.intentsByKey.get(args.idempotencyKey);
      if (seen !== undefined) return this.paymentIntents.get(seen.id) ?? seen;
    }
    const id = `pi_${this.next()}`;
    if (this.declining) {
      this.declining = false;
      // Stripe leaves the intent behind in `requires_payment_method` and names it
      // on the error — which is how the caller cites it on the failed row.
      this.paymentIntents.set(id, {
        id,
        status: 'requires_payment_method',
        clientSecret: `${id}_secret_test`,
        amount: args.amount,
      });
      const code = this.declineCode;
      this.declineCode = 'card_declined';
      throw new StripeCallError(
        'paymentIntents.create',
        'Your card was declined.',
        'card_declined',
        'generic_decline',
        { paymentIntentId: id, code },
      );
    }
    const intent: GatewayPaymentIntent = {
      id,
      // P77: a saved card charged off-session with nothing to answer succeeds at once.
      status:
        args.paymentMethodId === undefined
          ? 'requires_payment_method'
          : args.offSession === true
            ? 'succeeded'
            : 'processing',
      clientSecret: `${id}_secret_test`,
      amount: args.amount,
    };
    this.paymentIntents.set(id, intent);
    if (args.idempotencyKey !== undefined) this.intentsByKey.set(args.idempotencyKey, intent);
    return intent;
  }

  async retrievePaymentIntent(paymentIntentId: string): Promise<GatewayPaymentIntent> {
    this.record('retrievePaymentIntent', paymentIntentId);
    const intent = this.paymentIntents.get(paymentIntentId);
    if (intent === undefined) {
      throw new StripeCallError(
        'paymentIntents.retrieve',
        'No such payment_intent.',
        'invalid_request',
      );
    }
    return intent;
  }

  async confirmPaymentIntent(args: ConfirmPaymentIntentArgs): Promise<GatewayPaymentIntent> {
    this.record('confirmPaymentIntent', args);
    return this.settleIntent(args.paymentIntentId, 'succeeded');
  }

  async cancelPaymentIntent(paymentIntentId: string): Promise<GatewayPaymentIntent> {
    this.record('cancelPaymentIntent', paymentIntentId);
    const intent = await this.retrievePaymentIntent(paymentIntentId);
    if (intent.status === 'succeeded') {
      throw new StripeCallError(
        'paymentIntents.cancel',
        'This PaymentIntent has already succeeded.',
        'invalid_request',
      );
    }
    return this.settleIntent(paymentIntentId, 'canceled');
  }

  /** What a payer's browser does: confirm the intent (a test then replays its webhook). */
  settleIntent(paymentIntentId: string, status: string): GatewayPaymentIntent {
    const intent = this.paymentIntents.get(paymentIntentId);
    if (intent === undefined) throw new Error(`no intent ${paymentIntentId}`);
    const settled = { ...intent, status };
    this.paymentIntents.set(paymentIntentId, settled);
    return settled;
  }

  async refund(args: {
    paymentIntentId: string;
    amount?: number | undefined;
    idempotencyKey?: string | undefined;
  }): Promise<GatewayRefund> {
    this.record('refund', args);
    if (args.idempotencyKey !== undefined) {
      const seen = this.byIdempotencyKey.get(args.idempotencyKey);
      if (seen !== undefined) return seen as GatewayRefund;
    }
    const refund: GatewayRefund = {
      id: `re_${this.next()}`,
      amount: args.amount ?? 0,
      currency: 'USD',
      status: 'succeeded',
    };
    if (args.idempotencyKey !== undefined) this.byIdempotencyKey.set(args.idempotencyKey, refund);
    return refund;
  }

  async ensureCoupon(args: { id: string }): Promise<string> {
    this.record('ensureCoupon', args);
    // TASK-092c · keyed by the caller's deterministic id, as Stripe's is.
    this.coupons.set(args.id, args.id);
    return args.id;
  }

  async createConnectAccount(args: {
    country: string;
    defaultCurrency?: CurrencyCode | undefined;
  }): Promise<GatewayConnectAccount> {
    this.record('createConnectAccount', args);
    const account: GatewayConnectAccount = {
      id: `acct_${this.next()}`,
      country: args.country,
      defaultCurrency: args.defaultCurrency ?? null,
      chargesEnabled: false,
      payoutsEnabled: false,
      detailsSubmitted: false,
      currentlyDue: ['external_account', 'tos_acceptance.date'],
    };
    this.accounts.set(account.id, account);
    return account;
  }

  async createAccountLink(args: { accountId: string }): Promise<string> {
    this.record('createAccountLink', args);
    return `https://connect.stripe.com/setup/e/${args.accountId}`;
  }

  async fetchConnectAccount(accountId: string): Promise<GatewayConnectAccount> {
    this.record('fetchConnectAccount', accountId);
    const account = this.accounts.get(accountId);
    if (account === undefined) throw new StripeCallError('accounts.retrieve', 'No such account.');
    return account;
  }

  /** How many times one method was called — for "this was not charged twice". */
  countOf(method: string): number {
    return this.calls.filter((call) => call.method === method).length;
  }

  private record(method: string, args: unknown): void {
    this.calls.push({ method, args });
  }

  private require(subscriptionId: string): GatewaySubscription {
    const existing = this.subscriptions.get(subscriptionId);
    if (existing === undefined) {
      throw new StripeCallError('subscriptions.retrieve', 'No such subscription.');
    }
    return existing;
  }

  private put(subscription: GatewaySubscription): GatewaySubscription {
    this.subscriptions.set(subscription.id, subscription);
    return subscription;
  }

  private next(): string {
    this.sequence += 1;
    return `test${this.sequence}`;
  }
}

/*
 * ---------------------------------------------------------------------------
 * The ports the other modules provide
 * ---------------------------------------------------------------------------
 */

/** `RESTRICTIONS`, which fails closed in production and does here too. */
export class FakeRestrictions {
  private readonly frozen = new Set<string>();

  freeze(userId: string): this {
    this.frozen.add(userId);
    return this;
  }

  async isRestricted(userId: string, kind: string): Promise<boolean> {
    return kind === 'payments_frozen' && this.frozen.has(userId);
  }

  async liveKinds(userId: string): Promise<readonly string[]> {
    return this.frozen.has(userId) ? ['payments_frozen'] : [];
  }
}

/** `PLAN_PRICING`. Seeded per test with what a plan costs. */
export class FakePlanPricing {
  private readonly plans = new Map<string, ResolvedPlanPrice>();

  set(plan: Partial<ResolvedPlanPrice> & { planId: string }): this {
    this.plans.set(plan.planId, {
      name: 'Premium',
      audience: 'consumer',
      interval: 'monthly',
      amount: 1_000,
      currency: 'USD',
      listAmount: 1_000,
      introPeriods: 0,
      introAmount: null,
      platform: 'web',
      priceRowId: null,
      priceTest: null,
      trialDays: 0,
      graceDays: 0,
      countryEligibility: [],
      quantityRule: null,
      firstTimeFree: false,
      ...plan,
    });
    return this;
  }

  /** TASK-092f · status-blind, like the real one: a retired plan still has its rule. */
  async quantityRuleOf(planId: string): Promise<ResolvedPlanPrice['quantityRule'] | undefined> {
    return this.plans.get(planId)?.quantityRule;
  }

  /** P78 · product id → plan, per store. Set with {@link mapStoreProduct}. */
  private readonly storeProducts = new Map<string, StorePlan>();

  mapStoreProduct(store: BillingStore, productId: string, planId: string): this {
    const plan = this.plans.get(planId);
    if (plan === undefined) throw new Error(`set plan ${planId} first`);
    this.storeProducts.set(`${store}:${productId}`, {
      planId,
      name: plan.name,
      audience: plan.audience,
      interval: plan.interval,
      productId,
      graceDays: plan.graceDays,
    });
    return this;
  }

  async planForStoreProduct(store: BillingStore, productId: string): Promise<StorePlan | null> {
    return this.storeProducts.get(`${store}:${productId}`) ?? null;
  }

  async storeCatalogue(store: BillingStore): Promise<readonly StorePlan[]> {
    return [...this.storeProducts.entries()]
      .filter(([key]) => key.startsWith(`${store}:`))
      .map(([, plan]) => plan);
  }

  /** TASK-092c · the book's per-buyer read; the fake prices every buyer alike. */
  readonly quotes: { planId: string; context: PriceQuoteContext }[] = [];
  async quote(planId: string, context: PriceQuoteContext): Promise<ResolvedPlanPrice | null> {
    this.quotes.push({ planId, context });
    const plan = await this.priceFor(planId, context.country);
    return plan === null ? null : { ...plan, platform: context.platform ?? 'web' };
  }

  async priceFor(planId: string, country?: string): Promise<ResolvedPlanPrice | null> {
    const plan = this.plans.get(planId);
    if (plan === undefined) return null;
    if (
      plan.countryEligibility.length > 0 &&
      (country === undefined || !plan.countryEligibility.includes(country))
    ) {
      return null;
    }
    return plan;
  }
}

/**
 * TASK-092f · `ORGANIZER_GROUPS`: each account's billable group count and each
 * group's primary organizer, set per test.
 */
export class FakeOrganizerGroups implements OrganizerGroupsPort {
  readonly counts = new Map<string, number>();
  readonly organizers = new Map<string, string>();
  /** Every count read, so a test can prove a recount re-read after writing. */
  readonly reads: string[] = [];
  failing = false;

  async billableGroupCount(userId: string): Promise<number> {
    this.reads.push(userId);
    if (this.failing) throw new Error('groups unavailable');
    return this.counts.get(userId) ?? 0;
  }

  async primaryOrganizerOf(groupId: string): Promise<string | null> {
    return this.organizers.get(groupId) ?? null;
  }
}

/**
 * TASK-092f · an `OrganizerSeatsService` over the fakes. A plan's audience is
 * the fake pricing's, which is what `PLAN_IN_FORCE.audienceOf` answers in
 * production.
 */
export function organizerSeatsOver(deps: {
  readonly store: SubscriptionStore;
  readonly config: unknown;
  readonly stripe: StripeGatewayPort;
  readonly pricing: FakePlanPricing | PlanPricingPort;
  readonly groups?: OrganizerGroupsPort;
  readonly audienceOf?: (planId: string) => Promise<FeatureAudience | null>;
}): OrganizerSeatsService {
  const pricing = deps.pricing as PlanPricingPort;
  return new OrganizerSeatsService(
    deps.store,
    deps.config as never,
    deps.stripe,
    pricing,
    {
      audienceOf:
        deps.audienceOf ??
        (async (planId: string) => (await pricing.priceFor(planId))?.audience ?? null),
    } as never,
    deps.groups ?? new FakeOrganizerGroups(),
  );
}

/** `SUBSCRIPTION_WRITER`. Records the projections so a test can assert on them. */
export class FakeSubscriptionWriter implements SubscriptionWriterPort {
  readonly projected: ProviderSubscriptionState[] = [];
  readonly ended: { store: string; externalId: string; endsAt: Date }[] = [];

  async project(state: ProviderSubscriptionState): Promise<SubscriptionWriteResult> {
    this.projected.push(state);
    return { subscriptionId: state.externalId, outcome: 'updated' };
  }

  async endByExternalId(
    store: ProviderSubscriptionState['store'],
    externalId: string,
    endsAt: Date,
  ): Promise<SubscriptionWriteResult | null> {
    this.ended.push({ store, externalId, endsAt });
    return { subscriptionId: externalId, outcome: 'updated' };
  }

  /** The last state written, which is what every lifecycle test asserts on. */
  get last(): ProviderSubscriptionState | undefined {
    return this.projected.at(-1);
  }
}

/** `NotificationsService`. One method, so one method. */
export class FakeNotifications {
  readonly sent: { templateKey: string; variables: Record<string, unknown> }[] = [];

  async trigger(trigger: {
    templateKey: string;
    variables?: Record<string, unknown>;
  }): Promise<{ notificationId: string; enqueued: number }> {
    this.sent.push({ templateKey: trigger.templateKey, variables: trigger.variables ?? {} });
    // The real `TriggerResult`'s shape, so a caller that starts reading it
    // fails here rather than against a field this fake invented.
    return { notificationId: `notif-${this.sent.length}`, enqueued: 1 };
  }
}

/** `QueueService`, recording what was enqueued and when it would run. */
export class FakeQueue {
  readonly jobs: { queue: string; name: string; data: unknown; delay: number; id?: string }[] = [];

  async add(
    queue: string,
    name: string,
    data: unknown,
    options: { delay?: number; idempotencyKey?: string } = {},
  ): Promise<unknown> {
    // BullMQ refuses a second job with an id that already exists; the fake does
    // the same, because "a redelivered webhook enqueues once" depends on it.
    if (
      options.idempotencyKey !== undefined &&
      this.jobs.some((job) => job.id === options.idempotencyKey)
    ) {
      return { id: options.idempotencyKey };
    }
    this.jobs.push({
      queue,
      name,
      data,
      delay: options.delay ?? 0,
      ...(options.idempotencyKey === undefined ? {} : { id: options.idempotencyKey }),
    });
    return { id: options.idempotencyKey ?? String(this.jobs.length) };
  }
}

/** `AuditService`, recording what was written. */
export class FakeAudit {
  readonly records: { action: string; entityId: string; actorId: string | null }[] = [];

  async record(input: { action: string; entityId: string; actorId: string | null }): Promise<void> {
    this.records.push(input);
  }
}
