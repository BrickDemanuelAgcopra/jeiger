/* oxlint-disable no-await-in-loop -- migrations run in order. */
/**
 * Per-group Pro pricing and free Starter against PostgreSQL (TASK-092f ·
 * `MON-2`; feature map §39 "Organizer & Pro subscriptions incl. per-group Pro
 * charges"; ADR-125).
 *
 * TASK-092f's acceptance — **per-group price follows the group count** — with
 * the real `groups` table counted by the group module's own `GroupStore`
 * (`ORGANIZER_GROUPS`), the real `billing_subscriptions` and plans, and a fake
 * Stripe that holds each subscription's quantity:
 *
 * - a Pro subscription is sold at the organizer's **approved** groups (pending
 *   and closed ones do not count);
 * - approving a group, closing one and creating one straight to approved each
 *   move Stripe's quantity and the row through the `group.updated` listener;
 * - a transfer moves the new organizer at once and the old one at the sweep;
 * - a first-time organizer gets Starter free, once, with no provider behind
 *   the row, and the database refuses the shapes the rules forbid.
 *
 * The schema is built from **every** migration in `src/migrations` (P89's rule).
 */

import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { DomainEventEnvelope, GroupStatus } from '@jeiger/contracts';
import { DataSource, type MigrationInterface } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { BillingSubscriptionRow } from '../../src/modules/commerce/entities/billing.entity.js';
import { OrganizerSeatsListener } from '../../src/modules/commerce/subscriptions/organizer-seats.listener.js';
import type { OrganizerSeatsService } from '../../src/modules/commerce/subscriptions/organizer-seats.service.js';
import { SubscriptionService } from '../../src/modules/commerce/subscriptions/subscription.service.js';
import { SubscriptionStore } from '../../src/modules/commerce/subscriptions/subscription.store.js';
import { Plan } from '../../src/modules/entitlement/entities/plan.entity.js';
import {
  PlanPriceRow,
  PriceTestRow,
} from '../../src/modules/entitlement/entities/price-book.entity.js';
import { PlanPricingService } from '../../src/modules/entitlement/subscriptions/plan-pricing.service.js';
import { SubscriptionWriterService } from '../../src/modules/entitlement/subscriptions/subscription-writer.service.js';
import { GroupStore } from '../../src/modules/group/group.store.js';
import { OrganizerGroupsProvider } from '../../src/modules/group/organizer-groups.provider.js';
import { FakeConfigStore } from '../modules/business/support/fakes.js';
import {
  FakeStripeGateway,
  organizerSeatsOver,
} from '../modules/commerce/support/commerce-fakes.js';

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

let dataSource: DataSource;
let stripe: FakeStripeGateway;
let seats: OrganizerSeatsService;
let subscriptions: SubscriptionService;
let listener: OrganizerSeatsListener;
let rows: SubscriptionStore;
let proId: string;
let starterId: string;

async function group(organizer: string, status: GroupStatus): Promise<string> {
  const id = randomUUID();
  await dataSource.query(
    `INSERT INTO groups (id, slug, name, currency, status, primary_organizer_id)
     VALUES ($1, $2, $3, 'USD', $4, $5)`,
    [id, `g-${id.slice(0, 8)}`, `Group ${id.slice(0, 8)}`, status, organizer],
  );
  return id;
}

/** What `GroupEvents.updated` puts on the bus: the group and the part that moved. */
async function announce(groupId: string, change: string): Promise<void> {
  await listener.onGroupUpdated({
    id: randomUUID(),
    name: 'group.updated',
    subject: { type: 'group', id: groupId },
    payload: { groupId, change },
  } as unknown as DomainEventEnvelope);
}

async function setStatus(groupId: string, status: GroupStatus): Promise<void> {
  await dataSource.query(`UPDATE groups SET status = $2 WHERE id = $1`, [groupId, status]);
  await announce(groupId, 'status');
}

async function quantityOf(subscriptionId: string): Promise<{ row: number; stripe: number }> {
  const row = await rows.findById(subscriptionId);
  return {
    row: row?.quantity ?? -1,
    stripe: stripe.quantities.get(row?.stripeSubscriptionId ?? '') ?? -1,
  };
}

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
  proId = (
    await plans.save(
      plans.create({
        slug: 'organizer_pro_092f',
        audience: 'organizer',
        name: 'Pro',
        interval: 'monthly',
        priceJson: { amount: 1_500, currency: 'USD' },
        quantityRuleJson: { model: 'per_group', minimumQuantity: 1 },
        status: 'active',
      }),
    )
  ).id;
  starterId = (
    await plans.save(
      plans.create({
        slug: 'organizer_starter_092f',
        audience: 'organizer',
        name: 'Starter',
        interval: 'monthly',
        priceJson: { amount: 900, currency: 'USD' },
        firstTimeFree: true,
        status: 'active',
      }),
    )
  ).id;

  const config = new FakeConfigStore();
  stripe = new FakeStripeGateway();
  const pricing = new PlanPricingService(
    plans,
    dataSource.getRepository(PlanPriceRow),
    dataSource.getRepository(PriceTestRow),
  );
  rows = new SubscriptionStore(dataSource.getRepository(BillingSubscriptionRow), dataSource);
  const groups = new OrganizerGroupsProvider(new GroupStore(dataSource));
  seats = organizerSeatsOver({
    store: rows,
    config,
    stripe,
    pricing,
    groups,
    audienceOf: async (planId) => (await plans.findOneBy({ id: planId }))?.audience ?? null,
  });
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
    seats,
  );
  listener = new OrganizerSeatsListener(seats, groups);
}, 300_000);

afterAll(async () => {
  await dataSource?.destroy();
});

describe('per-group price follows the group count (TASK-092f)', () => {
  const organizer = randomUUID();
  const successor = randomUUID();
  let subscriptionId: string;
  let pending: string;
  let live: string;

  it('sells Pro at the approved groups only — pending and closed ones are not charged', async () => {
    live = await group(organizer, 'approved');
    await group(organizer, 'approved');
    pending = await group(organizer, 'pending');
    await group(organizer, 'closed');

    const sold = await subscriptions.subscribe({
      userId: organizer,
      input: { planId: proId, surface: 'checkout' },
    });
    subscriptionId = sold.id;

    expect(sold.quantity).toBe(2);
    expect(await quantityOf(subscriptionId)).toEqual({ row: 2, stripe: 2 });
  });

  it('charges for a group from the moment a reviewer approves it', async () => {
    await setStatus(pending, 'approved');
    expect(await quantityOf(subscriptionId)).toEqual({ row: 3, stripe: 3 });
  });

  it('stops charging for a group its organizer closes, and resumes on restore', async () => {
    await setStatus(live, 'closed');
    expect(await quantityOf(subscriptionId)).toEqual({ row: 2, stripe: 2 });
    await setStatus(live, 'approved');
    expect(await quantityOf(subscriptionId)).toEqual({ row: 3, stripe: 3 });
  });

  it('charges for a group created straight to approved', async () => {
    const created = await group(organizer, 'approved');
    await announce(created, 'group');
    expect(await quantityOf(subscriptionId)).toEqual({ row: 4, stripe: 4 });
  });

  it('prorates each move by billing.proration_behavior', () => {
    const moves = stripe.calls.filter((call) => call.method === 'setSubscriptionQuantity');
    expect(moves.map((call) => (call.args as { quantity: number }).quantity)).toEqual([3, 2, 3, 4]);
    expect(
      moves.every(
        (call) =>
          (call.args as { prorationBehavior: string }).prorationBehavior === 'create_prorations',
      ),
    ).toBe(true);
  });

  it('moves a transferred group off the old organizer at the sweep (q810)', async () => {
    // The event names the group; its organizer *now* is the successor, who
    // holds no per-group plan — so nothing moves until the sweep.
    await dataSource.query(`UPDATE groups SET primary_organizer_id = $2 WHERE id = $1`, [
      live,
      successor,
    ]);
    await announce(live, 'organizers');
    expect(await quantityOf(subscriptionId)).toEqual({ row: 4, stripe: 4 });

    const swept = await seats.sweep();
    expect(swept.failed).toBe(0);
    expect(await quantityOf(subscriptionId)).toEqual({ row: 3, stripe: 3 });
  });

  it('never bills below the minimum when the last group closes', async () => {
    const ids = (await dataSource.query(
      `SELECT id FROM groups WHERE primary_organizer_id = $1 AND status = 'approved'`,
      [organizer],
    )) as { id: string }[];
    for (const { id } of ids) await setStatus(id, 'closed');
    expect(await quantityOf(subscriptionId)).toEqual({ row: 1, stripe: 1 });
  });
});

describe('free Starter for a first-time organizer (TASK-092f)', () => {
  const newcomer = randomUUID();

  it('grants Starter free, with nothing behind the row that could bill it', async () => {
    const granted = await subscriptions.subscribe({
      userId: newcomer,
      input: { planId: starterId, surface: 'checkout' },
    });
    expect(granted).toMatchObject({
      status: 'active',
      freeGrant: 'first_time_organizer',
      stripeSubscriptionId: null,
      currentPeriodEnd: null,
    });
    const [entitled] = (await dataSource.query(
      `SELECT status, renews_at FROM user_subscriptions WHERE user_id = $1 AND plan_id = $2`,
      [newcomer, starterId],
    )) as { status: string; renews_at: Date | null }[];
    expect(entitled).toEqual({ status: 'active', renews_at: null });
  });

  it('takes the grant once: the database refuses a second free row for the account', async () => {
    // Cancelled through the service, so the entitlement row ends too.
    const [free] = (await dataSource.query(
      `SELECT id FROM billing_subscriptions WHERE user_id = $1`,
      [newcomer],
    )) as { id: string }[];
    const ended = await subscriptions.cancel({
      userId: newcomer,
      subscriptionId: free?.id ?? '',
      input: { reason: 'too_expensive', immediate: false },
    });
    expect(ended.status).toBe('cancelled');
    await expect(
      dataSource.query(
        `INSERT INTO billing_subscriptions (user_id, plan_id, status, currency, store, free_grant)
         VALUES ($1, $2, 'active', 'USD', 'web', 'first_time_organizer')`,
        [newcomer, starterId],
      ),
    ).rejects.toMatchObject({
      driverError: { constraint: 'billing_subscriptions_free_grant_once' },
    });

    // Through the service, having organized before, Starter is paid.
    const again = await subscriptions.subscribe({
      userId: newcomer,
      input: { planId: starterId, surface: 'checkout' },
    });
    expect(again.freeGrant).toBeNull();
    expect(again.stripeSubscriptionId).not.toBeNull();
  });

  it('refuses a free row with a payment provider behind it', async () => {
    await expect(
      dataSource.query(
        `INSERT INTO billing_subscriptions
           (user_id, plan_id, status, currency, store, free_grant, stripe_subscription_id)
         VALUES ($1, $2, 'active', 'USD', 'web', 'first_time_organizer', 'sub_free')`,
        [randomUUID(), starterId],
      ),
    ).rejects.toMatchObject({
      driverError: { constraint: 'billing_subscriptions_free_grant_check' },
    });
  });

  it('refuses a per-group or first-time-free lifetime plan', async () => {
    for (const [column, value, constraint] of [
      [
        'quantity_rule_json',
        `'{"model":"per_group","minimumQuantity":1}'::jsonb`,
        'plans_quantity_rule_check',
      ],
      ['first_time_free', 'true', 'plans_first_time_free_check'],
    ] as const) {
      await expect(
        dataSource.query(
          `INSERT INTO plans (slug, audience, name, interval, status, ${column})
           VALUES ($1, 'organizer', 'Lifetime', 'lifetime', 'draft', ${value})`,
          [`lifetime_${column}`],
        ),
      ).rejects.toMatchObject({ driverError: { constraint } });
    }
  });
});
