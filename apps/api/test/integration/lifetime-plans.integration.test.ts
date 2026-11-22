/* oxlint-disable no-await-in-loop -- migrations run in order. */
/**
 * Lifetime plans against PostgreSQL (TASK-092b · `MON-3`; feature map §39
 * "Subscription bundles & lifetime plans"; ADR-122).
 *
 * TASK-092b's acceptance — **"lifetime plan never renews"** — on the real
 * tables, the real ledger, the real payment-intent and dispute handlers and the
 * real dunning service:
 *
 * - a lifetime plan is sold as **one payment**: the ledger row `pending`
 *   before Stripe, a PaymentIntent (never `subscriptions.create`), and the
 *   perpetual row made only when the money arrives, once, whatever redelivers;
 * - the row and its projection carry **no renewal date and no end**, and
 *   `billing_subscriptions_perpetual_check` refuses every column a renewal
 *   would write, whichever code path tried; dunning ignores it; cancel,
 *   snooze and plan change refuse it;
 * - it ends **only when its money is taken back**, per
 *   `billing.lifetime_refund_policy`: the self-service window, a partial
 *   refund under each `revokeOn`, a lost dispute (and not an open one);
 * - a second paid charge for a plan already held is refunded, not kept.
 *
 * Stripe is `FakeStripeGateway` (no Stripe test key in this repo, q476). The
 * schema is built from **every** migration in `src/migrations` (P89's rule).
 */

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { DataSource, type MigrationInterface } from 'typeorm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { BillingSubscriptionRow } from '../../src/modules/commerce/entities/billing.entity.js';
import { DisputeRow } from '../../src/modules/commerce/entities/commerce-ops.entity.js';
import { TransactionRow } from '../../src/modules/commerce/entities/transaction.entity.js';
import { LedgerService } from '../../src/modules/commerce/ledger/ledger.service.js';
import { LedgerStore } from '../../src/modules/commerce/ledger/ledger.store.js';
import { RefundService } from '../../src/modules/commerce/refunds/refund.service.js';
import { DunningService } from '../../src/modules/commerce/subscriptions/dunning.service.js';
import { LifetimePurchaseService } from '../../src/modules/commerce/subscriptions/lifetime-purchase.service.js';
import {
  SubscriptionRejectedError,
  SubscriptionService,
} from '../../src/modules/commerce/subscriptions/subscription.service.js';
import { SubscriptionStore } from '../../src/modules/commerce/subscriptions/subscription.store.js';
import { DisputeWebhookHandler } from '../../src/modules/commerce/webhooks/handlers/dispute.handler.js';
import { PaymentIntentWebhookHandler } from '../../src/modules/commerce/webhooks/handlers/payment-intent.handler.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { Plan } from '../../src/modules/entitlement/entities/plan.entity.js';
import { PlanEntitlementRow } from '../../src/modules/entitlement/entities/plan-entitlement.entity.js';
import { UserSubscriptionRow } from '../../src/modules/entitlement/entities/user-subscription.entity.js';
import { PlanService } from '../../src/modules/entitlement/plans/plan.service.js';
import { PlanPricingService } from '../../src/modules/entitlement/subscriptions/plan-pricing.service.js';
import {
  PlanPriceRow,
  PriceTestRow,
} from '../../src/modules/entitlement/entities/price-book.entity.js';
import { SubscriptionWriterService } from '../../src/modules/entitlement/subscriptions/subscription-writer.service.js';
import { FeeScheduleRowEntity } from '../../src/modules/monetization/entities/fee-schedule.entity.js';
import { FeeResolverService } from '../../src/modules/monetization/fees/fee-resolver.service.js';
import { FeeStore } from '../../src/modules/monetization/fees/fee.store.js';
import { FakeConfigStore } from '../modules/business/support/fakes.js';
import {
  FakeStripeGateway,
  organizerSeatsOver,
} from '../modules/commerce/support/commerce-fakes.js';
import {
  attributedLedger,
  expectEveryTransactionAttributed,
} from '../support/ledger-attribution.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 10,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const MIGRATIONS_DIR = join(import.meta.dirname, '../../src/migrations');
const ANNA = '92b92b92-aaaa-4aaa-8aaa-92b92b92b901';
const BRUNO = '92b92b92-bbbb-4bbb-8bbb-92b92b92b902';

async function allMigrations(): Promise<MigrationInterface[]> {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => /^\d+-.+\.ts$/u.test(name))
    .toSorted();
  const migrations: MigrationInterface[] = [];
  for (const file of files) {
    const module = (await import(pathToFileURL(join(MIGRATIONS_DIR, file)).href)) as Record<
      string,
      unknown
    >;
    for (const exported of Object.values(module)) {
      if (typeof exported === 'function' && /\d{13}$/u.test(exported.name)) {
        migrations.push(new (exported as new () => MigrationInterface)());
      }
    }
  }
  return migrations;
}

let dataSource: DataSource;
let config: FakeConfigStore;
let stripe: FakeStripeGateway;
let ledger: LedgerService;
let rows: SubscriptionStore;
let subscriptions: SubscriptionService;
let lifetime: LifetimePurchaseService;
let refunds: RefundService;
let dunning: DunningService;
let intents: PaymentIntentWebhookHandler;
let disputes: DisputeWebhookHandler;
let plans: PlanService;
let lifetimePlanId: string;
let monthlyPlanId: string;
const queued: unknown[] = [];
const told: unknown[] = [];

beforeAll(async () => {
  dataSource = new DataSource(dataSourceOptionsFrom(env));
  await dataSource.initialize();
  await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');
  const runner = dataSource.createQueryRunner();
  try {
    for (const migration of await allMigrations()) await migration.up(runner);
  } finally {
    await runner.release();
  }

  const planRepository = dataSource.getRepository(Plan);
  lifetimePlanId = (
    await planRepository.save(
      planRepository.create({
        slug: 'premium_lifetime_092b',
        audience: 'consumer',
        name: 'Premium for life',
        interval: 'lifetime',
        priceJson: { amount: 14_900, currency: 'GBP' },
        status: 'active',
      }),
    )
  ).id;
  monthlyPlanId = (
    await planRepository.save(
      planRepository.create({
        slug: 'premium_monthly_092b',
        audience: 'consumer',
        name: 'Premium',
        interval: 'quarterly',
        priceJson: { amount: 2_400, currency: 'GBP' },
        status: 'active',
      }),
    )
  ).id;

  config = new FakeConfigStore();
  stripe = new FakeStripeGateway();
  const ledgerStore = new LedgerStore(dataSource.getRepository(TransactionRow), dataSource);
  ledger = attributedLedger(
    dataSource,
    ledgerStore,
    new FeeResolverService(
      new FeeStore(dataSource.getRepository(FeeScheduleRowEntity)),
      config as never,
    ),
  );
  const events = { publish: vi.fn(async () => ({ envelope: {}, streamId: '1-0' })) };
  const writer = new SubscriptionWriterService(dataSource, events as never);
  const pricing = new PlanPricingService(
    planRepository,
    dataSource.getRepository(PlanPriceRow),
    dataSource.getRepository(PriceTestRow),
  );
  rows = new SubscriptionStore(dataSource.getRepository(BillingSubscriptionRow), dataSource);
  const billing = {
    assertNotFrozen: async () => undefined,
    assertConfigured: () => undefined,
    ensureCustomer: async (userId: string) =>
      stripe.ensureCustomer({ userId, existingCustomerId: null }),
    defaultMethodProviderId: async () => 'pm_default',
    providerIdFor: async () => 'pm_default',
  };
  subscriptions = new SubscriptionService(
    rows,
    billing as never,
    { validate: async () => ({ ok: false, reason: 'unknown' }) } as never,
    config as never,
    stripe,
    pricing,
    writer,
    organizerSeatsOver({ store: rows, config, stripe, pricing }),
  );
  const audit = new AuditService(dataSource);
  refunds = new RefundService(ledger, ledgerStore, config as never, audit, stripe);
  lifetime = new LifetimePurchaseService(
    billing as never,
    ledger,
    ledgerStore,
    refunds,
    rows,
    subscriptions,
    config as never,
    dataSource,
    stripe,
    pricing,
  );
  const announcer = { announce: async () => undefined };
  intents = new PaymentIntentWebhookHandler(
    ledger,
    { fulfil: async () => false } as never,
    {} as never,
    {} as never,
    announcer as never,
    announcer as never,
    announcer as never,
    lifetime,
    {
      fulfil: async () => false,
      reconcile: async () => 0,
      revokeAll: async () => 0,
      packForStoreProduct: async () => null,
    } as never,
    { announce: async () => undefined } as never,
    // P103b: the donation announcer, which ignores every row that is not a donation.
    { announce: async () => undefined } as never,
    // P106b: the partner statement announcer, which ignores every row that is not a statement.
    { announce: async () => undefined } as never,
    { announce: async () => undefined } as never,
    { announce: async () => undefined } as never,
    { announce: async () => undefined } as never,
  );
  disputes = new DisputeWebhookHandler(
    dataSource.getRepository(DisputeRow),
    ledger,
    {} as never,
    {} as never,
    announcer as never,
    lifetime,
    {
      fulfil: async () => false,
      reconcile: async () => 0,
      revokeAll: async () => 0,
      packForStoreProduct: async () => null,
    } as never,
    { announce: async () => undefined } as never,
    // P103b: the donation announcer, which ignores every row that is not a donation.
    { announce: async () => undefined } as never,
  );
  dunning = new DunningService(
    rows,
    subscriptions,
    config as never,
    { add: async (...args: unknown[]) => queued.push(args) } as never,
    { trigger: async (input: unknown) => told.push(input) } as never,
    stripe,
    pricing,
  );
  plans = new PlanService(
    planRepository,
    dataSource.getRepository(PlanEntitlementRow),
    dataSource.getRepository(UserSubscriptionRow),
    dataSource,
    audit,
    events as never,
  );
}, 300_000);

// P92a · TASK-092a's acceptance: a lifetime sale is attributed like any other.
afterEach(async () => {
  await expectEveryTransactionAttributed(dataSource);
});

afterAll(async () => {
  if (dataSource.isInitialized) await dataSource.destroy();
});

beforeEach(async () => {
  // A perpetual row cites its charge, so it goes before the ledger.
  await dataSource.query('DELETE FROM billing_subscriptions');
  await dataSource.query('DELETE FROM user_subscriptions');
  await dataSource.query('DELETE FROM disputes');
  await dataSource.query('DELETE FROM transactions WHERE parent_transaction_id IS NOT NULL');
  await dataSource.query('DELETE FROM transactions');
  config.set('billing.lifetime_refund_policy', { windowDays: 14, revokeOn: 'full_refund' });
  queued.length = 0;
  told.length = 0;
});

/** Buy for `userId`, confirm in the "browser", and deliver the webhook twice. */
async function buy(userId = ANNA) {
  const result = await lifetime.purchase({
    userId,
    request: { planId: lifetimePlanId, surface: 'checkout' },
    region: 'GB',
  });
  const charge = await ledger.findById(result.transactionId);
  stripe.settleIntent(charge?.providerRef as string, 'succeeded');
  const event = { data: { object: { id: charge?.providerRef, metadata: {} } } };
  await intents.handle('payment_intent.succeeded', event);
  await intents.handle('payment_intent.succeeded', event);
  return { result, chargeId: result.transactionId, intentId: charge?.providerRef as string };
}

const rowOf = async (userId = ANNA) =>
  dataSource
    .getRepository(BillingSubscriptionRow)
    .findOne({ where: { userId, planId: lifetimePlanId } });
const projectionOf = async (userId = ANNA) =>
  dataSource.getRepository(UserSubscriptionRow).find({ where: { userId, planId: lifetimePlanId } });

describe('the sale is one payment', () => {
  it('records the charge pending, raises a PaymentIntent and grants nothing until it succeeds', async () => {
    const result = await lifetime.purchase({
      userId: ANNA,
      request: { planId: lifetimePlanId, surface: 'checkout' },
      region: 'GB',
    });

    expect(result).toMatchObject({
      status: 'pending',
      plan: { planId: lifetimePlanId, amount: 14_900, currency: 'GBP' },
      subscription: null,
    });
    expect(result.clientSecret).not.toBeNull();
    expect(stripe.calls.map((call) => call.method)).not.toContain('createSubscription');
    expect(await ledger.findById(result.transactionId)).toMatchObject({
      type: 'subscription',
      status: 'pending',
      amount: 14_900,
      stream: 'subscription_consumer',
      region: 'GB',
      planId: lifetimePlanId,
      surface: 'checkout',
    });
    expect(await rowOf()).toBeNull();
  });

  it('keeps a browser-confirmed charge open through a declined card', async () => {
    const result = await lifetime.purchase({
      userId: ANNA,
      request: { planId: lifetimePlanId, surface: 'checkout' },
      region: 'GB',
    });
    const charge = await ledger.findById(result.transactionId);
    await intents.handle('payment_intent.payment_failed', {
      data: { object: { id: charge?.providerRef, last_payment_error: { code: 'card_declined' } } },
    });
    expect((await ledger.findById(result.transactionId))?.status).toBe('pending');

    // The second card works on the same intent.
    stripe.settleIntent(charge?.providerRef as string, 'succeeded');
    await intents.handle('payment_intent.succeeded', {
      data: { object: { id: charge?.providerRef, metadata: {} } },
    });
    expect((await rowOf())?.status).toBe('active');
  });

  it('grants it once, for good, when the money arrives — however often Stripe says so', async () => {
    const { chargeId } = await buy();

    const row = await rowOf();
    expect(row).toMatchObject({
      perpetual: true,
      purchaseTransactionId: chargeId,
      status: 'active',
      store: 'web',
      stripeSubscriptionId: null,
      currentPeriodEnd: null,
      trialEndsAt: null,
      graceEndsAt: null,
      nextRetryAt: null,
      autoRenew: false,
      cancelAtPeriodEnd: false,
      region: 'GB',
    });
    expect(await dataSource.getRepository(BillingSubscriptionRow).count()).toBe(1);
    expect(await projectionOf()).toMatchObject([
      { status: 'active', renewsAt: null, endsAt: null, store: 'web' },
    ]);
    expect((await ledger.findById(chargeId))?.status).toBe('succeeded');
  });

  it('refuses a plan the account already holds before anybody is charged', async () => {
    await buy();
    const intentsBefore = stripe.calls.filter((call) => call.method === 'createPaymentIntent');

    await expect(
      lifetime.purchase({
        userId: ANNA,
        request: { planId: lifetimePlanId, surface: 'checkout' },
        region: 'GB',
      }),
    ).rejects.toMatchObject({ reason: 'already_subscribed' });
    expect(stripe.calls.filter((call) => call.method === 'createPaymentIntent')).toHaveLength(
      intentsBefore.length,
    );
  });

  it('refunds a second paid charge for a plan already held rather than keeping it', async () => {
    // Two tabs: both checkouts pass the pre-check while nothing is held yet.
    const first = await lifetime.purchase({
      userId: ANNA,
      request: { planId: lifetimePlanId, surface: 'checkout' },
      region: 'GB',
    });
    const second = await lifetime.purchase({
      userId: ANNA,
      request: { planId: lifetimePlanId, surface: 'checkout' },
      region: 'GB',
    });
    for (const { transactionId } of [first, second]) {
      const charge = await ledger.findById(transactionId);
      stripe.settleIntent(charge?.providerRef as string, 'succeeded');
      await intents.handle('payment_intent.succeeded', {
        data: { object: { id: charge?.providerRef, metadata: {} } },
      });
    }

    expect(await dataSource.getRepository(BillingSubscriptionRow).count()).toBe(1);
    expect((await rowOf())?.purchaseTransactionId).toBe(first.transactionId);
    expect((await ledger.findById(second.transactionId))?.status).toBe('refunded');
    expect((await ledger.findById(first.transactionId))?.status).toBe('succeeded');
  });

  it('is not what the subscription checkout sells, and a renewing plan is not bought here', async () => {
    await expect(
      subscriptions.subscribe({
        userId: ANNA,
        input: { planId: lifetimePlanId, surface: 'checkout' },
        region: 'GB',
      }),
    ).rejects.toMatchObject({ reason: 'one_off_plan' });
    expect(stripe.calls.map((call) => call.method)).not.toContain('createSubscription');

    await expect(
      lifetime.purchase({
        userId: ANNA,
        request: { planId: monthlyPlanId, surface: 'checkout' },
        region: 'GB',
      }),
    ).rejects.toMatchObject({ reason: 'recurring_plan' });
  });
});

describe('a lifetime plan never renews', () => {
  it('is refused, by PostgreSQL, every column a renewal would write', async () => {
    await buy();
    const row = await rowOf();
    const renewals: Record<string, unknown>[] = [
      { currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000) },
      { nextRetryAt: new Date(Date.now() + 86_400_000) },
      { dunningAttempt: 1 },
      { graceEndsAt: new Date(Date.now() + 86_400_000) },
      { trialEndsAt: new Date(Date.now() + 86_400_000) },
      { snoozedUntil: new Date(Date.now() + 86_400_000) },
      { autoRenew: true },
      { cancelAtPeriodEnd: true },
      { stripeSubscriptionId: 'sub_renews' },
      { status: 'past_due' },
      { status: 'grace' },
      { purchaseTransactionId: null },
    ];
    for (const patch of renewals) {
      await expect(
        rows.patch(row?.id as string, patch as never),
        JSON.stringify(patch),
      ).rejects.toThrow(/billing_subscriptions_perpetual/u);
    }
    expect(await rowOf()).toMatchObject({ status: 'active', currentPeriodEnd: null });
  });

  it('is ignored by dunning, and refused cancel, snooze, resume and a plan change', async () => {
    await buy();
    const row = (await rowOf()) as BillingSubscriptionRow;

    await dunning.onPaymentFailed({ subscriptionId: row.id, invoiceId: 'in_1', amount: 14_900 });
    await dunning.retry({ subscriptionId: row.id, invoiceId: 'in_1', attempt: 1 });
    expect(queued).toEqual([]);
    expect(told).toEqual([]);
    expect(await rowOf()).toMatchObject({ dunningAttempt: 0, nextRetryAt: null });

    const refusals = [
      () =>
        subscriptions.cancel({
          userId: ANNA,
          subscriptionId: row.id,
          input: { reason: 'not_using', immediate: false },
        }),
      () => subscriptions.snooze({ userId: ANNA, subscriptionId: row.id, days: 7 }),
      () => subscriptions.resume({ userId: ANNA, subscriptionId: row.id }),
      () =>
        subscriptions.changePlan({ userId: ANNA, subscriptionId: row.id, planId: monthlyPlanId }),
    ];
    for (const refusal of refusals) {
      const attempt = refusal();
      await expect(attempt).rejects.toBeInstanceOf(SubscriptionRejectedError);
      await expect(attempt).rejects.toMatchObject({ reason: 'not_renewing' });
    }
    expect(await projectionOf()).toMatchObject([
      { status: 'active', renewsAt: null, endsAt: null },
    ]);
  });

  it('keeps its plan from crossing the lifetime boundary once anybody holds it', async () => {
    await buy();
    const input = {
      name: 'Premium for life',
      price: { amount: 14_900, currency: 'GBP' as const },
      interval: 'annual' as const,
      geoPricing: {},
      trialDays: 0,
      addons: [],
      graceDays: 0,
      categoryEligibility: [],
      countryEligibility: [],
      status: 'active' as const,
      isDefault: false,
      firstTimeFree: false,
    };
    await expect(plans.update(lifetimePlanId, input, null)).rejects.toMatchObject({
      reason: 'interval_locked',
    });
    expect((await dataSource.getRepository(Plan).findOneBy({ id: lifetimePlanId }))?.interval).toBe(
      'lifetime',
    );
  });
});

describe('it ends only when its money is taken back', () => {
  it('refunds itself inside the window and gives the plan back', async () => {
    const { chargeId } = await buy();
    const row = (await rowOf()) as BillingSubscriptionRow;

    const refunded = await lifetime.refund({ userId: ANNA, subscriptionId: row.id });

    expect(refunded).toMatchObject({ status: 'cancelled', perpetual: true });
    expect((await ledger.findById(chargeId))?.status).toBe('refunded');
    const [projected] = await projectionOf();
    expect(projected?.status).toBe('cancelled');
    expect(projected?.endsAt).not.toBeNull();
    await expect(lifetime.refund({ userId: ANNA, subscriptionId: row.id })).rejects.toMatchObject({
      reason: 'not_refundable',
    });
  });

  it('refuses a self-service refund when the policy closes the window, and somebody else’s', async () => {
    await buy();
    const row = (await rowOf()) as BillingSubscriptionRow;

    await expect(lifetime.refund({ userId: BRUNO, subscriptionId: row.id })).rejects.toMatchObject({
      reason: 'not_found',
    });
    config.set('billing.lifetime_refund_policy', { windowDays: 0, revokeOn: 'full_refund' });
    await expect(lifetime.refund({ userId: ANNA, subscriptionId: row.id })).rejects.toMatchObject({
      reason: 'window_closed',
    });
    // Back-date the purchase past a 14-day window.
    config.set('billing.lifetime_refund_policy', { windowDays: 14, revokeOn: 'full_refund' });
    await dataSource.query(
      `UPDATE billing_subscriptions SET created_at = now() - interval '15 days' WHERE id = $1`,
      [row.id],
    );
    await expect(lifetime.refund({ userId: ANNA, subscriptionId: row.id })).rejects.toMatchObject({
      reason: 'window_closed',
    });
    expect((await rowOf())?.status).toBe('active');
  });

  it('keeps it after a partial refund under full_refund, and ends it under any_refund', async () => {
    const { chargeId } = await buy();
    await refunds.refund({
      transactionId: chargeId,
      actorId: null,
      amount: 5_000,
      surface: 'admin',
      enforceWindow: false,
    });
    await lifetime.reconcile(chargeId);
    expect((await ledger.findById(chargeId))?.status).toBe('partially_refunded');
    expect((await rowOf())?.status).toBe('active');

    config.set('billing.lifetime_refund_policy', { windowDays: 14, revokeOn: 'any_refund' });
    await lifetime.reconcile(chargeId);
    expect((await rowOf())?.status).toBe('cancelled');
    expect(await projectionOf()).toMatchObject([{ status: 'cancelled' }]);
  });

  it('survives an open dispute and ends when the dispute is lost', async () => {
    const { chargeId, intentId } = await buy();
    const dispute = (status: string) => ({
      data: {
        object: {
          id: 'dp_092b',
          payment_intent: intentId,
          amount: 14_900,
          currency: 'gbp',
          reason: 'fraudulent',
          status,
        },
      },
    });

    await disputes.handle('charge.dispute.created', dispute('needs_response'));
    expect((await ledger.findById(chargeId))?.status).toBe('disputed');
    expect((await rowOf())?.status).toBe('active');

    await disputes.handle('charge.dispute.closed', dispute('lost'));
    expect((await ledger.findById(chargeId))?.status).toBe('reversed');
    expect((await rowOf())?.status).toBe('cancelled');
  });
});
