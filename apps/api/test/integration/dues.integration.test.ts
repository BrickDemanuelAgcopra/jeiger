/* oxlint-disable no-await-in-loop -- migrations run one at a time on purpose:
   each depends on the tables the one before it created. */
/**
 * Membership dues against PostgreSQL — P103a (`RSVP-5`; ADR-150).
 *
 * The unit suite drives whole cycles over an in-memory store; this one proves
 * what only the database can:
 *
 * - **renewal and retry through the real ledger**: a period charged off-session
 *   on the saved card, a decline recorded `failed` and retried on the schedule,
 *   each attempt its own `transactions` row on `dues_fee` with the organizer as
 *   payee and the resolved fee as JEIGER's;
 * - **the first payment's webhook path end to end**: `payment_intent.succeeded`
 *   → `DuesPaymentAnnouncer` → `dues.payment.updated` → `DuesPaymentListener`;
 * - **one charge per period** when two renewals race (`UNIQUE (dues_id,
 *   period_start)` and the row lock);
 * - the CHECKs and the append-only transition log;
 * - a refund Stripe-first, the payout as a Connect transfer of the dues alone,
 *   and erasure detaching rather than deleting.
 *
 * Every migration is applied (the P57/P86c lesson), and Stripe is
 * `FakeStripeGateway` (no test key in this repo, q476).
 */

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { DataSource, QueryFailedError, type MigrationInterface } from 'typeorm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { configKey, duesPeriodEnd, type DomainEventEnvelope } from '@jeiger/contracts';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { DuesBillingService } from '../../src/modules/commerce/dues/dues-billing.service.js';
import { DuesPaymentAnnouncer } from '../../src/modules/commerce/dues/dues-payment.announcer.js';
import { TransactionRow } from '../../src/modules/commerce/entities/transaction.entity.js';
import type { LedgerService } from '../../src/modules/commerce/ledger/ledger.service.js';
import { LedgerStore } from '../../src/modules/commerce/ledger/ledger.store.js';
import { RefundService } from '../../src/modules/commerce/refunds/refund.service.js';
import { PaymentIntentWebhookHandler } from '../../src/modules/commerce/webhooks/handlers/payment-intent.handler.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { FeeScheduleRowEntity } from '../../src/modules/monetization/entities/fee-schedule.entity.js';
import { FeeResolverService } from '../../src/modules/monetization/fees/fee-resolver.service.js';
import { FeeStore } from '../../src/modules/monetization/fees/fee.store.js';
import { DuesCycleService } from '../../src/modules/rsvp/dues/dues-cycle.service.js';
import { DuesDataRightsContributor } from '../../src/modules/rsvp/dues/dues-data-rights.contributor.js';
import { DuesPaymentListener } from '../../src/modules/rsvp/dues/dues-listeners.js';
import { DuesMemberService } from '../../src/modules/rsvp/dues/dues-member.service.js';
import { DuesOrganizerService } from '../../src/modules/rsvp/dues/dues-organizer.service.js';
import { DuesPayoutService } from '../../src/modules/rsvp/dues/dues-payout.service.js';
import { DuesStore } from '../../src/modules/rsvp/dues/dues.store.js';
import type { RsvpActor } from '../../src/modules/rsvp/rsvp.types.js';
import { FakeStripeGateway } from '../modules/commerce/support/commerce-fakes.js';
import {
  attributedLedger,
  expectEveryTransactionAttributed,
} from '../support/ledger-attribution.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 20,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const MIGRATIONS_DIR = join(import.meta.dirname, '../../src/migrations');
const GROUP = '103a103a-0000-4000-8000-0000000000a1';
const ORGANIZER = '103a103a-0000-4000-8000-0000000000b1';
const MEMBER = '103a103a-0000-4000-8000-0000000000c1';
const T0 = new Date('2031-03-10T12:00:00.000Z');
const HOUR = 3_600_000;
const plus = (at: Date, ms: number): Date => new Date(at.getTime() + ms);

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

/** `ConfigStore` over the catalogued defaults. */
const config = {
  get: async (key: string): Promise<unknown> => {
    const definition = configKey(key);
    if (definition === undefined || !('default' in definition)) {
      throw new Error(`no row for ${key}`);
    }
    return definition.default;
  },
};

async function sqlState(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
    return '';
  } catch (error) {
    if (error instanceof QueryFailedError) {
      return (error.driverError as { code?: string }).code ?? '';
    }
    throw error;
  }
}

const actor = (userId: string): RsvpActor => ({
  userId,
  entitlement: { country: 'CA' } as never,
  flags: { country: 'CA' } as never,
});

let dataSource: DataSource;
let stripe: FakeStripeGateway;
let ledger: LedgerService;
let store: DuesStore;
let cycle: DuesCycleService;
let members: DuesMemberService;
let organizers: DuesOrganizerService;
let payouts: DuesPayoutService;
let intents: PaymentIntentWebhookHandler;
let rights: { erase: (userId: string) => Promise<unknown> };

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
}, 300_000);

afterEach(async () => {
  await expectEveryTransactionAttributed(dataSource);
});

afterAll(async () => {
  if (dataSource.isInitialized) await dataSource.destroy();
});

beforeEach(async () => {
  await dataSource.query('ALTER TABLE member_dues_transitions DISABLE TRIGGER USER');
  await dataSource.query('TRUNCATE member_dues_transitions');
  await dataSource.query('ALTER TABLE member_dues_transitions ENABLE TRIGGER USER');
  await dataSource.query('DELETE FROM member_dues_charges');
  await dataSource.query('DELETE FROM member_dues');
  await dataSource.query('DELETE FROM group_dues_plans');
  await dataSource.query('DELETE FROM transactions WHERE parent_transaction_id IS NOT NULL');
  await dataSource.query('DELETE FROM transactions');
  await dataSource.query('DELETE FROM fee_schedule');
  // MON-2's "dues fees": 4% of the dues, in Canadian dollars.
  await dataSource.query(
    `INSERT INTO fee_schedule (stream, region, effective_date, fee_type, value, currency)
     VALUES ('dues_fee', NULL, '2026-01-01', 'pct', 400, 'CAD')`,
  );

  stripe = new FakeStripeGateway();
  const ledgerStore = new LedgerStore(dataSource.getRepository(TransactionRow), dataSource);
  const fees = new FeeResolverService(
    new FeeStore(dataSource.getRepository(FeeScheduleRowEntity)),
    config as never,
  );
  ledger = attributedLedger(dataSource, ledgerStore, fees);
  const audit = new AuditService(dataSource);
  const refunds = new RefundService(ledger, ledgerStore, config as never, audit, stripe);
  const billingProfiles = {
    assertNotFrozen: async () => undefined,
    ensureCustomer: async (userId: string) =>
      stripe.ensureCustomer({ userId, existingCustomerId: null }),
    defaultMethodProviderId: async () => 'pm_saved',
    providerIdFor: async () => 'pm_saved',
  };
  const billing = new DuesBillingService(billingProfiles as never, ledger, refunds, stripe);

  store = new DuesStore(dataSource);
  const timers = {
    scheduleRenewal: vi.fn(async () => true),
    scheduleRetry: vi.fn(async () => true),
    scheduleReminder: vi.fn(async () => true),
    scheduleSettle: vi.fn(async () => true),
    schedulePayout: vi.fn(async () => true),
  };
  const notifier = new Proxy({}, { get: () => async () => undefined });
  const organizerPort = { primaryOrganizerOf: async () => ORGANIZER };
  const payoutAccounts = {
    payableAccount: async (_type: string, ownerId: string) => ({
      ownerType: 'user',
      ownerId,
      stripeAccountId: 'acct_organizer',
      country: 'CA',
      defaultCurrency: 'cad',
    }),
  };
  const groups = {
    contextFor: async () => ({
      status: 'approved',
      visibility: 'public',
      name: 'Hikers',
      slug: 'hikers',
    }),
    isActiveMember: async () => true,
    activeMemberIds: async () => [MEMBER],
  };
  payouts = new DuesPayoutService(
    store,
    payoutAccounts as never,
    ledger,
    stripe,
    notifier as never,
  );
  cycle = new DuesCycleService(
    store,
    timers as never,
    notifier as never,
    payouts,
    billing,
    ledger,
    fees,
    organizerPort as never,
    config as never,
  );
  members = new DuesMemberService(
    store,
    cycle,
    billing,
    groups as never,
    organizerPort as never,
    payoutAccounts as never,
    { isRestricted: async () => false } as never,
    { isOn: async () => true } as never,
    { can: async () => ({ allowed: false }) } as never,
  );
  organizers = new DuesOrganizerService(
    store,
    cycle,
    timers as never,
    notifier as never,
    billing,
    groups as never,
    organizerPort as never,
    payoutAccounts as never,
    { displayNamesOf: async () => new Map() } as never,
    config as never,
    audit,
  );

  // The bus, delivered in-process: the announcer publishes, the listener hears.
  const listener = new DuesPaymentListener(store, cycle);
  const bus = {
    publish: async (event: Omit<DomainEventEnvelope, 'id' | 'occurredAt'>) =>
      listener.onPayment({ id: 'evt', occurredAt: new Date().toISOString(), ...event } as never),
  };
  const quiet = { announce: async () => undefined };
  intents = new PaymentIntentWebhookHandler(
    ledger,
    { fulfil: async () => false } as never,
    {} as never,
    {} as never,
    quiet as never,
    quiet as never,
    quiet as never,
    { fulfil: async () => null, isLifetimeSale: async () => false } as never,
    { fulfil: async () => false } as never,
    new DuesPaymentAnnouncer(bus as never),
    // P103b: the donation announcer, which ignores every row that is not a donation.
    { announce: async () => undefined } as never,
    // P106b: the partner statement announcer, which ignores every row that is not a statement.
    { announce: async () => undefined } as never,
    { announce: async () => undefined } as never,
    { announce: async () => undefined } as never,
    { announce: async () => undefined } as never,
  );
  const registry = {
    register: (entry: { erase: (userId: string) => Promise<unknown> }) => (rights = entry),
  };
  new DuesDataRightsContributor(registry as never, store, cycle).onModuleInit();

  await organizers.putPlan(actor(ORGANIZER), GROUP, {
    amountMinor: 1_000,
    currency: 'CAD',
    interval: 'month',
    trialDays: 0,
  });
});

/** Subscribe the member at T0 and settle the first payment through the webhook. */
async function subscribed(): Promise<string> {
  const result = await members.subscribe(actor(MEMBER), GROUP, T0);
  // FakeStripeGateway leaves an on-session card `processing`: Stripe decides,
  // and the webhook is how the platform hears it.
  expect(result.dues.status).toBe('pending');
  const [row] = await dataSource.query<{ provider_ref: string }[]>(
    `SELECT provider_ref FROM transactions WHERE type = 'dues'`,
  );
  await intents.handle('payment_intent.succeeded', {
    data: { object: { id: row?.provider_ref, metadata: {} } },
  });
  const dues = await store.findDues(result.dues.id);
  expect(dues?.status).toBe('active');
  return result.dues.id;
}

async function duesRows(): Promise<
  { status: string; amount: string; fee_amount: string; payee_id: string | null; stream: string }[]
> {
  return dataSource.query(
    `SELECT status, amount::text, fee_amount::text, payee_id, stream
       FROM transactions WHERE type = 'dues' ORDER BY created_at, id`,
  );
}

describe('the cycle, against the real ledger', () => {
  it('settles the first payment through payment_intent.succeeded → dues.payment.updated', async () => {
    await subscribed();
    expect(await duesRows()).toEqual([
      {
        status: 'succeeded',
        amount: '1040',
        fee_amount: '40',
        payee_id: ORGANIZER,
        stream: 'dues_fee',
      },
    ]);
  });

  it('renews off-session, declines, and recovers on the retry schedule — one row per attempt', async () => {
    const duesId = await subscribed();
    const due = duesPeriodEnd(T0, 'month', 10);

    stripe.declineNextWith('card_declined');
    await cycle.sweep(due, 50);
    let dues = await store.findDues(duesId);
    let open = await store.openChargeFor(duesId);
    expect(dues?.status).toBe('past_due');
    expect(open?.nextRetryAt).toEqual(plus(due, 24 * HOUR));

    // Before the retry instant the sweep charges nothing.
    await cycle.sweep(plus(due, 23 * HOUR), 50);
    expect((await duesRows()).map((row) => row.status)).toEqual(['succeeded', 'failed']);

    await cycle.sweep(plus(due, 24 * HOUR), 50);
    dues = await store.findDues(duesId);
    open = await store.openChargeFor(duesId);
    expect(open).toBeNull();
    expect(dues?.status).toBe('active');
    expect(dues?.currentPeriodStart).toEqual(due);
    expect(await duesRows()).toEqual([
      expect.objectContaining({ status: 'succeeded' }),
      {
        status: 'failed',
        amount: '1040',
        fee_amount: '40',
        payee_id: ORGANIZER,
        stream: 'dues_fee',
      },
      {
        status: 'succeeded',
        amount: '1040',
        fee_amount: '40',
        payee_id: ORGANIZER,
        stream: 'dues_fee',
      },
    ]);
    const created = stripe.calls.filter((call) => call.method === 'createPaymentIntent');
    expect(created.map((call) => (call.args as { idempotencyKey: string }).idempotencyKey)).toEqual(
      [expect.stringMatching(/:1$/u), expect.stringMatching(/:1$/u), expect.stringMatching(/:2$/u)],
    );
    const log = await dataSource.query<{ to_status: string }[]>(
      `SELECT to_status FROM member_dues_transitions
        WHERE dues_id = $1 AND subject = 'dues' ORDER BY at, id`,
      [duesId],
    );
    expect(log.map((row) => row.to_status)).toEqual(['active', 'past_due', 'active']);
  });

  it('lapses when every retry is declined, and leaves the period unpaid', async () => {
    const duesId = await subscribed();
    const due = duesPeriodEnd(T0, 'month', 10);
    for (const offset of [0, 24, 72, 168]) {
      stripe.declineNextWith('card_declined');
      await cycle.sweep(plus(due, offset * HOUR), 50);
    }
    expect((await store.findDues(duesId))?.status).toBe('lapsed');
    const [charge] = await dataSource.query<{ status: string; attempts: number }[]>(
      `SELECT status, attempts FROM member_dues_charges WHERE dues_id = $1 AND period_start = $2`,
      [duesId, due],
    );
    expect(charge).toEqual({ status: 'open', attempts: 4 });
    const summary = await organizers.summary(GROUP);
    expect(summary.unpaidMinor).toBe(1_040);
    expect(summary.collectedMinor).toBe(1_000);
    expect(summary.feeMinor).toBe(40);
  });

  it('charges one period once when two renewals race', async () => {
    const duesId = await subscribed();
    const due = duesPeriodEnd(T0, 'month', 10);
    const results = await Promise.all([cycle.renew(duesId, due), cycle.renew(duesId, due)]);
    expect(results.toSorted()).toEqual([false, true]);
    const [count] = await dataSource.query<{ n: string }[]>(
      `SELECT count(*)::text AS n FROM member_dues_charges WHERE dues_id = $1`,
      [duesId],
    );
    expect(count?.n).toBe('2');
    expect((await duesRows()).filter((row) => row.status === 'succeeded')).toHaveLength(2);
  });

  it('refunds Stripe-first before the payout, then pays out the dues alone', async () => {
    const duesId = await subscribed();
    const [first] = await store.chargesForGroup(GROUP, 10);
    await organizers.refund(actor(ORGANIZER), GROUP, first?.id ?? '', 'Duplicate');

    expect(stripe.calls.filter((call) => call.method === 'refund')).toHaveLength(1);
    const [refund] = await dataSource.query<{ amount: string }[]>(
      `SELECT amount::text FROM transactions WHERE type = 'refund'`,
    );
    expect(refund?.amount).toBe('1040');

    // The renewal is paid, and once its delay has passed it is paid out; the
    // refunded period never is.
    const due = duesPeriodEnd(T0, 'month', 10);
    await cycle.sweep(due, 50);
    await cycle.sweep(plus(due, 73 * HOUR), 50);
    const transfers = stripe.calls.filter((call) => call.method === 'createTransfer');
    expect(transfers.map((call) => (call.args as { amount: number }).amount)).toEqual([1_000]);
    const [payout] = await dataSource.query<{ amount: string; payee_id: string; status: string }[]>(
      `SELECT amount::text, payee_id, status FROM transactions WHERE type = 'payout'`,
    );
    expect(payout).toEqual({ amount: '1000', payee_id: ORGANIZER, status: 'succeeded' });
    expect((await store.findDues(duesId))?.status).toBe('active');

    // Paid out: no longer the platform's to refund.
    const paidOut = (await store.chargesForGroup(GROUP, 10)).find(
      (charge) => charge.payoutStatus === 'paid',
    );
    await expect(
      organizers.refund(actor(ORGANIZER), GROUP, paidOut?.id ?? '', 'Late'),
    ).rejects.toMatchObject({ reason: 'dues_charge_not_refundable' });
  });

  it('detaches an erased member from the money rows and ends their cycle', async () => {
    const duesId = await subscribed();
    await rights.erase(MEMBER);
    const [row] = await dataSource.query<{ user_id: string | null; status: string }[]>(
      `SELECT user_id, status FROM member_dues WHERE id = $1`,
      [duesId],
    );
    expect(row).toEqual({ user_id: null, status: 'cancelled' });
    const [charge] = await dataSource.query<{ payer_user_id: string | null }[]>(
      `SELECT payer_user_id FROM member_dues_charges WHERE dues_id = $1`,
      [duesId],
    );
    expect(charge?.payer_user_id).toBeNull();
  });
});

describe('what the database holds', () => {
  it('refuses a total that is not dues plus fee, and a paid period with no payment', async () => {
    const duesId = await subscribed();
    const insert = (columns: string, values: string) =>
      dataSource.query(
        `INSERT INTO member_dues_charges (dues_id, group_id, period_start, period_end, currency,
           amount_minor, fee_minor, total_minor${columns})
         VALUES ($1, $2, '2040-01-01', '2040-02-01', 'CAD', 1000, 40, ${values})`,
        [duesId, GROUP],
      );
    expect(await sqlState(() => insert('', '1000'))).toBe('23514');
    expect(await sqlState(() => insert(', status', `1040, 'paid'`))).toBe('23514');
    expect(await sqlState(() => insert(', status', `1040, 'nonsense'`))).toBe('23514');
  });

  it('refuses a second charge for one period', async () => {
    const duesId = await subscribed();
    expect(
      await sqlState(() =>
        dataSource.query(
          `INSERT INTO member_dues_charges (dues_id, group_id, period_start, period_end, currency,
             amount_minor, fee_minor, total_minor)
           VALUES ($1, $2, $3, '2040-02-01', 'CAD', 1000, 40, 1040)`,
          [duesId, GROUP, T0],
        ),
      ),
    ).toBe('23505');
  });

  it('refuses a running cycle with no period', async () => {
    expect(
      await sqlState(() =>
        dataSource.query(
          `INSERT INTO member_dues (group_id, user_id, status, currency, interval, anchor_day)
           VALUES ($1, gen_random_uuid(), 'active', 'CAD', 'month', 10)`,
          [GROUP],
        ),
      ),
    ).toBe('23514');
  });

  it('keeps the transition log append-only, except for detaching an actor', async () => {
    const duesId = await subscribed();
    expect(
      await sqlState(() =>
        dataSource.query(
          `UPDATE member_dues_transitions SET reason = 'edited' WHERE dues_id = $1`,
          [duesId],
        ),
      ),
    ).toBe('0A000');
    expect(
      await sqlState(() =>
        dataSource.query(`DELETE FROM member_dues_transitions WHERE dues_id = $1`, [duesId]),
      ),
    ).toBe('0A000');
    expect(
      await sqlState(() =>
        dataSource.query(`UPDATE member_dues_transitions SET actor_id = NULL WHERE dues_id = $1`, [
          duesId,
        ]),
      ),
    ).toBe('');
  });
});
