/* oxlint-disable no-await-in-loop -- migrations run in order, and quotes are asked in sequence. */
/**
 * The dynamic pricing engine against PostgreSQL (TASK-092c · `MON-3`; feature
 * map §39 "Dynamic pricing engine"; ADR-123).
 *
 * TASK-092c's acceptance — **price-book resolution** — on the real tables:
 *
 * - a plan with no book rows prices as its own fields always did; a country
 *   row, a platform row and a scheduled row each take over exactly where and
 *   when they apply, and an ended one stops;
 * - a price once written is frozen by `plan_prices_frozen` (only its end moves,
 *   and only a future one may be withdrawn), and every write is audited;
 * - a price test assigns buyers by the flags' hash, the same buyer the same
 *   variant every time, a visitor control, one running test per plan;
 * - the checkout charges the book's **list** price with the intro offer as a
 *   repeating discount in months, and records the row and variant it sold on,
 *   which is what the test's results count;
 * - the parity report compares the book's web and store prices against the
 *   tolerance.
 *
 * The schema is built from **every** migration in `src/migrations` (P89's rule).
 */

import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { DataSource, type MigrationInterface } from 'typeorm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { BillingSubscriptionRow } from '../../src/modules/commerce/entities/billing.entity.js';
import { SubscriptionService } from '../../src/modules/commerce/subscriptions/subscription.service.js';
import { SubscriptionStore } from '../../src/modules/commerce/subscriptions/subscription.store.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { Plan } from '../../src/modules/entitlement/entities/plan.entity.js';
import {
  PlanPriceRow,
  PriceTestRow,
} from '../../src/modules/entitlement/entities/price-book.entity.js';
import {
  PriceBookRejectedError,
  PriceBookService,
} from '../../src/modules/entitlement/pricing/price-book.service.js';
import { PlanPricingService } from '../../src/modules/entitlement/subscriptions/plan-pricing.service.js';
import { SubscriptionWriterService } from '../../src/modules/entitlement/subscriptions/subscription-writer.service.js';
import { FakeConfigStore } from '../modules/business/support/fakes.js';
import {
  FakeStripeGateway,
  organizerSeatsOver,
} from '../modules/commerce/support/commerce-fakes.js';
import { expectEveryTransactionAttributed } from '../support/ledger-attribution.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 10,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const MIGRATIONS_DIR = join(import.meta.dirname, '../../src/migrations');
const ADMIN = '92c92c92-aaaa-4aaa-8aaa-92c92c92c900';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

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
let pricing: PlanPricingService;
let book: PriceBookService;
let subscriptions: SubscriptionService;
let rows: SubscriptionStore;
let planId: string;
let weeklyPlanId: string;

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

  const plans = dataSource.getRepository(Plan);
  planId = (
    await plans.save(
      plans.create({
        slug: 'premium_092c',
        audience: 'consumer',
        name: 'Premium',
        interval: 'quarterly',
        priceJson: { amount: 2_400, currency: 'GBP' },
        geoPricingJson: { PT: { amount: 2_700, currency: 'EUR' } },
        status: 'active',
      }),
    )
  ).id;
  weeklyPlanId = (
    await plans.save(
      plans.create({
        slug: 'weekly_092c',
        audience: 'consumer',
        name: 'Weekly',
        interval: 'weekly',
        priceJson: { amount: 300, currency: 'GBP' },
        status: 'active',
      }),
    )
  ).id;

  config = new FakeConfigStore();
  stripe = new FakeStripeGateway();
  pricing = new PlanPricingService(
    plans,
    dataSource.getRepository(PlanPriceRow),
    dataSource.getRepository(PriceTestRow),
  );
  book = new PriceBookService(
    plans,
    dataSource.getRepository(PlanPriceRow),
    dataSource.getRepository(PriceTestRow),
    dataSource,
    new AuditService(dataSource),
    pricing,
    config as never,
  );
  rows = new SubscriptionStore(dataSource.getRepository(BillingSubscriptionRow), dataSource);
  const events = { publish: vi.fn(async () => ({ envelope: {}, streamId: '1-0' })) };
  subscriptions = new SubscriptionService(
    rows,
    {
      assertNotFrozen: async () => undefined,
      assertConfigured: () => undefined,
      ensureCustomer: async (userId: string) =>
        stripe.ensureCustomer({ userId, existingCustomerId: null }),
      defaultMethodProviderId: async () => 'pm_default',
      providerIdFor: async () => 'pm_default',
    } as never,
    { validate: async () => ({ ok: false, reason: 'unknown' }) } as never,
    config as never,
    stripe,
    pricing,
    new SubscriptionWriterService(dataSource, events as never),
    organizerSeatsOver({ store: rows, config, stripe, pricing }),
  );
}, 300_000);

afterEach(async () => {
  await expectEveryTransactionAttributed(dataSource);
});

afterAll(async () => {
  if (dataSource.isInitialized) await dataSource.destroy();
});

beforeEach(async () => {
  await dataSource.query('DELETE FROM billing_subscriptions');
  await dataSource.query('DELETE FROM user_subscriptions');
  // The trigger refuses deleting a live price, which is the point of it; a test
  // reset is the one caller allowed round it.
  await dataSource.query('ALTER TABLE plan_prices DISABLE TRIGGER plan_prices_frozen');
  await dataSource.query('DELETE FROM plan_prices');
  await dataSource.query('ALTER TABLE plan_prices ENABLE TRIGGER plan_prices_frozen');
  await dataSource.query('DELETE FROM price_tests');
  config.set('billing.store_price_parity_tolerance_bps', 0);
});

/**
 * Quoted a few seconds ahead: a price scheduled "now" takes the database's
 * clock (the trigger's), and the container's clock drifts from Node's by
 * hundreds of milliseconds either way — see `PriceBookService`'s header.
 */
const quote = (over: Parameters<PlanPricingService['quote']>[1] = {}) =>
  pricing.quote(planId, { country: 'GB', at: new Date(Date.now() + 5_000), ...over });

describe('price-book resolution', () => {
  it('prices a plan with no book rows exactly as its own fields do', async () => {
    expect(await quote()).toMatchObject({ listAmount: 2_400, currency: 'GBP', priceRowId: null });
    expect(await quote({ country: 'PT' })).toMatchObject({ listAmount: 2_700, currency: 'EUR' });
  });

  it('lets a country row, a platform row and a scheduled row each take over where and when they apply', async () => {
    const now = Date.now();
    const gb = await book.schedule(planId, { currency: 'GBP', amount: 2_200 }, ADMIN);
    const apple = await book.schedule(
      planId,
      { country: 'GB', platform: 'apple', currency: 'GBP', amount: 2_900 },
      ADMIN,
    );
    const next = await book.schedule(
      planId,
      {
        country: 'GB',
        currency: 'GBP',
        amount: 2_600,
        effectiveFrom: new Date(now + 7 * DAY).toISOString(),
      },
      ADMIN,
    );

    // Anywhere, now: the new global row replaces the plan's own price.
    expect(await quote({ country: 'FR' })).toMatchObject({ listAmount: 2_200, priceRowId: gb.id });
    // GB web now: the global row (the GB row has not started).
    expect(await quote()).toMatchObject({ listAmount: 2_200, priceRowId: gb.id });
    // GB on the App Store: its own row.
    expect(await quote({ platform: 'apple' })).toMatchObject({
      listAmount: 2_900,
      platform: 'apple',
      priceRowId: apple.id,
    });
    // GB web next week: the scheduled change.
    expect(await quote({ at: new Date(now + 8 * DAY) })).toMatchObject({
      listAmount: 2_600,
      priceRowId: next.id,
    });
    // Portugal still has its own price (a country outranks anywhere).
    expect(await quote({ country: 'PT' })).toMatchObject({ listAmount: 2_700, currency: 'EUR' });

    // End the global row: the plan's own price is back.
    await book.end(planId, gb.id, new Date(now + HOUR), ADMIN);
    expect(await quote({ country: 'FR', at: new Date(now + 2 * HOUR) })).toMatchObject({
      listAmount: 2_400,
      priceRowId: null,
    });
  });

  it('freezes a price once written: only its end moves, and only a future one may be withdrawn', async () => {
    const live = await book.schedule(planId, { currency: 'GBP', amount: 2_200 }, ADMIN);
    const later = await book.schedule(
      planId,
      {
        currency: 'GBP',
        amount: 2_300,
        effectiveFrom: new Date(Date.now() + DAY).toISOString(),
      },
      ADMIN,
    );

    await expect(
      dataSource.query(`UPDATE plan_prices SET amount = 1 WHERE id = $1`, [live.id]),
    ).rejects.toThrow(/never edited/u);
    await expect(
      dataSource.query(`DELETE FROM plan_prices WHERE id = $1`, [live.id]),
    ).rejects.toThrow(/cannot be deleted/u);
    await expect(book.withdraw(planId, live.id, ADMIN)).rejects.toMatchObject({
      reason: 'conflict',
    });
    await book.withdraw(planId, later.id, ADMIN);
    expect((await book.list(planId)).map((entry) => entry.id)).toEqual([live.id]);

    const audit = await dataSource.query<{ action: string }[]>(
      `SELECT action FROM admin_audit
        WHERE entity_type = 'plan_price' AND entity_id = ANY($1) ORDER BY at`,
      [[live.id, later.id]],
    );
    expect(audit.map((entry) => entry.action)).toEqual([
      'plan_price.schedule',
      'plan_price.schedule',
      'plan_price.withdraw',
    ]);
  });

  it('refuses a price in the past, an end in the past, and an intro offer on a weekly plan', async () => {
    await expect(
      book.schedule(
        planId,
        { currency: 'GBP', amount: 2_200, effectiveFrom: new Date(Date.now() - DAY).toISOString() },
        ADMIN,
      ),
    ).rejects.toBeInstanceOf(PriceBookRejectedError);
    const live = await book.schedule(planId, { currency: 'GBP', amount: 2_200 }, ADMIN);
    await expect(
      book.end(planId, live.id, new Date(Date.now() - DAY), ADMIN),
    ).rejects.toMatchObject({ reason: 'invalid' });
    await expect(
      book.schedule(
        weeklyPlanId,
        { currency: 'GBP', amount: 300, intro: { amount: 100, periods: 2 } },
        ADMIN,
      ),
    ).rejects.toMatchObject({ reason: 'invalid' });
  });
});

describe('price tests', () => {
  async function runningTest(cheapShareBps = 5_000) {
    const test = await book.createTest(
      {
        key: `premium_${randomUUID().slice(0, 8)}`,
        planId,
        name: 'Premium price',
        variants: [
          { key: 'control', weightBps: 10_000 - cheapShareBps },
          { key: 'cheap', weightBps: cheapShareBps },
        ],
      },
      ADMIN,
    );
    const cheap = await book.schedule(
      planId,
      {
        currency: 'GBP',
        amount: 1_900,
        priceTestId: test.id,
        variant: 'cheap',
        // Inside the 60 s slack, so the API's clock sees it in force too.
        effectiveFrom: new Date(Date.now() - 30_000).toISOString(),
      },
      ADMIN,
    );
    await book.setTestStatus(test.id, 'running', ADMIN);
    return { test, cheap };
  }

  it('assigns buyers by the hash — stably, near their shares — and prices a visitor as control', async () => {
    const { test, cheap } = await runningTest();
    const buyers = Array.from({ length: 400 }, () => randomUUID());

    const first = await Promise.all(buyers.map((userId) => quote({ userId })));
    const again = await Promise.all(buyers.map((userId) => quote({ userId })));
    expect(again.map((entry) => entry?.listAmount)).toEqual(
      first.map((entry) => entry?.listAmount),
    );

    const inCheap = first.filter((entry) => entry?.priceTest?.variant === 'cheap');
    expect(inCheap.length).toBeGreaterThan(150);
    expect(inCheap.length).toBeLessThan(250);
    for (const entry of inCheap) {
      expect(entry).toMatchObject({
        listAmount: 1_900,
        priceRowId: cheap.id,
        priceTest: { testId: test.id },
      });
    }
    for (const entry of first.filter((candidate) => candidate?.priceTest?.variant === 'control')) {
      expect(entry?.listAmount).toBe(2_400);
    }
    expect(await quote()).toMatchObject({ listAmount: 2_400, priceTest: null });
  });

  it('runs one test per plan, and ending it returns everybody to the book', async () => {
    const { test } = await runningTest(10_000);
    const second = await book.createTest(
      {
        key: `other_${randomUUID().slice(0, 8)}`,
        planId,
        name: 'Another',
        variants: [
          { key: 'control', weightBps: 5_000 },
          { key: 'b', weightBps: 5_000 },
        ],
      },
      ADMIN,
    );
    await expect(book.setTestStatus(second.id, 'running', ADMIN)).rejects.toMatchObject({
      reason: 'conflict',
    });

    const buyer = randomUUID();
    expect((await quote({ userId: buyer }))?.listAmount).toBe(1_900);
    await book.setTestStatus(test.id, 'ended', ADMIN);
    expect(await quote({ userId: buyer })).toMatchObject({ listAmount: 2_400, priceTest: null });
    await expect(book.setTestStatus(test.id, 'running', ADMIN)).rejects.toMatchObject({
      reason: 'conflict',
    });
  });

  it('sells at the list price with the intro as a repeating discount, and records what it sold on', async () => {
    const { test } = await runningTest(10_000);
    const intro = await book.schedule(
      planId,
      {
        currency: 'GBP',
        amount: 1_900,
        intro: { amount: 900, periods: 2 },
        priceTestId: test.id,
        variant: 'cheap',
        effectiveFrom: new Date(Date.now() - 20_000).toISOString(),
      },
      ADMIN,
    );
    const buyer = randomUUID();

    const created = await subscriptions.subscribe({
      userId: buyer,
      input: { planId, surface: 'checkout' },
      region: 'GB',
    });

    const price = stripe.calls.findLast((call) => call.method === 'ensurePrice')?.args;
    expect(price).toMatchObject({ amount: 1_900, interval: 'quarterly' });
    const coupon = stripe.calls.findLast((call) => call.method === 'ensureCoupon')?.args;
    // £10 off for two quarters: six months.
    expect(coupon).toMatchObject({
      kind: 'fixed',
      value: 1_000,
      currency: 'GBP',
      duration: 'repeating',
      durationInMonths: 6,
    });
    const sub = stripe.calls.findLast((call) => call.method === 'createSubscription')?.args as {
      couponIds: string[];
      metadata: Record<string, string>;
    };
    expect(sub.couponIds).toEqual([(coupon as { id: string }).id]);
    expect(sub.metadata).toMatchObject({
      jeiger_price_test: test.id,
      jeiger_price_variant: 'cheap',
    });

    expect(await rows.findById(created.id)).toMatchObject({
      priceRowId: intro.id,
      priceTestId: test.id,
      priceVariant: 'cheap',
    });
    expect(await rows.priceTestResults(test.id)).toEqual([
      { variant: 'cheap', subscriptions: 1, active: 1 },
    ]);
  });
});

describe('store-price parity of the book', () => {
  it('reports each country’s web and store prices against the tolerance', async () => {
    await book.schedule(planId, { platform: 'apple', currency: 'GBP', amount: 2_499 }, ADMIN);
    await book.schedule(
      planId,
      { country: 'PT', platform: 'google', currency: 'EUR', amount: 2_700 },
      ADMIN,
    );

    const exact = await book.parity(planId);
    expect(exact.toleranceBps).toBe(0);
    expect(exact.rows.find((entry) => entry.country === null)).toMatchObject({
      web: { amount: 2_400, currency: 'GBP' },
      apple: { amount: 2_499, currency: 'GBP' },
      google: { amount: 2_400, currency: 'GBP' },
      appleWithinTolerance: false,
      googleWithinTolerance: true,
    });
    expect(exact.rows.find((entry) => entry.country === 'PT')).toMatchObject({
      web: { amount: 2_700, currency: 'EUR' },
      googleWithinTolerance: true,
    });

    config.set('billing.store_price_parity_tolerance_bps', 500);
    const tolerant = await book.parity(planId);
    expect(tolerant.rows.find((entry) => entry.country === null)?.appleWithinTolerance).toBe(true);
  });
});
