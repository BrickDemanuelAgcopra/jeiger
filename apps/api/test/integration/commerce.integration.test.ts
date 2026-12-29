/* oxlint-disable no-await-in-loop -- the loops here write to PostgreSQL in an
   order the assertions depend on; running them together would make the ledger
   totals and the webhook-claim race nondeterministic. */
/**
 * Commerce against a real PostgreSQL — `PAY-1`, `PLAN-3`, `MON-1`
 * (P26 · TASK-026).
 *
 * **All four of TASK-026's acceptance criteria, end to end**, plus the five
 * database properties a fake cannot have.
 *
 * 1. **"Stripe test-mode integration test: subscription create → webhook →
 *    entitlement cache invalidated."** This repository has no Stripe test keys
 *    (`docs/IMPLEMENTATION_PLAN.md` §5 lists them as a prerequisite and
 *    `apps/api/.env` still holds `sk_test_replace_me`), so the *provider* is
 *    `FakeStripeGateway` and everything else is real: a real
 *    `billing_subscriptions` row, a real `user_subscriptions` projection
 *    through `SUBSCRIPTION_WRITER`, a real `subscription.changed` publish, and
 *    a **real signature verification** on the webhook — signed with
 *    `Stripe.webhooks.generateTestHeaderString` against a real `whsec_` secret
 *    and verified by the same `constructEvent` production calls. The live-API
 *    variant is `commerce-stripe-live.integration.test.ts`, which skips itself
 *    until a real key is present.
 * 2. **"Fee-resolver property tests"** are pure and live in
 *    `packages/contracts/test/fees.test.ts`; what is asserted here is the
 *    resolution against the real table and its partial index.
 * 3. **"Ledger invariant test"** — the CHECK constraints, the immutability
 *    trigger and the concurrent-refund lock, none of which a fake has.
 * 4. **"A replayed webhook is a no-op"** — against the real unique index, with
 *    two deliveries racing through `Promise.all`.
 *
 * The five database properties:
 *
 * - the `transactions_no_money_edit` trigger refuses an UPDATE of a money
 *   column, and **permits** the payer/payee nulling an `AUTH-6` erasure does;
 * - `transactions_refund_within_parent()` refuses a reversal that would exceed
 *   the charge, **under concurrency**, which the service's own check cannot;
 * - `webhook_events_delivery_unique` resolves two simultaneous deliveries to
 *   one dispatch;
 * - `billing_subscriptions_cancel_check` makes "cancelled with no reason"
 *   unexpressible;
 * - `payment_methods_one_default` makes two defaults unexpressible.
 */

import { randomUUID } from 'node:crypto';

import { DataSource } from 'typeorm';
import { Stripe } from 'stripe';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreatePlansAndQuotas1789000700000 } from '../../src/migrations/1789000700000-CreatePlansAndQuotas.js';
import { ListingUserSubscriptions1789019300000 } from '../../src/migrations/1789019300000-ListingUserSubscriptions.js';
import { CreateCommerceTables1789001900000 } from '../../src/migrations/1789001900000-CreateCommerceTables.js';
import { TransactionAttribution1789008500000 } from '../../src/migrations/1789008500000-TransactionAttribution.js';
import { TransactionBrand1789011610000 } from '../../src/migrations/1789011610000-TransactionBrand.js';
import { LifetimePlans1789008600000 } from '../../src/migrations/1789008600000-LifetimePlans.js';
import { PriceBooks1789008700000 } from '../../src/migrations/1789008700000-PriceBooks.js';
import { OrganizerPlanPricing1789008800000 } from '../../src/migrations/1789008800000-OrganizerPlanPricing.js';
import { OrganizerSubscriptionQuantity1789008810000 } from '../../src/migrations/1789008810000-OrganizerSubscriptionQuantity.js';
import { ListingBillingSubscriptions1789019310000 } from '../../src/migrations/1789019310000-ListingBillingSubscriptions.js';
import { StoreBilling1789005900000 } from '../../src/migrations/1789005900000-StoreBilling.js';
import {
  BillingProfileRow,
  BillingSubscriptionRow,
  PaymentMethodRow,
} from '../../src/modules/commerce/entities/billing.entity.js';
import {
  CouponRedemptionRow,
  CouponRow,
  InvoiceRow,
  PayoutAccountRow,
  PayoutRow,
  WebhookEventRow,
} from '../../src/modules/commerce/entities/commerce-ops.entity.js';
import { BillingStore } from '../../src/modules/commerce/billing/billing.store.js';
import { ConnectStore } from '../../src/modules/commerce/connect/connect.store.js';
import { CouponStore } from '../../src/modules/commerce/coupons/coupon.store.js';
import { InvoiceStore } from '../../src/modules/commerce/invoices/invoice.store.js';
import { TransactionRow } from '../../src/modules/commerce/entities/transaction.entity.js';
import { LedgerService } from '../../src/modules/commerce/ledger/ledger.service.js';
import { LedgerStore } from '../../src/modules/commerce/ledger/ledger.store.js';
import { SubscriptionService } from '../../src/modules/commerce/subscriptions/subscription.service.js';
import { SubscriptionStore } from '../../src/modules/commerce/subscriptions/subscription.store.js';
import { SubscriptionWebhookHandler } from '../../src/modules/commerce/webhooks/handlers/subscription.handler.js';
import { WebhookLogStore } from '../../src/modules/commerce/webhooks/webhook-log.store.js';
import { WebhookDispatcherService } from '../../src/modules/commerce/webhooks/webhook-dispatcher.service.js';
import { FeeResolverService } from '../../src/modules/monetization/fees/fee-resolver.service.js';
import { FeeScheduleRowEntity } from '../../src/modules/monetization/entities/fee-schedule.entity.js';
import { FeeStore } from '../../src/modules/monetization/fees/fee.store.js';
import { Plan } from '../../src/modules/entitlement/entities/plan.entity.js';
import { FinanceReadModelService } from '../../src/modules/commerce/finance/finance-read-model.service.js';
import { UserSubscriptionRow } from '../../src/modules/entitlement/entities/user-subscription.entity.js';
import { SubscriptionWriterService } from '../../src/modules/entitlement/subscriptions/subscription-writer.service.js';
import {
  FakePlanPricing,
  FakeRestrictions,
  FakeStripeGateway,
  TEST_WEBHOOK_SECRET,
  fakeConfig,
  signedStripeDelivery,
  stripeEvent,
  organizerSeatsOver,
} from '../modules/commerce/support/commerce-fakes.js';
import {
  attributedLedger,
  expectEveryTransactionAttributed,
} from '../support/ledger-attribution.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const ALICE = 'aaaaaaaa-0000-4000-8000-00000000026a';
const VENUE = 'bbbbbbbb-0000-4000-8000-00000000026b';

let dataSource: DataSource;
let ledgerStore: LedgerStore;
let ledger: LedgerService;
let feeStore: FeeStore;
let fees: FeeResolverService;
let subscriptionStore: SubscriptionStore;
let subscriptions: SubscriptionService;
let writer: SubscriptionWriterService;
let dispatcher: WebhookDispatcherService;
let stripe: FakeStripeGateway;
let pricing: FakePlanPricing;
let billingStore: BillingStore;
let couponStore: CouponStore;
let invoiceStore: InvoiceStore;
let connectStore: ConnectStore;
let webhookLog: WebhookLogStore;
let publishes: { name: string; subject: { id: string } }[];
let premiumPlanId: string;

const config = fakeConfig();

beforeAll(async () => {
  dataSource = new DataSource(dataSourceOptionsFrom(env));
  await dataSource.initialize();

  // Each integration file owns the database while it runs (`fileParallelism`
  // is off), so it starts from an empty schema.
  await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');

  const runner = dataSource.createQueryRunner();
  for (const Migration of [
    CreateConfigAndAdminAudit1789000000000,
    // `billing_subscriptions.plan_id` references `plans`, which is P14's.
    CreatePlansAndQuotas1789000700000,
    ListingUserSubscriptions1789019300000,
    CreateCommerceTables1789001900000,
    // P78: `BillingSubscriptionRow` maps the store columns.
    StoreBilling1789005900000,
    // P92a · `partner_id`, `billing_subscriptions.region`, attribution frozen.
    TransactionAttribution1789008500000,
    // TASK-107b · `transactions.brand_id`, which `TransactionRow` declares.
    TransactionBrand1789011610000,
    // TASK-092b · `perpetual`, `purchase_transaction_id`, the 3- and 6-month intervals.
    LifetimePlans1789008600000,
    // TASK-092c · `plan_prices`, `price_tests`, the sale's price row and test variant.
    PriceBooks1789008700000,
    OrganizerPlanPricing1789008800000,
    OrganizerSubscriptionQuantity1789008810000,
    ListingBillingSubscriptions1789019310000,
  ]) {
    await new Migration().up(runner);
  }
  await runner.release();

  // One sellable plan, written directly: the plan builder is P14's surface and
  // this file is about what happens *after* somebody subscribes to one.
  const plan = await dataSource.getRepository(Plan).save(
    dataSource.getRepository(Plan).create({
      slug: 'premium_test',
      audience: 'consumer',
      name: 'Premium',
      interval: 'monthly',
      priceJson: { amount: 1_000, currency: 'USD' },
      status: 'active',
    }),
  );
  premiumPlanId = plan.id;

  ledgerStore = new LedgerStore(dataSource.getRepository(TransactionRow), dataSource);
  feeStore = new FeeStore(dataSource.getRepository(FeeScheduleRowEntity));
  fees = new FeeResolverService(feeStore, config);
  ledger = attributedLedger(dataSource, ledgerStore, fees);

  publishes = [];
  const events = {
    publish: vi.fn(async (input: { name: string; subject: { id: string } }) => {
      publishes.push(input);
      return { envelope: {}, streamId: '1-0' };
    }),
  };
  writer = new SubscriptionWriterService(dataSource, events as never);

  stripe = new FakeStripeGateway();
  pricing = new FakePlanPricing().set({
    planId: premiumPlanId,
    name: 'Premium',
    amount: 1_000,
    graceDays: 7,
  });
  subscriptionStore = new SubscriptionStore(
    dataSource.getRepository(BillingSubscriptionRow),
    dataSource,
  );

  const restrictions = new FakeRestrictions();
  const billing = {
    assertNotFrozen: async (userId: string) => {
      await restrictions.isRestricted(userId, 'payments_frozen');
    },
    assertConfigured: () => undefined,
    ensureCustomer: async (userId: string) =>
      stripe.ensureCustomer({ userId, existingCustomerId: null }),
    defaultMethodProviderId: async () => 'pm_default',
    providerIdFor: async () => 'pm_default',
  };

  subscriptions = new SubscriptionService(
    subscriptionStore,
    billing as never,
    { validate: async () => ({ ok: false, reason: 'unknown' }) } as never,
    config,
    stripe,
    pricing,
    writer,
    organizerSeatsOver({ store: subscriptionStore, config, stripe, pricing }),
  );

  billingStore = new BillingStore(
    dataSource.getRepository(BillingProfileRow),
    dataSource.getRepository(PaymentMethodRow),
    dataSource,
  );
  couponStore = new CouponStore(
    dataSource.getRepository(CouponRow),
    dataSource.getRepository(CouponRedemptionRow),
    dataSource,
  );
  invoiceStore = new InvoiceStore(dataSource.getRepository(InvoiceRow), dataSource);
  connectStore = new ConnectStore(
    dataSource.getRepository(PayoutAccountRow),
    dataSource.getRepository(PayoutRow),
    dataSource,
  );
  webhookLog = new WebhookLogStore(dataSource.getRepository(WebhookEventRow));

  const subscriptionHandler = new SubscriptionWebhookHandler(
    subscriptionStore,
    subscriptions,
    pricing,
  );
  const noop = { handle: async () => undefined };

  dispatcher = new WebhookDispatcherService(
    webhookLog,
    noop as never,
    subscriptionHandler,
    noop as never,
    noop as never,
    { handleAccountUpdated: async () => undefined, handlePayout: async () => undefined } as never,
  );
}, 300_000);

// P92a · TASK-092a's acceptance: every row a test left is attributed.
afterEach(async () => {
  await expectEveryTransactionAttributed(dataSource);
});

afterAll(async () => {
  if (dataSource.isInitialized) await dataSource.destroy();
});

beforeEach(async () => {
  /*
   * `DELETE`, not `TRUNCATE`.
   *
   * `transactions` refuses TRUNCATE — that is the point of the table — and a
   * `TRUNCATE … CASCADE` of `fee_schedule` reaches it through
   * `transactions.fee_schedule_id` and is refused too. Which is the statement-
   * level trigger doing exactly its job: the one command that empties a ledger
   * in a line does not work, even indirectly. Everything else is deleted rather
   * than truncated for the mirror-image reason — a bare `TRUNCATE` of a table
   * another references is refused by PostgreSQL.
   *
   * Children before parents throughout, because `transactions.parent_transaction_id`
   * and `coupon_redemptions.billing_subscription_id` both restrict.
   */
  await dataSource.query('DELETE FROM transactions WHERE parent_transaction_id IS NOT NULL');
  await dataSource.query('DELETE FROM transactions');
  for (const table of [
    'coupon_redemptions',
    'coupons',
    'payouts',
    'payout_accounts',
    'invoices',
    'billing_subscriptions',
    'user_subscriptions',
    'webhook_events',
    'payment_methods',
    'billing_profiles',
    'fee_schedule',
  ]) {
    await dataSource.query(`DELETE FROM ${table}`);
  }
  publishes.length = 0;
});

/* ========================================================================== */
/* 1. subscription create → webhook → entitlement cache invalidated           */
/* ========================================================================== */

describe('subscription create → webhook → entitlement cache invalidated', () => {
  it('writes both rows and publishes subscription.changed', async () => {
    const created = await subscriptions.subscribe({
      userId: ALICE,
      input: { planId: premiumPlanId, surface: 'checkout' },
      region: 'US',
    });

    // The commerce row.
    expect(created.status).toBe('active');
    expect(created.stripeSubscriptionId).not.toBeNull();

    // The entitlement projection — the row PDD §6's resolver reads.
    const projected = await dataSource
      .getRepository(UserSubscriptionRow)
      .findOne({ where: { userId: ALICE } });
    expect(projected?.planId).toBe(premiumPlanId);
    expect(projected?.status).toBe('active');
    expect(projected?.externalId).toBe(created.stripeSubscriptionId);

    // The event that drops `entitlement:v1:{userId}` in every replica.
    expect(publishes.map((entry) => entry.name)).toContain('subscription.changed');
    expect(publishes.at(-1)?.subject.id).toBe(ALICE);
  });

  it('carries a renewal through a signature-verified webhook to the projection', async () => {
    const created = await subscriptions.subscribe({
      userId: ALICE,
      input: { planId: premiumPlanId, surface: 'checkout' },
    });
    publishes.length = 0;

    const nextPeriodEnd = Math.floor(Date.now() / 1_000) + 60 * 86_400;
    const event = stripeEvent('customer.subscription.updated', {
      id: created.stripeSubscriptionId,
      status: 'active',
      cancel_at_period_end: false,
      trial_end: null,
      items: {
        data: [
          {
            current_period_start: Math.floor(Date.now() / 1_000),
            current_period_end: nextPeriodEnd,
          },
        ],
      },
    });

    // The signature is real: signed by Stripe's own signer and verified by the
    // same `constructEvent` the controller calls. A fake gateway cannot prove
    // this, which is why verification is deliberately outside the port.
    const { body, signature } = signedStripeDelivery(event);
    const verified = Stripe.webhooks.constructEvent(body, signature, TEST_WEBHOOK_SECRET);

    const outcome = await dispatcher.dispatch({
      id: verified.id,
      type: verified.type,
      payload: verified as unknown as Record<string, unknown>,
    });

    expect(outcome.status).toBe('processed');

    const projected = await dataSource
      .getRepository(UserSubscriptionRow)
      .findOne({ where: { userId: ALICE } });
    expect(projected?.renewsAt?.getTime()).toBe(nextPeriodEnd * 1_000);
    // The renewal invalidated the cache.
    expect(publishes.map((entry) => entry.name)).toContain('subscription.changed');
  });

  it('refuses a forged signature', async () => {
    const { body } = signedStripeDelivery(stripeEvent('invoice.paid', { id: 'in_1' }));
    const forged = Stripe.webhooks.generateTestHeaderString({
      payload: body,
      secret: 'whsec_not_the_endpoint_secret',
    });

    expect(() => Stripe.webhooks.constructEvent(body, forged, TEST_WEBHOOK_SECRET)).toThrow();
  });

  it('publishes nothing when a delivery changes nothing an entitlement depends on', async () => {
    // Stripe sends `customer.subscription.updated` for metadata edits too. An
    // event per delivery would drop every subscriber's cache on a provider
    // housekeeping sweep.
    const created = await subscriptions.subscribe({
      userId: ALICE,
      input: { planId: premiumPlanId, surface: 'checkout' },
    });

    const row = await subscriptionStore.findById(created.id);
    const state = {
      userId: ALICE,
      planId: premiumPlanId,
      status: row!.status,
      renewsAt: row!.currentPeriodEnd?.toISOString() ?? null,
      endsAt: null,
      store: 'web' as const,
      externalId: row!.stripeSubscriptionId!,
    };
    await writer.project(state);
    publishes.length = 0;

    const again = await writer.project(state);
    expect(again.outcome).toBe('unchanged');
    expect(publishes).toHaveLength(0);
  });
});

/* ========================================================================== */
/* 4. a replayed webhook is a no-op                                           */
/* ========================================================================== */

describe('a replayed webhook is a no-op', () => {
  it('records one row and dispatches once, however many times it arrives', async () => {
    const created = await subscriptions.subscribe({
      userId: ALICE,
      input: { planId: premiumPlanId, surface: 'checkout' },
    });

    const event = stripeEvent('customer.subscription.updated', {
      id: created.stripeSubscriptionId,
      status: 'past_due',
      cancel_at_period_end: false,
      items: { data: [{ current_period_end: Math.floor(Date.now() / 1_000) + 86_400 }] },
    });

    const first = await dispatcher.dispatch({
      id: event['id'] as string,
      type: 'customer.subscription.updated',
      payload: event,
    });
    const second = await dispatcher.dispatch({
      id: event['id'] as string,
      type: 'customer.subscription.updated',
      payload: event,
    });

    expect(first.status).toBe('processed');
    expect(second.status).toBe('duplicate');
    expect(first.webhookEventId).toBe(second.webhookEventId);

    const rows = await dataSource.getRepository(WebhookEventRow).find();
    expect(rows).toHaveLength(1);
  });

  it('resolves two simultaneous deliveries to one dispatch', async () => {
    // The check-then-act window a fake cannot have. Stripe's retry schedule
    // starts at seconds, so a pod that was slow to answer genuinely does get a
    // second delivery while the first is still running.
    const created = await subscriptions.subscribe({
      userId: ALICE,
      input: { planId: premiumPlanId, surface: 'checkout' },
    });

    const event = stripeEvent('customer.subscription.updated', {
      id: created.stripeSubscriptionId,
      status: 'active',
      cancel_at_period_end: false,
      items: { data: [{ current_period_end: Math.floor(Date.now() / 1_000) + 86_400 }] },
    });
    const delivery = {
      id: event['id'] as string,
      type: 'customer.subscription.updated',
      payload: event,
    };

    const outcomes = await Promise.all([
      dispatcher.dispatch(delivery),
      dispatcher.dispatch(delivery),
    ]);

    expect(outcomes.map((outcome) => outcome.status).toSorted()).toEqual([
      'duplicate',
      'processed',
    ]);
    expect(await dataSource.getRepository(WebhookEventRow).count()).toBe(1);
  });
});

/* ========================================================================== */
/* 3. ledger invariants — the constraints and the trigger                     */
/* ========================================================================== */

describe('the ledger', () => {
  async function charge(amount = 1_000, providerRef = `pi_${randomUUID()}`) {
    return ledger.record({
      type: 'settlement',
      payerId: ALICE,
      payeeId: VENUE,
      amount,
      feeAmount: 0,
      taxAmount: 0,
      currency: 'USD',
      stream: 'commission_costshare',
      surface: 'event',
      // P92a · a sale is attributed to where it happened (the sweep in afterEach).
      region: 'US',
      provider: 'stripe',
      providerRef,
      status: 'succeeded',
      metadata: {},
    } as never);
  }

  it('refuses to change a money column after insert', async () => {
    const row = await charge();

    await expect(
      dataSource.query('UPDATE transactions SET amount = $1 WHERE id = $2', [999, row.id]),
    ).rejects.toThrow(/append-only ledger/);

    await expect(
      dataSource.query('UPDATE transactions SET currency = $1 WHERE id = $2', ['EUR', row.id]),
    ).rejects.toThrow(/append-only ledger/);
  });

  it('refuses to rewrite a row’s attribution after insert (P92a)', async () => {
    // A revenue split that could be rewritten after the fact records nothing.
    const row = await charge();

    for (const [column, value] of [
      ['region', 'FR'],
      ['plan_id', randomUUID()],
      ['partner_id', randomUUID()],
      ['fee_schedule_id', randomUUID()],
    ] as const) {
      // eslint-disable-next-line no-await-in-loop -- four refusals, each reported by name
      await expect(
        dataSource.query(`UPDATE transactions SET ${column} = $1 WHERE id = $2`, [value, row.id]),
      ).rejects.toThrow(/append-only ledger/);
    }
  });

  it('permits the status and the payer/payee nulling an erasure does', async () => {
    // `payer_id` and `payee_id` are outside the trigger's list on purpose: an
    // `AUTH-6` erasure may not delete a financial record, so detaching it is
    // the only thing it can do.
    const row = await charge();

    await dataSource.query('UPDATE transactions SET status = $1 WHERE id = $2', [
      'disputed',
      row.id,
    ]);
    await dataSource.query('UPDATE transactions SET payer_id = NULL WHERE id = $1', [row.id]);

    const after = await ledgerStore.findById(row.id);
    expect(after?.status).toBe('disputed');
    expect(after?.payerId).toBeNull();
    // The money is still exactly what it was.
    expect(after?.amount).toBe(1_000);
  });

  it('refuses TRUNCATE, by two independent mechanisms', async () => {
    /*
     * A bare `TRUNCATE transactions` never reaches the trigger: PostgreSQL
     * refuses it first, because `disputes.transaction_id` and the table's own
     * `parent_transaction_id` reference it. That is a real protection and it is
     * worth asserting — but it is incidental, and it would disappear the day
     * those foreign keys did.
     *
     * `CASCADE` is the statement that gets past the foreign keys, and that is
     * where the statement-level trigger answers. Both are asserted, because the
     * second is the one this migration installed on purpose.
     */
    await expect(dataSource.query('TRUNCATE transactions')).rejects.toThrow(
      /referenced in a foreign key/,
    );
    await expect(dataSource.query('TRUNCATE transactions CASCADE')).rejects.toThrow(
      /append-only ledger/,
    );
  });

  it('refuses a fee larger than the amount', async () => {
    await expect(
      dataSource.query(
        `INSERT INTO transactions (type, amount, fee_amount, currency, surface, provider, status)
         VALUES ('subscription', 100, 500, 'USD', 'checkout', 'stripe', 'succeeded')`,
      ),
    ).rejects.toThrow(/transactions_fee_check/);
  });

  it('refuses a reversal with no parent and a sale with one', async () => {
    const row = await charge();

    await expect(
      dataSource.query(
        `INSERT INTO transactions (type, amount, currency, surface, provider, status)
         VALUES ('refund', 100, 'USD', 'admin', 'stripe', 'succeeded')`,
      ),
    ).rejects.toThrow(/transactions_reversal_check/);

    await expect(
      dataSource.query(
        `INSERT INTO transactions (type, amount, currency, surface, provider, status, parent_transaction_id)
         VALUES ('subscription', 100, 'USD', 'admin', 'stripe', 'succeeded', $1)`,
        [row.id],
      ),
    ).rejects.toThrow(/transactions_reversal_check/);
  });

  it('refuses a reversal in another currency', async () => {
    const row = await charge();

    await expect(
      dataSource.query(
        `INSERT INTO transactions (type, amount, currency, surface, provider, status, parent_transaction_id)
         VALUES ('refund', 100, 'EUR', 'admin', 'stripe', 'succeeded', $1)`,
        [row.id],
      ),
    ).rejects.toThrow(/reversal is EUR/);
  });

  it('refuses reversals totalling more than the charge, under concurrency', async () => {
    // The property the service's own check cannot have: two partial refunds
    // arriving together would each read the same stale total and each pass.
    // `transactions_refund_within_parent()` locks the parent first.
    const row = await charge(1_000);

    const outcomes = await Promise.allSettled([
      ledger.recordReversal({
        parentTransactionId: row.id,
        type: 'refund',
        amount: 700,
        provider: 'stripe',
        providerRef: `re_${randomUUID()}`,
        status: 'succeeded',
        surface: 'admin',
      }),
      ledger.recordReversal({
        parentTransactionId: row.id,
        type: 'refund',
        amount: 700,
        provider: 'stripe',
        providerRef: `re_${randomUUID()}`,
        status: 'succeeded',
        surface: 'admin',
      }),
    ]);

    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);

    const parent = await ledgerStore.findById(row.id);
    expect(parent?.refundedAmount).toBe(700);
    expect(parent?.status).toBe('partially_refunded');
  });

  it('lands on `refunded` when a full refund arrives in two parts', async () => {
    const row = await charge(1_000);

    for (const amount of [600, 400]) {
      await ledger.recordReversal({
        parentTransactionId: row.id,
        type: 'refund',
        amount,
        provider: 'stripe',
        providerRef: `re_${randomUUID()}`,
        status: 'succeeded',
        surface: 'admin',
      });
    }

    const parent = await ledgerStore.findById(row.id);
    expect(parent?.refundedAmount).toBe(1_000);
    expect(parent?.status).toBe('refunded');
  });

  it('is idempotent on the provider reference', async () => {
    const reference = `pi_${randomUUID()}`;
    const first = await charge(1_000, reference);
    const second = await charge(1_000, reference);

    expect(second.id).toBe(first.id);
    expect(await dataSource.getRepository(TransactionRow).count()).toBe(1);
  });
});

/* ========================================================================== */
/* 2. fee resolution against the real table                                   */
/* ========================================================================== */

describe('fee resolution', () => {
  async function writeFee(overrides: Record<string, unknown>): Promise<void> {
    await dataSource.query(
      `INSERT INTO fee_schedule (stream, region, plan_id, partner_id, effective_date, fee_type, value, currency)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        overrides['stream'] ?? 'commission_costshare',
        overrides['region'] ?? null,
        overrides['planId'] ?? null,
        overrides['partnerId'] ?? null,
        overrides['effectiveDate'] ?? new Date('2026-01-01T00:00:00Z'),
        'pct',
        overrides['value'] ?? 500,
        'USD',
      ],
    );
  }

  it('applies the most specific active row and ignores a future one', async () => {
    await writeFee({ value: 500 });
    await writeFee({ region: 'US', value: 300 });
    await writeFee({ region: 'US', value: 100, effectiveDate: new Date('2099-01-01T00:00:00Z') });

    const resolved = await fees.resolveFee(
      { stream: 'commission_costshare', region: 'US' },
      10_000,
      'USD',
    );

    expect(resolved.feeAmount).toBe(300);
  });

  it('does not apply a region row to a caller who cannot be placed', async () => {
    await writeFee({ value: 500 });
    await writeFee({ region: 'DE', value: 100 });

    const resolved = await fees.resolveFee({ stream: 'commission_costshare' }, 10_000, 'USD');
    expect(resolved.feeAmount).toBe(500);
  });

  it('prices a ledger row and cites the schedule that did it', async () => {
    await writeFee({ region: 'US', value: 250 });

    const recorded = await ledger.recordPriced({
      type: 'settlement',
      payerId: ALICE,
      payeeId: VENUE,
      amount: 10_000,
      taxAmount: 0,
      currency: 'USD',
      stream: 'commission_costshare',
      surface: 'event',
      region: 'US',
      provider: 'stripe',
      providerRef: `pi_${randomUUID()}`,
      status: 'succeeded',
    } as never);

    expect(recorded.feeAmount).toBe(250);
    expect(recorded.feeScheduleId).not.toBeNull();
  });

  it('charges no fee when the table is empty', async () => {
    // `fee_schedule` ships empty. A platform with no monetization configured
    // must still be able to take a payment.
    const recorded = await ledger.recordPriced({
      type: 'settlement',
      payerId: ALICE,
      payeeId: VENUE,
      amount: 10_000,
      taxAmount: 0,
      currency: 'USD',
      stream: 'commission_costshare',
      surface: 'event',
      region: 'US',
      provider: 'stripe',
      providerRef: `pi_${randomUUID()}`,
      status: 'succeeded',
    } as never);

    expect(recorded.feeAmount).toBe(0);
    expect(recorded.feeScheduleId).toBeNull();
  });
});

/* ========================================================================== */
/* The remaining database properties                                          */
/* ========================================================================== */

describe('the constraints that make a bad state unexpressible', () => {
  it('refuses a cancellation with no reason', async () => {
    // `PLAN-3`'s "cancellation reasons" as a database rule rather than a form's
    // memory.
    await expect(
      dataSource.query(
        `INSERT INTO billing_subscriptions (user_id, plan_id, status, currency, cancelled_at)
         VALUES ($1, $2, 'cancelled', 'USD', now())`,
        [ALICE, premiumPlanId],
      ),
    ).rejects.toThrow(/billing_subscriptions_cancel_check/);
  });

  it('refuses a second live subscription to the same plan', async () => {
    await subscriptions.subscribe({
      userId: ALICE,
      input: { planId: premiumPlanId, surface: 'checkout' },
    });

    await expect(
      dataSource.query(
        `INSERT INTO billing_subscriptions (user_id, plan_id, status, currency)
         VALUES ($1, $2, 'active', 'USD')`,
        [ALICE, premiumPlanId],
      ),
    ).rejects.toThrow(/billing_subscriptions_live_unique/);
  });

  it('refuses two default payment methods for one account', async () => {
    const methods = dataSource.getRepository(PaymentMethodRow);
    await methods.save(
      methods.create({
        userId: ALICE,
        stripePaymentMethodId: 'pm_a',
        kind: 'card',
        brand: 'visa',
        last4: '4242',
        expMonth: 12,
        expYear: 2030,
        isDefault: true,
      }),
    );

    await expect(
      methods.save(
        methods.create({
          userId: ALICE,
          stripePaymentMethodId: 'pm_b',
          kind: 'card',
          brand: 'visa',
          last4: '4243',
          expMonth: 12,
          expYear: 2030,
          isDefault: true,
        }),
      ),
    ).rejects.toThrow(/payment_methods_one_default/);
  });

  it('refuses a fee row that is `tiered` with no ladder', async () => {
    await expect(
      dataSource.query(
        `INSERT INTO fee_schedule (stream, effective_date, fee_type, currency)
         VALUES ('gift_fee', now(), 'tiered', 'USD')`,
      ),
    ).rejects.toThrow(/fee_schedule_tiers_check/);
  });
});

/* ========================================================================== */
/* The store paths whose whole behaviour is SQL                               */
/* ========================================================================== */

describe('the upserts and races the SQL owns', () => {
  it('claims a coupon once and keeps the counter in step with the redemptions', async () => {
    // `CouponStore.claim` bumps the counter and inserts the redemption in one
    // conditional transaction. A check-then-insert is how a "limited to 100"
    // coupon is redeemed 140 times when it is shared on a deals site.
    const coupon = await dataSource.getRepository(CouponRow).save(
      dataSource.getRepository(CouponRow).create({
        code: 'RACE',
        name: 'Race',
        kind: 'pct',
        value: 2_000,
        duration: 'once',
        maxRedemptions: 1,
        planIds: [],
        countries: [],
      }),
    );

    const outcomes = await Promise.all([
      couponStore.claim(coupon.id, ALICE, null),
      couponStore.claim(coupon.id, VENUE, null),
    ]);

    expect(outcomes.filter(Boolean)).toHaveLength(1);
    expect((await couponStore.findById(coupon.id))?.redeemedCount).toBe(1);
    expect(await dataSource.getRepository(CouponRedemptionRow).count()).toBe(1);
  });

  it('refuses a second claim by the same account and rolls the counter back', async () => {
    const coupon = await dataSource.getRepository(CouponRow).save(
      dataSource.getRepository(CouponRow).create({
        code: 'ONCE',
        name: 'Once',
        kind: 'pct',
        value: 1_000,
        duration: 'once',
        planIds: [],
        countries: [],
      }),
    );

    expect(await couponStore.claim(coupon.id, ALICE, null)).toBe(true);
    expect(await couponStore.claim(coupon.id, ALICE, null)).toBe(false);
    // The rollback is what keeps these equal: the counter must not run ahead of
    // the redemptions.
    expect((await couponStore.findById(coupon.id))?.redeemedCount).toBe(1);
    expect(await dataSource.getRepository(CouponRedemptionRow).count()).toBe(1);
  });

  it('creates a billing profile once when two requests arrive together', async () => {
    const [left, right] = await Promise.all([
      billingStore.ensureProfile(ALICE, { country: 'US', currency: 'USD' }),
      billingStore.ensureProfile(ALICE, { country: 'GB', currency: 'GBP' }),
    ]);

    expect(left.userId).toBe(right.userId);
    expect(await dataSource.getRepository(BillingProfileRow).count()).toBe(1);
  });

  it('upserts an invoice without erasing the archived PDF a later event knows nothing about', async () => {
    // `pdf_object_key` is deliberately outside the update list: it is the
    // worker's column, and an `invoice.updated` arriving after the archive
    // would otherwise null it.
    const upsert = {
      userId: ALICE,
      stripeInvoiceId: 'in_upsert',
      number: 'JEIGER-1',
      status: 'paid' as const,
      amountDue: 1_000,
      amountPaid: 1_000,
      taxAmount: 80,
      creditAmount: 0,
      currency: 'USD' as const,
      periodStart: null,
      periodEnd: null,
    };

    await invoiceStore.upsert(upsert);
    const stored = await invoiceStore.findByStripeId('in_upsert');
    await invoiceStore.setPdfObjectKey(stored!.id, 'invoices/2026/x.pdf');

    await invoiceStore.upsert({ ...upsert, status: 'void', amountPaid: 0 });

    const after = await invoiceStore.findByStripeId('in_upsert');
    expect(after?.status).toBe('void');
    expect(after?.pdfObjectKey).toBe('invoices/2026/x.pdf');
    expect(await dataSource.getRepository(InvoiceRow).count()).toBe(1);
  });

  it('detaches an invoice from an erased account rather than deleting it', async () => {
    await invoiceStore.upsert({
      userId: ALICE,
      stripeInvoiceId: 'in_erase',
      number: null,
      status: 'paid',
      amountDue: 1_000,
      amountPaid: 1_000,
      taxAmount: 0,
      creditAmount: 0,
      currency: 'USD',
      periodStart: null,
      periodEnd: null,
    });

    expect(await invoiceStore.detachFrom(ALICE)).toBe(1);

    const after = await invoiceStore.findByStripeId('in_erase');
    expect(after).not.toBeNull();
    expect(after?.userId).toBeNull();
  });

  it('totals tax and credits over a window, from paid invoices only', async () => {
    for (const [id, status, tax] of [
      ['in_a', 'paid', 80],
      ['in_b', 'paid', 40],
      ['in_c', 'void', 999],
    ] as const) {
      await invoiceStore.upsert({
        userId: ALICE,
        stripeInvoiceId: id,
        number: null,
        status,
        amountDue: 1_000,
        amountPaid: 1_000,
        taxAmount: tax,
        creditAmount: 10,
        currency: 'USD',
        periodStart: null,
        periodEnd: null,
      });
    }

    const totals = await invoiceStore.totals(
      new Date(Date.now() - 60_000),
      new Date(Date.now() + 60_000),
    );
    expect(totals.tax).toBe(120);
    expect(totals.credit).toBe(20);
    expect(totals.count).toBe(2);
  });

  it('upserts a payout, because its three events arrive separately and out of order', async () => {
    const account = await connectStore.create({
      ownerType: 'business',
      ownerId: VENUE,
      stripeAccountId: 'acct_payouts',
      country: 'US',
      defaultCurrency: 'USD',
      status: 'enabled',
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
      currentlyDue: [],
    });

    await connectStore.upsertPayout({
      payoutAccountId: account.id,
      stripePayoutId: 'po_1',
      amount: 5_000,
      currency: 'USD',
      status: 'pending',
      arrivalDate: null,
      failureCode: null,
    });
    await connectStore.upsertPayout({
      payoutAccountId: account.id,
      stripePayoutId: 'po_1',
      amount: 5_000,
      currency: 'USD',
      status: 'paid',
      arrivalDate: new Date('2026-07-01T00:00:00.000Z'),
      failureCode: null,
    });

    const payouts = await connectStore.listPayouts(account.id);
    expect(payouts).toHaveLength(1);
    expect(payouts[0]?.status).toBe('paid');
    expect(payouts[0]?.arrivalDate).not.toBeNull();
  });

  it('refuses a second live payout account for one owner', async () => {
    await connectStore.create({
      ownerType: 'business',
      ownerId: VENUE,
      stripeAccountId: 'acct_one',
      country: 'US',
      defaultCurrency: 'USD',
      status: 'pending',
      chargesEnabled: false,
      payoutsEnabled: false,
      detailsSubmitted: false,
      currentlyDue: [],
    });

    await expect(
      connectStore.create({
        ownerType: 'business',
        ownerId: VENUE,
        stripeAccountId: 'acct_two',
        country: 'US',
        defaultCurrency: 'USD',
        status: 'pending',
        chargesEnabled: false,
        payoutsEnabled: false,
        detailsSubmitted: false,
        currentlyDue: [],
      }),
    ).rejects.toThrow(/payout_accounts_one_live/);
  });

  // TASK-193 (PRD §12 q1302): the masonry page's payable set, in one read.
  it('answers which of a page of businesses can be paid out, in one query', async () => {
    const unpaid = randomUUID();
    const unknown = randomUUID();
    const base = {
      ownerType: 'business' as const,
      country: 'US',
      defaultCurrency: 'USD' as const,
      chargesEnabled: true,
      detailsSubmitted: true,
      currentlyDue: [],
    };
    await connectStore.create({
      ...base,
      ownerId: VENUE,
      stripeAccountId: 'acct_payable',
      status: 'enabled',
      payoutsEnabled: true,
    });
    await connectStore.create({
      ...base,
      ownerId: unpaid,
      stripeAccountId: 'acct_unpaid',
      status: 'pending',
      payoutsEnabled: false,
    });

    const payable = await connectStore.payableOwnerIds('business', [VENUE, unpaid, unknown, VENUE]);

    expect(payable).toEqual([VENUE]);
    expect(await connectStore.payableOwnerIds('business', [])).toEqual([]);
    // A user's account with the same id is not a business's.
    expect(await connectStore.payableOwnerIds('user', [VENUE])).toEqual([]);
  });

  it('counts webhook attempts on the column rather than on a read-back value', async () => {
    const claim = await webhookLog.claim({
      provider: 'stripe',
      eventId: 'evt_attempts',
      type: 'invoice.paid',
      payload: { data: { object: {} } },
    });

    await webhookLog.settle(claim.id, 'failed', 'first');
    await webhookLog.settle(claim.id, 'processed');

    const row = await webhookLog.findById(claim.id);
    expect(row?.attempts).toBe(2);
    expect(row?.status).toBe('processed');
    expect(row?.error).toBeNull();
  });

  it('finds the Radar families the fraud-alert read model is built from', async () => {
    for (const [id, type] of [
      ['evt_r1', 'radar.early_fraud_warning.created'],
      ['evt_r2', 'review.opened'],
      ['evt_other', 'invoice.paid'],
    ] as const) {
      await webhookLog.claim({ provider: 'stripe', eventId: id, type, payload: {} });
    }

    const alerts = await webhookLog.fraudAlerts(['radar.', 'review.'], 50);
    expect(alerts.map((row) => row.type).toSorted()).toEqual([
      'radar.early_fraud_warning.created',
      'review.opened',
    ]);
  });
});

/* ========================================================================== */
/* P92a · revenue attribution — the plan in force, the billing country, the   */
/* partner, and the coverage the finance console reports                      */
/* ========================================================================== */

describe('revenue attribution (P92a)', () => {
  const consumable = {
    type: 'consumable',
    payerId: ALICE,
    amount: 10_000,
    taxAmount: 0,
    currency: 'USD',
    stream: 'consumables',
    surface: 'checkout',
    provider: 'stripe',
    status: 'succeeded',
  } as const;

  /** The consumer default `insertPlanDefaults` seeds active — every account holds it. */
  async function withDefaultPlan<T>(run: (defaultPlanId: string) => Promise<T>): Promise<T> {
    const [row] = (await dataSource.query(
      `SELECT id FROM plans WHERE audience = 'consumer' AND is_default AND status = 'active'`,
    )) as { id: string }[];
    expect(row).toBeDefined();
    return run(row?.id ?? '');
  }

  it('attributes a sale to the audience default plan when the payer subscribes to nothing', async () => {
    await withDefaultPlan(async (defaultPlanId) => {
      const recorded = await ledger.recordPriced({
        ...consumable,
        region: 'US',
        providerRef: `pi_${randomUUID()}`,
      } as never);
      expect(recorded.planId).toBe(defaultPlanId);
    });
  });

  it('attributes a sale to the plan the payer subscribes to, and prices it with that plan’s row', async () => {
    await withDefaultPlan(async () => {
      await dataSource.query(
        `INSERT INTO user_subscriptions (user_id, plan_id, status) VALUES ($1, $2, 'active')`,
        [ALICE, premiumPlanId],
      );
      await dataSource.query(
        `INSERT INTO fee_schedule (stream, plan_id, effective_date, fee_type, value, currency)
         VALUES ('consumables', $1, '2026-01-01', 'pct', 1000, 'USD')`,
        [premiumPlanId],
      );

      const recorded = await ledger.recordPriced({
        ...consumable,
        region: 'US',
        providerRef: `pi_${randomUUID()}`,
      } as never);

      expect(recorded.planId).toBe(premiumPlanId);
      // The plan-keyed row applied — before P92a no consumable carried a plan.
      expect(recorded.feeAmount).toBe(1_000);
    });
  });

  it('attributes a charge nobody could place to the payer’s billing country', async () => {
    await withDefaultPlan(async () => {
      await dataSource.query(
        `INSERT INTO billing_profiles (user_id, country, currency) VALUES ($1, 'CA', 'USD')`,
        [ALICE],
      );
      const recorded = await ledger.recordPriced({
        ...consumable,
        providerRef: `pi_${randomUUID()}`,
      } as never);
      expect(recorded.region).toBe('CA');
    });
  });

  it('carries the partner of the fee row a caller cites', async () => {
    const partnerId = randomUUID();
    const [row] = (await dataSource.query(
      `INSERT INTO fee_schedule (stream, partner_id, effective_date, fee_type, value, currency)
       VALUES ('commission_gift', $1, '2026-01-01', 'pct', 500, 'USD') RETURNING id`,
      [partnerId],
    )) as { id: string }[];

    const recorded = await ledger.record({
      type: 'payout',
      payeeId: VENUE,
      amount: 10_000,
      feeAmount: 500,
      taxAmount: 0,
      currency: 'USD',
      stream: 'commission_gift',
      surface: 'system',
      region: 'US',
      provider: 'stripe',
      status: 'pending',
      feeScheduleId: row?.id,
      metadata: {},
    } as never);

    expect(recorded.partnerId).toBe(partnerId);
    const [stored] = (await dataSource.query('SELECT partner_id FROM transactions WHERE id = $1', [
      recorded.id,
    ])) as { partner_id: string }[];
    expect(stored?.partner_id).toBe(partnerId);
  });

  it('reports coverage over the window from the rows themselves', async () => {
    const finance = new FinanceReadModelService(
      dataSource.getRepository(TransactionRow),
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const window = { from: new Date(Date.now() - 60_000), to: new Date(Date.now() + 60_000) };
    expect((await finance.attribution(window)).coverage).toBeNull();

    await withDefaultPlan(async () => {
      await ledger.recordPriced({
        ...consumable,
        region: 'US',
        providerRef: `pi_${randomUUID()}`,
      } as never);
    });
    const report = await finance.attribution(window);
    expect(report).toMatchObject({ rows: 1, attributed: 1, coverage: 1 });
    expect(report.byType).toEqual([
      {
        type: 'consumable',
        rows: 1,
        attributed: 1,
        gaps: { stream: 0, region: 0, plan: 0, surface: 0 },
      },
    ]);
  });
});
