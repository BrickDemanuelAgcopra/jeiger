/* oxlint-disable no-await-in-loop -- migrations run in order; the queue is filled in an order the assertions read. */
/**
 * TASK-092g · `MON-2`, `PLAN-2` — feature map §39's value drivers against a
 * real PostgreSQL. The two acceptance criteria:
 *
 * - **an ad-free upgrade is attributed to the ad serve that prompted it** — a
 *   prompt minted for a serve, carried into `POST /me/subscriptions`, recorded
 *   beside the subscription and written onto the first charge's ledger row by
 *   the invoice webhook; the report divides it by the placement's impressions.
 *   A prompt copied into somebody else's checkout, or carried to a plan that
 *   still shows advertising, attributes nothing; a renewal carries nothing.
 * - **a priority-tier request is routed ahead** — filed later, answered first.
 *
 * The schema is built from **every** migration in `src/migrations` (P89's rule).
 */

import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  AD_CTA_KEYS,
  AD_OBJECTIVES,
  AdFreeConversionReportSchema,
  AdminSupportQueueSchema,
} from '@jeiger/contracts';
import { DataSource, type MigrationInterface } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { DataRightsRegistry } from '../../src/infra/data-rights/data-rights.registry.js';
import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { AdCountersService } from '../../src/modules/ads/serving/ad-counters.service.js';
import { AdUpgradePromptService } from '../../src/modules/ads/serving/upgrade-prompts.service.js';
import { BillingStore } from '../../src/modules/commerce/billing/billing.store.js';
import {
  BillingProfileRow,
  BillingSubscriptionRow,
  PaymentMethodRow,
} from '../../src/modules/commerce/entities/billing.entity.js';
import { InvoiceRow } from '../../src/modules/commerce/entities/commerce-ops.entity.js';
import { TransactionRow } from '../../src/modules/commerce/entities/transaction.entity.js';
import { InvoiceStore } from '../../src/modules/commerce/invoices/invoice.store.js';
import { LedgerStore } from '../../src/modules/commerce/ledger/ledger.store.js';
import { SubscriptionAttributionService } from '../../src/modules/commerce/subscriptions/subscription-attribution.service.js';
import { SubscriptionService } from '../../src/modules/commerce/subscriptions/subscription.service.js';
import { SubscriptionStore } from '../../src/modules/commerce/subscriptions/subscription.store.js';
import { InvoiceWebhookHandler } from '../../src/modules/commerce/webhooks/handlers/invoice.handler.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { PlanEntitlementRow } from '../../src/modules/entitlement/entities/plan-entitlement.entity.js';
import { Plan } from '../../src/modules/entitlement/entities/plan.entity.js';
import {
  PlanPriceRow,
  PriceTestRow,
} from '../../src/modules/entitlement/entities/price-book.entity.js';
import { UserSubscriptionRow } from '../../src/modules/entitlement/entities/user-subscription.entity.js';
import { EntitlementMatrixService } from '../../src/modules/entitlement/matrix/entitlement-matrix.service.js';
import { PlanInForceService } from '../../src/modules/entitlement/subscriptions/plan-in-force.service.js';
import { PlanPricingService } from '../../src/modules/entitlement/subscriptions/plan-pricing.service.js';
import { SubscriptionWriterService } from '../../src/modules/entitlement/subscriptions/subscription-writer.service.js';
import { FeeResolverService } from '../../src/modules/monetization/fees/fee-resolver.service.js';
import { FeeScheduleRowEntity } from '../../src/modules/monetization/entities/fee-schedule.entity.js';
import { FeeStore } from '../../src/modules/monetization/fees/fee.store.js';
import { SupportRequestService } from '../../src/modules/trust/support/support-requests.service.js';
import {
  FakeAdsRedis,
  FakeFlags,
  fakeConfig as adsConfig,
} from '../modules/ads/support/ads-fakes.js';
import { FakeConfigStore } from '../modules/business/support/fakes.js';
import {
  FakeQueue,
  FakeStripeGateway,
  organizerSeatsOver,
  stripeEvent,
} from '../modules/commerce/support/commerce-fakes.js';
import { attributedLedger } from '../support/ledger-attribution.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 10,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const MIGRATIONS_DIR = join(import.meta.dirname, '../../src/migrations');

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

const NOW = new Date('2026-09-26T10:00:00.000Z');

let dataSource: DataSource;
let stripe: FakeStripeGateway;
let prompts: AdUpgradePromptService;
let subscriptions: SubscriptionService;
let invoicesHandler: InvoiceWebhookHandler;
let checkouts: SubscriptionAttributionService;
let adFreeId: string;
let showsAdsId: string;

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
  const plan = async (slug: string, amount: number) =>
    (
      await plans.save(
        plans.create({
          slug,
          audience: 'consumer',
          name: slug,
          interval: 'monthly',
          priceJson: { amount, currency: 'USD' },
          status: 'active',
        }),
      )
    ).id;
  adFreeId = await plan('premium_092g', 1_000);
  showsAdsId = await plan('plus_092g', 500);
  await dataSource.query(
    `INSERT INTO entitlements (plan_id, feature_key, value_json) VALUES ($1, 'ads.free', 'true')`,
    [adFreeId],
  );

  // The ads half: the real prompt service over an in-memory Redis, the flag on.
  prompts = new AdUpgradePromptService(
    new AdCountersService(new FakeAdsRedis()),
    new FakeFlags() as never,
    adsConfig() as never,
    dataSource,
  );

  const config = new FakeConfigStore();
  const matrix = new EntitlementMatrixService(
    plans,
    dataSource.getRepository(PlanEntitlementRow),
    dataSource.getRepository(UserSubscriptionRow),
    { mget: async () => [null], set: async () => 'OK', del: async () => 0 } as never,
    config as never,
  );
  const planInForce = new PlanInForceService(dataSource, matrix);
  checkouts = new SubscriptionAttributionService(dataSource, planInForce, prompts);

  stripe = new FakeStripeGateway();
  const pricing = new PlanPricingService(
    plans,
    dataSource.getRepository(PlanPriceRow),
    dataSource.getRepository(PriceTestRow),
  );
  const rows = new SubscriptionStore(dataSource.getRepository(BillingSubscriptionRow), dataSource);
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
    checkouts,
  );

  const ledgerStore = new LedgerStore(dataSource.getRepository(TransactionRow), dataSource);
  const fees = new FeeResolverService(
    new FeeStore(dataSource.getRepository(FeeScheduleRowEntity)),
    config as never,
  );
  const billing = new BillingStore(
    dataSource.getRepository(BillingProfileRow),
    dataSource.getRepository(PaymentMethodRow),
    dataSource,
  );
  invoicesHandler = new InvoiceWebhookHandler(
    new InvoiceStore(dataSource.getRepository(InvoiceRow), dataSource),
    rows,
    subscriptions,
    { onPaymentSucceeded: async () => undefined, onPaymentFailed: async () => undefined } as never,
    attributedLedger(dataSource, ledgerStore, fees),
    new FakeQueue() as never,
    planInForce,
    billing,
    checkouts,
  );
}, 300_000);

afterAll(async () => {
  await dataSource?.destroy();
});

/** Stripe's first (`subscription_create`) or a later (`subscription_cycle`) invoice for a subscription. */
async function pay(
  stripeSubscriptionId: string,
  reason: 'subscription_create' | 'subscription_cycle',
  amount: number,
): Promise<void> {
  const id = `in_${randomUUID().slice(0, 8)}`;
  await invoicesHandler.handle(
    'invoice.paid',
    stripeEvent('invoice.paid', {
      id,
      status: 'paid',
      amount_due: amount,
      amount_paid: amount,
      currency: 'usd',
      payment_intent: `pi_${id}`,
      billing_reason: reason,
      parent: { subscription_details: { subscription: stripeSubscriptionId } },
    }),
  );
}

async function ledgerRowsOf(userId: string) {
  return dataSource.query<{ surface: string; metadata: Record<string, string>; amount: string }[]>(
    `SELECT surface, metadata, amount::text FROM transactions WHERE payer_id = $1 ORDER BY created_at`,
    [userId],
  );
}

describe('an ad-free upgrade is attributed to the ad serve that prompted it', () => {
  const alice = randomUUID();
  const bob = randomUUID();
  const carol = randomUUID();
  let promptId: string;

  it('credits the serve on the first charge — surface and prompt — and a renewal with neither', async () => {
    const prompt = await prompts.mint({
      userId: alice,
      flags: {},
      placement: 'home_masonry',
      unitsServed: 2,
      now: NOW,
    });
    promptId = prompt!.promptId;

    const sold = await subscriptions.subscribe({
      userId: alice,
      input: { planId: adFreeId, surface: 'home_masonry', adPromptId: promptId },
    });
    const stripeId = (
      await dataSource.query<{ stripe_subscription_id: string }[]>(
        `SELECT stripe_subscription_id FROM billing_subscriptions WHERE id = $1`,
        [sold.id],
      )
    )[0]!.stripe_subscription_id;

    expect(
      await dataSource.query(
        `SELECT surface, ad_prompt_id, ad_placement FROM subscription_attributions WHERE subscription_id = $1`,
        [sold.id],
      ),
    ).toEqual([{ surface: 'home_masonry', ad_prompt_id: promptId, ad_placement: 'home_masonry' }]);

    await pay(stripeId, 'subscription_create', 1_000);
    await pay(stripeId, 'subscription_cycle', 1_000);

    const rows = await ledgerRowsOf(alice);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      surface: 'home_masonry',
      metadata: expect.objectContaining({ ad_prompt_id: promptId, ad_placement: 'home_masonry' }),
    });
    expect(rows[1]?.surface).toBe('system');
    expect(rows[1]?.metadata).not.toHaveProperty('ad_prompt_id');
  });

  it('attributes nothing to a prompt copied into somebody else’s checkout', async () => {
    const sold = await subscriptions.subscribe({
      userId: bob,
      input: { planId: adFreeId, surface: 'checkout', adPromptId: promptId },
    });
    expect(
      await dataSource.query(
        `SELECT surface, ad_prompt_id FROM subscription_attributions WHERE subscription_id = $1`,
        [sold.id],
      ),
    ).toEqual([{ surface: 'checkout', ad_prompt_id: null }]);
  });

  it('attributes nothing to an upgrade to a plan that still shows advertising', async () => {
    const prompt = await prompts.mint({
      userId: carol,
      flags: {},
      placement: 'search',
      unitsServed: 1,
      now: NOW,
    });
    const sold = await subscriptions.subscribe({
      userId: carol,
      input: { planId: showsAdsId, surface: 'search', adPromptId: prompt!.promptId },
    });
    expect(
      await dataSource.query(
        `SELECT ad_prompt_id FROM subscription_attributions WHERE subscription_id = $1`,
        [sold.id],
      ),
    ).toEqual([{ ad_prompt_id: null }]);
  });

  it('the database refuses a half-recorded prompt and a placement nobody catalogued', async () => {
    const sold = await subscriptions.subscribe({
      userId: randomUUID(),
      input: { planId: showsAdsId, surface: 'checkout' },
    });
    await dataSource.query(`DELETE FROM subscription_attributions WHERE subscription_id = $1`, [
      sold.id,
    ]);
    await expect(
      dataSource.query(
        `INSERT INTO subscription_attributions (subscription_id, surface, ad_prompt_id) VALUES ($1, 'checkout', 'x')`,
        [sold.id],
      ),
    ).rejects.toThrow(/subscription_attributions_prompt_check/u);
    await expect(
      dataSource.query(
        `INSERT INTO subscription_attributions (subscription_id, surface, ad_prompt_id, ad_placement, ad_served_at)
         VALUES ($1, 'checkout', 'x', 'billboard', now())`,
        [sold.id],
      ),
    ).rejects.toThrow(/subscription_attributions_ad_placement_check/u);
  });

  it('reports the upgrade over the placement’s impressions', async () => {
    const campaign = randomUUID();
    await dataSource.query(
      `INSERT INTO ad_campaigns (id, business_id, kind, status, name, objective, subject_type, subject_id,
         placements, targeting, bid_model, bid_minor, daily_budget_minor, currency, timezone, headline, cta)
       VALUES ($1, $2, 'auction', 'active', 'p92g', $3, 'product', $4, '{home_masonry}', '{}',
         'cpc', 10, 100, 'USD', 'UTC', 'An ad', $5)`,
      [campaign, randomUUID(), AD_OBJECTIVES[0], randomUUID(), AD_CTA_KEYS[0]],
    );
    await dataSource.query(
      `INSERT INTO ad_daily_stats (campaign_id, day, placement, impressions) VALUES
         ($1, (now() AT TIME ZONE 'UTC')::date, 'home_masonry', 200),
         ($1, (now() AT TIME ZONE 'UTC')::date, 'search', 50)`,
      [campaign],
    );

    const today = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00.000Z');
    const report = AdFreeConversionReportSchema.parse(
      await checkouts.conversions({
        from: today,
        to: new Date(today.getTime() + 86_400_000),
      }),
    );
    const masonry = report.placements.find((row) => row.placement === 'home_masonry');
    expect(masonry).toEqual({
      placement: 'home_masonry',
      impressions: 200,
      conversions: 1,
      rate: 0.005,
      revenue: [{ currency: 'USD', amount: 1_000 }],
    });
    // Served, never converted: a measured zero, not a blank.
    expect(report.placements.find((row) => row.placement === 'search')).toMatchObject({
      impressions: 50,
      conversions: 0,
      rate: 0,
    });
    expect(report.totals).toEqual({ impressions: 250, conversions: 1, rate: 1 / 250 });
  });
});

describe('a priority-tier request is routed ahead', () => {
  const standard = randomUUID();
  const priority = randomUUID();
  const agent = randomUUID();
  let service: SupportRequestService;
  let registry: DataRightsRegistry;
  const flags = new FakeFlags();

  beforeAll(() => {
    registry = new DataRightsRegistry();
    service = new SupportRequestService(
      dataSource,
      flags as never,
      {
        can: async (context: { userId?: string }) => ({
          allowed: context.userId === priority,
        }),
      } as never,
      new FakeConfigStore({
        'support.response_sla_hours': { priority: 4, standard: 48 },
      }) as never,
      new AuditService(dataSource),
      registry,
    );
    service.onModuleInit();
  });

  it('answers the priority request first although it was filed later', async () => {
    const early = await service.file({
      userId: standard,
      input: { subject: 'Billing question', body: 'Why was I charged twice this month?' },
      entitlement: { userId: standard },
      flags: {},
      now: new Date('2026-09-26T08:00:00.000Z'),
    });
    const late = await service.file({
      userId: priority,
      input: { subject: 'Cannot log in', body: 'My passkey stopped working this morning.' },
      entitlement: { userId: priority },
      flags: {},
      now: new Date('2026-09-26T09:00:00.000Z'),
    });

    expect(early).toMatchObject({ tier: 'standard', dueAt: '2026-09-28T08:00:00.000Z' });
    expect(late).toMatchObject({ tier: 'priority', dueAt: '2026-09-26T13:00:00.000Z' });

    const queue = AdminSupportQueueSchema.parse(
      await service.queue({ now: new Date('2026-09-26T14:00:00.000Z') }),
    );
    expect(queue.items.map((item) => item.id)).toEqual([late.id, early.id]);
    // Past its four hours at 14:00; the standard one has two days.
    expect(queue.items.map((item) => item.overdue)).toEqual([true, false]);
  });

  it('keeps the tier it was filed in, and moves only along the transitions, audited', async () => {
    const [front] = (await service.queue({})).items;
    const taken = await service.move({
      id: front!.id,
      status: 'in_progress',
      note: 'On it',
      actorId: agent,
    });
    expect(taken.status).toBe('in_progress');
    const closed = await service.move({
      id: front!.id,
      status: 'closed',
      note: null,
      actorId: agent,
    });
    expect(closed.closedAt).not.toBeNull();
    await expect(
      service.move({ id: front!.id, status: 'open', note: null, actorId: agent }),
    ).rejects.toMatchObject({ reason: 'transition' });

    const audits = await dataSource.query<{ action: string }[]>(
      `SELECT action FROM admin_audit WHERE entity_type = 'support_request' AND entity_id = $1`,
      [front!.id],
    );
    expect(audits.map((row) => row.action)).toEqual([
      'support_request.status',
      'support_request.status',
    ]);
    // A closed request leaves the queue.
    expect((await service.queue({})).items.map((item) => item.id)).not.toContain(front!.id);
  });

  it('holds at most the configured number of open requests per account', async () => {
    const busy = randomUUID();
    const file = async () =>
      service.file({
        userId: busy,
        input: { subject: 'Another one', body: 'Something else is broken as well.' },
        entitlement: { userId: busy },
        flags: {},
      });
    for (let index = 0; index < 5; index += 1) await file();
    await expect(file()).rejects.toMatchObject({ reason: 'too_many_open' });
  });

  it('refuses a new request with the flag off, and erases an account’s requests', async () => {
    flags.off.add('support_requests');
    await expect(
      service.file({
        userId: standard,
        input: { subject: 'Hello there', body: 'Is anybody reading these?' },
        entitlement: { userId: standard },
        flags: {},
      }),
    ).rejects.toMatchObject({ reason: 'flag' });
    flags.off.delete('support_requests');

    const results = await registry.eraseAll(standard);
    expect(results.find((result) => result.name === 'support_requests')).toMatchObject({
      ok: true,
      removed: { support_requests: 1 },
    });
    expect(await service.listFor(standard)).toEqual([]);
  });

  it('the database refuses a tier or status nobody catalogued', async () => {
    await expect(
      dataSource.query(
        `INSERT INTO support_requests (user_id, subject, body, tier) VALUES ($1, 'Hello', 'Hello there you', 'vip')`,
        [randomUUID()],
      ),
    ).rejects.toThrow(/support_requests_tier_check/u);
  });
});

describe('boost SKUs', () => {
  it('stores a Spotlight pack’s terms, refuses them on another kind, and never lets them change', async () => {
    const [spot] = await dataSource.query<{ id: string }[]>(
      `INSERT INTO consumable_skus (code, kind, quantity, boost_json)
       VALUES ('spot-3h-092g', 'spotlight', 1, '{"minutes":180,"multiplier":1.5}') RETURNING id`,
    );
    await expect(
      dataSource.query(
        `INSERT INTO consumable_skus (code, kind, quantity, boost_json)
         VALUES ('swipe-092g', 'superswipe', 1, '{"minutes":60,"multiplier":2}')`,
      ),
    ).rejects.toThrow(/consumable_skus_boost_check/u);
    await expect(
      dataSource.query(
        `INSERT INTO consumable_skus (code, kind, quantity, boost_json)
         VALUES ('spot-flat-092g', 'spotlight', 1, '{"minutes":60,"multiplier":1}')`,
      ),
    ).rejects.toThrow(/consumable_skus_boost_check/u);
    await expect(
      dataSource.query(
        `UPDATE consumable_skus SET boost_json = '{"minutes":60,"multiplier":3}' WHERE id = $1`,
        [spot!.id],
      ),
    ).rejects.toThrow(/part of what was sold/u);
    // Other columns still move — putting a pack on sale is the next decision.
    await dataSource.query(`UPDATE consumable_skus SET active = true WHERE id = $1`, [spot!.id]);
  });

  it('a Spotlight window records the multiplier it was bought at', async () => {
    await expect(
      dataSource.query(
        `INSERT INTO dating_spotlights (user_id, starts_at, ends_at, created_at, multiplier)
         VALUES ($1, now(), now() + interval '1 hour', now(), 1)`,
        [randomUUID()],
      ),
    ).rejects.toThrow(/dating_spotlights_multiplier_check/u);
  });
});
