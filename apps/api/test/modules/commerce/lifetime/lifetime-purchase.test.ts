/**
 * `LifetimePurchaseService` (TASK-092b · `MON-3`; ADR-122) over in-memory
 * ports: the header's order of refusals, the sale row recorded before Stripe,
 * what each PaymentIntent status does, `fulfil`'s three outcomes (a new
 * perpetual row, the row a redelivery finds, and a duplicate charge refunded),
 * and the one rule every reversal is put to (`reconcile`), including the
 * self-service refund inside its window.
 *
 * The lock and the unique `purchase_transaction_id` run against PostgreSQL in
 * `test/integration/lifetime-plans.integration.test.ts`.
 */

import { describe, expect, it } from 'vitest';
import type { Transaction } from '@jeiger/contracts';

import type { BillingSubscriptionRow } from '../../../../src/modules/commerce/entities/billing.entity.js';
import type { GatewayPaymentIntent } from '../../../../src/modules/commerce/stripe/stripe.gateway.js';
import {
  LIFETIME_SALE_KEY,
  LifetimePurchaseService,
} from '../../../../src/modules/commerce/subscriptions/lifetime-purchase.service.js';
import {
  ALICE,
  FakeConfigStore,
  FakePlanPricing,
  FakeStripeGateway,
  PLUS_PLAN,
  PREMIUM_PLAN,
  fakeDataSource,
} from '../support/commerce-fakes.js';
import { FakeRefunds } from '../gifts/gift-fakes.js';

const METHOD = '44444444-9292-4292-8292-929292929201';
const ROW = '44444444-9292-4292-8292-929292929202';
const CHARGE = 'txn-1';
const DAY = 86_400_000;

function subscriptionRow(overrides: Partial<BillingSubscriptionRow> = {}): BillingSubscriptionRow {
  const now = new Date();
  return {
    id: ROW,
    userId: ALICE,
    planId: PREMIUM_PLAN,
    status: 'active',
    stripeSubscriptionId: null,
    stripeCustomerId: 'cus_alice',
    currentPeriodStart: null,
    currentPeriodEnd: null,
    trialEndsAt: null,
    graceEndsAt: null,
    cancelAtPeriodEnd: false,
    cancelReason: null,
    cancelComment: null,
    cancelledAt: null,
    snoozedUntil: null,
    couponId: null,
    dunningAttempt: 0,
    nextRetryAt: null,
    currency: 'USD',
    region: 'GB',
    store: 'web',
    storeProductId: null,
    autoRenew: false,
    perpetual: true,
    purchaseTransactionId: CHARGE,
    quantity: 1,
    freeGrant: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  } as unknown as BillingSubscriptionRow;
}

function transaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: CHARGE,
    type: 'subscription',
    status: 'succeeded',
    payerId: ALICE,
    provider: 'stripe',
    currency: 'USD',
    region: 'GB',
    createdAt: '2026-09-01T00:00:00.000Z',
    ...overrides,
  } as Transaction;
}

function harness(options: { attribution?: boolean } = {}) {
  const billing = {
    frozen: false,
    assertNotFrozen: async () => {
      if (billing.frozen) throw new Error('frozen');
    },
    assertConfigured: () => undefined,
    ensureCustomer: async () => 'cus_alice',
    providerIdFor: async (_user: string, id: string) => (id === METHOD ? 'pm_card' : null),
  };
  const transactions = new Map<string, Transaction>();
  const ledger = {
    recorded: [] as Record<string, unknown>[],
    advanced: [] as { id: string; status: string }[],
    refs: [] as string[],
    recordPriced: async (input: Record<string, unknown>) => {
      ledger.recorded.push(input);
      return { id: CHARGE };
    },
    advance: async (id: string, status: string) => {
      ledger.advanced.push({ id, status });
      const existing = transactions.get(id);
      if (existing !== undefined) transactions.set(id, { ...existing, status } as Transaction);
    },
    attachProviderRef: async (_id: string, ref: string) => void ledger.refs.push(ref),
    findById: async (id: string) => transactions.get(id) ?? null,
  };
  const metadata = new Map<string, Record<string, string>>();
  const ledgerStore = { metadataOf: async (id: string) => metadata.get(id) ?? null };
  const refunds = new FakeRefunds();
  const rows = {
    live: null as BillingSubscriptionRow | null,
    bought: null as BillingSubscriptionRow | null,
    lockedLive: null as BillingSubscriptionRow | null,
    stored: new Map<string, BillingSubscriptionRow>(),
    created: [] as Record<string, unknown>[],
    patched: [] as { id: string; patch: unknown }[],
    findLive: async () => rows.live,
    lockPurchase: async () => ({ bought: rows.bought, live: rows.lockedLive }),
    createPerpetual: async (_manager: unknown, input: Record<string, unknown>) => {
      rows.created.push(input);
      const row = subscriptionRow();
      return row;
    },
    findById: async (id: string) => rows.stored.get(id) ?? null,
    findByPurchase: async (transactionId: string) =>
      [...rows.stored.values()].find((row) => row.purchaseTransactionId === transactionId) ?? null,
    findOwned: async (id: string, userId: string) => {
      const row = rows.stored.get(id);
      return row !== undefined && row.userId === userId ? row : null;
    },
    patch: async (id: string, patch: Partial<BillingSubscriptionRow>) => {
      rows.patched.push({ id, patch });
      const row = rows.stored.get(id);
      if (row !== undefined) rows.stored.set(id, { ...row, ...patch } as BillingSubscriptionRow);
    },
  };
  const subscriptions = {
    projected: [] as string[],
    project: async (id: string) => void subscriptions.projected.push(id),
  };
  const config = new FakeConfigStore();
  const stripe = new FakeStripeGateway();
  const pricing = new FakePlanPricing()
    .set({ planId: PREMIUM_PLAN, interval: 'lifetime', amount: 50_000, audience: 'consumer' })
    .set({ planId: PLUS_PLAN, interval: 'monthly', amount: 400 });
  const attribution = {
    resolvePrompt: async () => ({
      promptId: 'prompt-1',
      placement: 'home_masonry',
      servedAt: new Date(),
    }),
  };
  const service = new LifetimePurchaseService(
    billing as never,
    ledger as never,
    ledgerStore as never,
    refunds as never,
    rows as never,
    subscriptions as never,
    config as never,
    fakeDataSource(),
    stripe,
    pricing as never,
    options.attribution === true ? (attribution as never) : undefined,
  );
  return {
    service,
    billing,
    ledger,
    transactions,
    metadata,
    refunds,
    rows,
    subscriptions,
    config,
    stripe,
    pricing,
  };
}

const buy = (extra: Record<string, unknown> = {}) => ({
  userId: ALICE,
  request: { planId: PREMIUM_PLAN, surface: 'checkout', ...extra } as never,
});

function intentStatus(h: ReturnType<typeof harness>, status: string): void {
  h.stripe.createPaymentIntent = async (args) => {
    const intent: GatewayPaymentIntent = {
      id: 'pi_life',
      status,
      clientSecret: 'pi_life_secret',
      amount: args.amount,
    };
    return intent;
  };
}

describe('LifetimePurchaseService.purchase — refusals', () => {
  it('refuses a frozen account first', async () => {
    const h = harness();
    h.billing.frozen = true;
    await expect(h.service.purchase(buy())).rejects.toThrow('frozen');
  });

  it('refuses a plan that is not sold here and one that renews', async () => {
    const h = harness();
    await expect(h.service.purchase(buy({ planId: 'unknown' }))).rejects.toMatchObject({
      reason: 'not_sellable',
    });
    await expect(h.service.purchase(buy({ planId: PLUS_PLAN }))).rejects.toMatchObject({
      reason: 'recurring_plan',
    });
  });

  it('refuses an account that already holds the plan, before anybody is charged', async () => {
    const h = harness();
    h.rows.live = subscriptionRow();
    await expect(h.service.purchase(buy())).rejects.toMatchObject({ reason: 'already_subscribed' });
    expect(h.ledger.recorded).toHaveLength(0);
  });

  it('refuses a payment method that is not the buyer’s', async () => {
    const h = harness();
    await expect(h.service.purchase(buy({ paymentMethodId: ROW }))).rejects.toMatchObject({
      reason: 'not_found',
    });
  });
});

describe('LifetimePurchaseService.purchase — the charge', () => {
  it('records the sale pending before Stripe and waits for the webhook', async () => {
    const h = harness();

    const result = await h.service.purchase({ ...buy(), region: 'GB' });

    expect(result).toMatchObject({
      transactionId: CHARGE,
      status: 'pending',
      plan: { planId: PREMIUM_PLAN, amount: 50_000, currency: 'USD' },
      subscription: null,
    });
    expect(h.ledger.recorded[0]).toMatchObject({
      type: 'subscription',
      amount: 50_000,
      stream: 'subscription_consumer',
      surface: 'checkout',
      region: 'GB',
      planId: PREMIUM_PLAN,
      status: 'pending',
      metadata: { [LIFETIME_SALE_KEY]: PREMIUM_PLAN },
    });
    expect(
      h.stripe.calls.find((call) => call.method === 'createPaymentIntent')?.args,
    ).toMatchObject({ idempotencyKey: `lifetime:${CHARGE}`, amount: 50_000 });
    expect(h.ledger.refs).toHaveLength(1);
  });

  it('carries the price row, the test variant and the ad prompt on the sale row', async () => {
    const h = harness({ attribution: true });
    h.pricing.set({
      planId: PREMIUM_PLAN,
      interval: 'lifetime',
      amount: 45_000,
      priceRowId: 'price-row-1',
      priceTest: { testId: 'test-1', variant: 'b' } as never,
    });

    await h.service.purchase({ ...buy({ paymentMethodId: METHOD }), idempotencyKey: 'client' });

    expect(h.ledger.recorded[0]?.metadata).toEqual({
      [LIFETIME_SALE_KEY]: PREMIUM_PLAN,
      price_row_id: 'price-row-1',
      price_test_id: 'test-1',
      price_variant: 'b',
      ad_prompt_id: 'prompt-1',
      ad_placement: 'home_masonry',
    });
    expect(h.ledger.recorded[0]).not.toHaveProperty('region');
    expect(
      h.stripe.calls.find((call) => call.method === 'createPaymentIntent')?.args,
    ).toMatchObject({ idempotencyKey: 'client', paymentMethodId: 'pm_card' });
  });

  it('fulfils at once when the card succeeds', async () => {
    const h = harness();
    intentStatus(h, 'succeeded');
    h.transactions.set(CHARGE, transaction({ status: 'pending' }));
    h.metadata.set(CHARGE, { [LIFETIME_SALE_KEY]: PREMIUM_PLAN });
    h.rows.stored.set(ROW, subscriptionRow());

    const result = await h.service.purchase(buy());

    expect(result.status).toBe('succeeded');
    expect(result.subscription).toMatchObject({ id: ROW, perpetual: true });
    expect(h.subscriptions.projected).toEqual([ROW]);
  });

  it('asks for authentication, or records a cancelled intent', async () => {
    const action = harness();
    intentStatus(action, 'requires_action');
    expect((await action.service.purchase(buy())).status).toBe('requires_action');
    expect(action.ledger.advanced).toEqual([{ id: CHARGE, status: 'requires_action' }]);

    const cancelled = harness();
    intentStatus(cancelled, 'canceled');
    expect((await cancelled.service.purchase(buy())).status).toBe('cancelled');
    expect(cancelled.ledger.advanced).toEqual([{ id: CHARGE, status: 'cancelled' }]);
  });

  it('fails the row when Stripe will not create the intent', async () => {
    const h = harness();
    h.stripe.declineNext();
    await expect(h.service.purchase(buy({ paymentMethodId: METHOD }))).rejects.toThrow('declined');
    expect(h.ledger.advanced).toEqual([{ id: CHARGE, status: 'failed' }]);
  });
});

describe('LifetimePurchaseService.isLifetimeSale', () => {
  it('is a subscription row carrying the lifetime key', async () => {
    const h = harness();
    h.metadata.set(CHARGE, { [LIFETIME_SALE_KEY]: PREMIUM_PLAN });

    expect(await h.service.isLifetimeSale(transaction())).toBe(true);
    expect(await h.service.isLifetimeSale(transaction({ type: 'gift' } as never))).toBe(false);
    expect(await h.service.isLifetimeSale(transaction({ id: 'other' }))).toBe(false);
  });
});

describe('LifetimePurchaseService.fulfil', () => {
  it('fulfils nothing that is not a paid Stripe lifetime sale', async () => {
    const h = harness();
    expect(await h.service.fulfil('missing')).toBeNull();

    for (const overrides of [
      { status: 'pending' },
      { payerId: null },
      { provider: 'apple' },
    ] as Partial<Transaction>[]) {
      h.transactions.set(CHARGE, transaction(overrides));
      // oxlint-disable-next-line no-await-in-loop -- sequential cases on one harness.
      expect(await h.service.fulfil(CHARGE)).toBeNull();
    }

    h.transactions.set(CHARGE, transaction());
    expect(await h.service.fulfil(CHARGE)).toBeNull();
    h.metadata.set(CHARGE, { [LIFETIME_SALE_KEY]: PREMIUM_PLAN });
    h.transactions.set(CHARGE, transaction({ type: 'gift' } as never));
    expect(await h.service.fulfil(CHARGE)).toBeNull();
    expect(h.rows.created).toHaveLength(0);
  });

  it('creates the perpetual row with the terms it was sold on, and projects it', async () => {
    const h = harness();
    h.transactions.set(CHARGE, transaction());
    h.metadata.set(CHARGE, {
      [LIFETIME_SALE_KEY]: PREMIUM_PLAN,
      price_row_id: 'row-1',
      price_test_id: 'test-1',
      price_variant: 'a',
    });

    const fulfilled = await h.service.fulfil(CHARGE);

    expect(h.rows.created[0]).toMatchObject({
      userId: ALICE,
      planId: PREMIUM_PLAN,
      purchaseTransactionId: CHARGE,
      purchasedAt: new Date('2026-09-01T00:00:00.000Z'),
      stripeCustomerId: 'cus_alice',
      priceRowId: 'row-1',
      priceTestId: 'test-1',
      priceVariant: 'a',
    });
    // The fake store holds nothing under the new id, so the created row answers.
    expect(fulfilled).toMatchObject({ id: ROW });
    expect(h.subscriptions.projected).toEqual([ROW]);
  });

  it('answers the row a redelivery finds, carrying no customer when Stripe cannot be asked', async () => {
    const h = harness();
    h.billing.ensureCustomer = async () => {
      throw new Error('stripe down');
    };
    h.transactions.set(CHARGE, transaction());
    h.metadata.set(CHARGE, { [LIFETIME_SALE_KEY]: PREMIUM_PLAN });
    h.rows.bought = subscriptionRow({ status: 'active' });

    expect(await h.service.fulfil(CHARGE)).toMatchObject({ id: ROW });
    expect(h.rows.created).toHaveLength(0);
    expect(h.subscriptions.projected).toEqual([ROW]);
  });

  it('refunds a second charge for a plan the account already holds', async () => {
    const h = harness();
    h.transactions.set(CHARGE, transaction());
    h.metadata.set(CHARGE, { [LIFETIME_SALE_KEY]: PREMIUM_PLAN });
    h.rows.lockedLive = subscriptionRow({ purchaseTransactionId: 'txn-0' });

    expect(await h.service.fulfil(CHARGE)).toBeNull();
    expect(h.refunds.issued).toEqual([
      expect.objectContaining({
        transactionId: CHARGE,
        reason: 'duplicate',
        idempotencyKey: `lifetime-duplicate:${CHARGE}`,
      }),
    ]);
    expect(h.subscriptions.projected).toHaveLength(0);
  });
});

describe('LifetimePurchaseService.reconcile and revoke', () => {
  it('ends the plan once its charge no longer entitles, and keeps it while it does', async () => {
    const h = harness();
    h.rows.stored.set(ROW, subscriptionRow());
    h.transactions.set(CHARGE, transaction({ status: 'disputed' }));

    await h.service.reconcile(CHARGE);
    expect(h.rows.patched).toHaveLength(0);

    h.transactions.set(CHARGE, transaction({ status: 'refunded' }));
    await h.service.reconcile(CHARGE);
    expect(h.rows.patched).toEqual([{ id: ROW, patch: { status: 'cancelled' } }]);
    expect(h.subscriptions.projected).toEqual([ROW]);
  });

  it('reads a partial refund through the region’s policy', async () => {
    const h = harness();
    h.config.set('billing.lifetime_refund_policy', { windowDays: 14, revokeOn: 'any_refund' });
    h.rows.stored.set(ROW, subscriptionRow({ region: null }));
    h.transactions.set(CHARGE, transaction({ status: 'partially_refunded' }));

    await h.service.reconcile(CHARGE);
    expect(h.rows.patched).toHaveLength(1);
  });

  it('does nothing without an active row or a charge', async () => {
    const h = harness();
    await h.service.reconcile(CHARGE);
    h.rows.stored.set(ROW, subscriptionRow({ status: 'cancelled' }));
    await h.service.reconcile(CHARGE);
    h.rows.stored.set(ROW, subscriptionRow());
    await h.service.reconcile(CHARGE);
    expect(h.rows.patched).toHaveLength(0);
  });

  it('revokes an active purchase on the store’s word alone', async () => {
    const h = harness();
    await h.service.revoke(CHARGE);
    h.rows.stored.set(ROW, subscriptionRow({ status: 'cancelled' }));
    await h.service.revoke(CHARGE);
    expect(h.rows.patched).toHaveLength(0);

    h.rows.stored.set(ROW, subscriptionRow());
    await h.service.revoke(CHARGE);
    expect(h.rows.patched).toEqual([{ id: ROW, patch: { status: 'cancelled' } }]);
  });
});

describe('LifetimePurchaseService.refund', () => {
  const ask = { userId: ALICE, subscriptionId: ROW };

  it('refunds a web purchase inside its window, which ends the plan', async () => {
    const h = harness();
    h.rows.stored.set(ROW, subscriptionRow());
    h.transactions.set(CHARGE, transaction());
    h.refunds.refund = async (input: Record<string, unknown>) => {
      h.refunds.issued.push(input);
      h.transactions.set(CHARGE, transaction({ status: 'refunded' }));
      return { id: 'refund-1' };
    };

    const ended = await h.service.refund({ ...ask, idempotencyKey: 'k1' });

    expect(h.refunds.issued[0]).toMatchObject({
      transactionId: CHARGE,
      reason: 'requested_by_customer',
      surface: 'checkout',
      enforceWindow: false,
      idempotencyKey: 'k1',
    });
    expect(ended.status).toBe('cancelled');
  });

  it('refunds without a key and answers the row when it cannot be re-read', async () => {
    const h = harness();
    h.rows.stored.set(ROW, subscriptionRow({ region: null }));
    h.transactions.set(CHARGE, transaction());
    const refunded = await h.service.refund(ask);
    expect(h.refunds.issued[0]).not.toHaveProperty('idempotencyKey');
    expect(refunded.id).toBe(ROW);
  });

  it('is a 404 for somebody else’s row and refuses anything that is not a live web lifetime purchase', async () => {
    const h = harness();
    await expect(h.service.refund(ask)).rejects.toMatchObject({ reason: 'not_found' });

    for (const [overrides, reason] of [
      [{ perpetual: false }, 'not_refundable'],
      [{ purchaseTransactionId: null }, 'not_refundable'],
      [{ store: 'apple' }, 'managed_by_store'],
      [{ store: 'google' }, 'managed_by_store'],
      [{ status: 'cancelled' }, 'not_refundable'],
    ] as [Partial<BillingSubscriptionRow>, string][]) {
      h.rows.stored.set(ROW, subscriptionRow(overrides));
      // oxlint-disable-next-line no-await-in-loop -- sequential cases on one harness.
      await expect(h.service.refund(ask)).rejects.toMatchObject({ reason });
    }
  });

  it('names the store a refund must be asked of', async () => {
    const h = harness();
    h.rows.stored.set(ROW, subscriptionRow({ store: 'apple' }));
    await expect(h.service.refund(ask)).rejects.toThrow(/Apple/u);
    h.rows.stored.set(ROW, subscriptionRow({ store: 'google' }));
    await expect(h.service.refund(ask)).rejects.toThrow(/Google/u);
  });

  it('refuses after the window, and everywhere a region refunds nothing', async () => {
    const h = harness();
    h.rows.stored.set(ROW, subscriptionRow({ createdAt: new Date(Date.now() - 30 * DAY) }));
    await expect(h.service.refund(ask)).rejects.toMatchObject({
      reason: 'window_closed',
      message: expect.stringContaining('14 days'),
    });

    h.config.set('billing.lifetime_refund_policy', { windowDays: 0, revokeOn: 'full_refund' });
    h.rows.stored.set(ROW, subscriptionRow());
    await expect(h.service.refund(ask)).rejects.toMatchObject({
      reason: 'window_closed',
      message: expect.stringContaining('not refunded here'),
    });
  });
});
