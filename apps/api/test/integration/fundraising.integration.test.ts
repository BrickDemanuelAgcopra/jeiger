/* oxlint-disable no-await-in-loop -- migrations run one at a time on purpose
   (each depends on the tables the one before it created), and the property
   runs write their rows in order. */
/**
 * Fundraising against PostgreSQL — P103b (`RSVP-5`; ADR-151). TASK-103b's
 * acceptance is **the totals test**, and this is its database half:
 *
 * - **`totalsFor` is `fundraisingTotals`**: random campaigns of donations in
 *   every status, erased donors, refunds, chargebacks and pledges are written
 *   to the real tables, and the SQL's answer must equal the contracts
 *   function's over the same rows read back — so the totals bar, the
 *   organizer's page and the payout can never disagree about what was raised;
 * - **the webhook path end to end, redelivered**: `payment_intent.succeeded` →
 *   `DonationPaymentAnnouncer` → `donation.payment.updated` →
 *   `DonationPaymentListener`, delivered three times, counts the gift once;
 * - a kept pledge, a refund Stripe-first through the real ledger, the payout
 *   as a Connect transfer of the gifts alone, and erasure detaching;
 * - the CHECKs, the UNIQUEs and the append-only log.
 *
 * Every migration is applied (the P57/P86c lesson), and Stripe is
 * `FakeStripeGateway` (no test key in this repo, q476).
 */

import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import * as fc from 'fast-check';
import { DataSource, QueryFailedError, type MigrationInterface } from 'typeorm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  configKey,
  DONATION_STATUSES,
  fundraisingTotals,
  PLEDGE_STATUSES,
  type DomainEventEnvelope,
  type DonationStatus,
  type PledgeStatus,
} from '@jeiger/contracts';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { DonationBillingService } from '../../src/modules/commerce/donations/donation-billing.service.js';
import { DonationPaymentAnnouncer } from '../../src/modules/commerce/donations/donation-payment.announcer.js';
import { TransactionRow } from '../../src/modules/commerce/entities/transaction.entity.js';
import type { LedgerService } from '../../src/modules/commerce/ledger/ledger.service.js';
import { LedgerStore } from '../../src/modules/commerce/ledger/ledger.store.js';
import { RefundService } from '../../src/modules/commerce/refunds/refund.service.js';
import { PaymentIntentWebhookHandler } from '../../src/modules/commerce/webhooks/handlers/payment-intent.handler.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { FeeScheduleRowEntity } from '../../src/modules/monetization/entities/fee-schedule.entity.js';
import { FeeResolverService } from '../../src/modules/monetization/fees/fee-resolver.service.js';
import { FeeStore } from '../../src/modules/monetization/fees/fee.store.js';
import { DonationSettlementService } from '../../src/modules/rsvp/fundraising/donation-settlement.service.js';
import { FundraisingCampaignService } from '../../src/modules/rsvp/fundraising/fundraising-campaign.service.js';
import { FundraisingDataRightsContributor } from '../../src/modules/rsvp/fundraising/fundraising-data-rights.contributor.js';
import { FundraisingDonorService } from '../../src/modules/rsvp/fundraising/fundraising-donor.service.js';
import { DonationPaymentListener } from '../../src/modules/rsvp/fundraising/fundraising-listeners.js';
import { FundraisingPayoutService } from '../../src/modules/rsvp/fundraising/fundraising-payout.service.js';
import { FundraisingStore } from '../../src/modules/rsvp/fundraising/fundraising.store.js';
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
const EVENT = '103b103b-0000-4000-8000-0000000000e1';
const ORGANIZER = '103b103b-0000-4000-8000-0000000000b1';
const DONOR = '103b103b-0000-4000-8000-0000000000c1';
const DONOR_TWO = '103b103b-0000-4000-8000-0000000000c2';
const DONORS = [DONOR, DONOR_TWO, '103b103b-0000-4000-8000-0000000000c3', null] as const;
const T0 = new Date('2031-05-01T12:00:00.000Z');
const DEADLINE = new Date('2031-06-01T12:00:00.000Z');
const HOUR = 3_600_000;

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

const facts = {
  eventId: EVENT,
  type: 'fundraising',
  status: 'published',
  groupId: null,
  organizerUserId: ORGANIZER,
  title: 'River clean-up',
  startsAt: DEADLINE,
  durationMin: 120,
  timezone: 'UTC',
  cancelReason: null,
  isPaid: false,
  currency: 'CAD',
};

let dataSource: DataSource;
let stripe: FakeStripeGateway;
let ledger: LedgerService;
let store: FundraisingStore;
let settlement: DonationSettlementService;
let campaigns: FundraisingCampaignService;
let donors: FundraisingDonorService;
let payouts: FundraisingPayoutService;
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

async function reset(): Promise<void> {
  await dataSource.query('ALTER TABLE event_fundraising_transitions DISABLE TRIGGER USER');
  await dataSource.query('TRUNCATE event_fundraising_transitions');
  await dataSource.query('ALTER TABLE event_fundraising_transitions ENABLE TRIGGER USER');
  // Pledges first: a kept pledge cites its donation, and a donation's pledge
  // link is `ON DELETE SET NULL`.
  await dataSource.query('DELETE FROM event_pledges');
  await dataSource.query('DELETE FROM event_donations');
  await dataSource.query('DELETE FROM event_fundraising_campaigns');
  await dataSource.query('DELETE FROM transactions WHERE parent_transaction_id IS NOT NULL');
  await dataSource.query('DELETE FROM transactions');
}

beforeEach(async () => {
  await reset();
  await dataSource.query('DELETE FROM fee_schedule');
  // A donor-side fee of 5% in Canadian dollars (q1035: no MON line names one).
  await dataSource.query(
    `INSERT INTO fee_schedule (stream, region, effective_date, fee_type, value, currency)
     VALUES ('donation_fee', NULL, '2026-01-01', 'pct', 500, 'CAD')`,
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
  const billing = new DonationBillingService(billingProfiles as never, ledger, refunds, stripe);

  store = new FundraisingStore(dataSource);
  const timers = {
    scheduleClose: vi.fn(async () => true),
    scheduleSettle: vi.fn(async () => true),
    schedulePayout: vi.fn(async () => true),
  };
  const notifier = new Proxy({}, { get: () => async () => undefined });
  const events = {
    factsFor: async () => facts,
    visibleTo: async () => facts,
    roleOf: async (userId: string) => (userId === ORGANIZER ? 'editor' : 'none'),
  };
  const payoutAccounts = {
    payableAccount: async (_type: string, ownerId: string) => ({
      ownerType: 'user',
      ownerId,
      stripeAccountId: 'acct_organizer',
      country: 'CA',
      defaultCurrency: 'cad',
    }),
  };
  const names = { displayNamesOf: async () => new Map([[DONOR, 'Donor One']]) };

  settlement = new DonationSettlementService(
    store,
    notifier as never,
    billing,
    ledger,
    config as never,
  );
  payouts = new FundraisingPayoutService(
    store,
    events as never,
    payoutAccounts as never,
    ledger,
    stripe,
    notifier as never,
  );
  campaigns = new FundraisingCampaignService(
    store,
    settlement,
    payouts,
    timers as never,
    notifier as never,
    events as never,
    names as never,
    config as never,
    audit,
  );
  donors = new FundraisingDonorService(
    store,
    settlement,
    timers as never,
    billing,
    events as never,
    payoutAccounts as never,
    { isRestricted: async () => false } as never,
    fees,
    names as never,
    { isOn: async () => true } as never,
    { can: async () => ({ allowed: false }) } as never,
    config as never,
  );

  // The bus, delivered in-process: the announcer publishes, the listener hears.
  const listener = new DonationPaymentListener(store, settlement);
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
    quiet as never,
    new DonationPaymentAnnouncer(bus as never),
    // P106b: the partner statement announcer, which ignores every row that is not a statement.
    { announce: async () => undefined } as never,
    { announce: async () => undefined } as never,
    { announce: async () => undefined } as never,
    { announce: async () => undefined } as never,
  );
  const registry = {
    register: (entry: { erase: (userId: string) => Promise<unknown> }) => (rights = entry),
  };
  new FundraisingDataRightsContributor(registry as never, store).onModuleInit();
});

async function startCampaign(goalMinor = 10_000): Promise<string> {
  await campaigns.put(
    actor(ORGANIZER),
    EVENT,
    { goalMinor, currency: 'CAD', deadline: DEADLINE.toISOString() },
    T0,
  );
  const row = await store.findCampaignByEvent(EVENT);
  if (row === null) throw new Error('no campaign');
  return row.id;
}

/** Donate through the service and settle it through the real webhook, `times` times. */
async function giveThroughWebhook(
  donor: string,
  amountMinor: number,
  extra: { anonymous?: boolean; pledgeId?: string } = {},
  times = 1,
): Promise<string> {
  const result = await donors.donate(
    actor(donor),
    EVENT,
    {
      amountMinor,
      anonymous: extra.anonymous ?? false,
      ...(extra.pledgeId === undefined ? {} : { pledgeId: extra.pledgeId }),
    },
    T0,
  );
  // FakeStripeGateway leaves an on-session card `processing`: the webhook decides.
  expect(result.donation.status).toBe('pending');
  const [row] = await dataSource.query<{ provider_ref: string }[]>(
    `SELECT provider_ref FROM transactions WHERE id = $1`,
    [result.transactionId],
  );
  for (let i = 0; i < times; i += 1) {
    await intents.handle('payment_intent.succeeded', {
      data: { object: { id: row?.provider_ref, metadata: {} } },
    });
  }
  return result.donation.id;
}

/* ---------------------------------------------------------------------------
 * The totals test
 * ------------------------------------------------------------------------- */

interface GeneratedDonation {
  readonly status: DonationStatus;
  readonly amountMinor: number;
  readonly feeMinor: number;
  readonly donor: (typeof DONORS)[number];
  readonly anonymous: boolean;
}

interface GeneratedPledge {
  readonly status: Exclude<PledgeStatus, 'fulfilled'>;
  readonly amountMinor: number;
}

/** A donation in a status that cites a payment needs a real ledger row behind it. */
const CITES_PAYMENT: ReadonlySet<DonationStatus> = new Set([
  'paid',
  'refunded',
  'disputed',
  'charged_back',
]);

async function writeCampaign(
  goalMinor: number,
  donations: readonly GeneratedDonation[],
  pledges: readonly GeneratedPledge[],
): Promise<string> {
  const [campaign] = await dataSource.query<{ id: string }[]>(
    `INSERT INTO event_fundraising_campaigns (event_id, goal_minor, currency, deadline)
     VALUES ($1, $2, 'CAD', $3) RETURNING id`,
    [randomUUID(), goalMinor, DEADLINE],
  );
  const campaignId = campaign?.id ?? '';
  for (const donation of donations) {
    const total = donation.amountMinor + donation.feeMinor;
    let transactionId: string | null = null;
    if (CITES_PAYMENT.has(donation.status)) {
      const payer = donation.donor ?? randomUUID();
      const row = await ledger.record({
        type: 'donation',
        payerId: payer,
        payeeId: ORGANIZER,
        amount: total,
        feeAmount: donation.feeMinor,
        taxAmount: 0,
        currency: 'CAD',
        stream: 'donation_fee',
        surface: 'checkout',
        region: 'CA',
        provider: 'stripe',
        status: 'succeeded',
        metadata: {},
      });
      transactionId = row.id;
    }
    await dataSource.query(
      `INSERT INTO event_donations
         (campaign_id, event_id, donor_user_id, payee_user_id, status, anonymous, currency,
          region, amount_minor, fee_minor, total_minor, transaction_id, refunded_minor, paid_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'CAD', 'CA', $7, $8, $9, $10, $11, $12)`,
      [
        campaignId,
        EVENT,
        donation.donor,
        ORGANIZER,
        donation.status,
        donation.anonymous,
        donation.amountMinor,
        donation.feeMinor,
        total,
        transactionId,
        donation.status === 'refunded' ? total : 0,
        transactionId === null ? null : T0,
      ],
    );
  }
  for (const [index, pledge] of pledges.entries()) {
    await dataSource.query(
      `INSERT INTO event_pledges (campaign_id, event_id, pledger_user_id, status, currency, amount_minor)
       VALUES ($1, $2, $3, $4, 'CAD', $5)`,
      // One open pledge per person: every generated pledge has its own pledger.
      [
        campaignId,
        EVENT,
        `103b103b-0000-4000-8000-${String(index).padStart(12, '0')}`,
        pledge.status,
        pledge.amountMinor,
      ],
    );
  }
  return campaignId;
}

/** The contracts function over exactly the rows the database now holds. */
async function expectedTotals(campaignId: string, goalMinor: number) {
  const donations = await dataSource.query<
    {
      id: string;
      status: DonationStatus;
      amount_minor: string;
      fee_minor: string;
      refunded_minor: string;
      donor_user_id: string | null;
    }[]
  >(
    `SELECT id, status, amount_minor, fee_minor, refunded_minor, donor_user_id
       FROM event_donations WHERE campaign_id = $1`,
    [campaignId],
  );
  const pledges = await dataSource.query<{ status: PledgeStatus; amount_minor: string }[]>(
    `SELECT status, amount_minor FROM event_pledges WHERE campaign_id = $1`,
    [campaignId],
  );
  return fundraisingTotals(
    goalMinor,
    donations.map((row) => ({
      id: row.id,
      status: row.status,
      amountMinor: Number(row.amount_minor),
      feeMinor: Number(row.fee_minor),
      refundedMinor: Number(row.refunded_minor),
      donorUserId: row.donor_user_id,
    })),
    pledges.map((row) => ({ status: row.status, amountMinor: Number(row.amount_minor) })),
  );
}

describe('the totals test: totalsFor is fundraisingTotals', () => {
  it('agrees with the contracts function on random campaigns', async () => {
    const donationArb = fc.record({
      status: fc.constantFrom(...DONATION_STATUSES),
      amountMinor: fc.integer({ min: 1, max: 500_000 }),
      feeMinor: fc.integer({ min: 0, max: 25_000 }),
      donor: fc.constantFrom(...DONORS),
      anonymous: fc.boolean(),
    });
    const pledgeArb = fc.record({
      status: fc.constantFrom(...PLEDGE_STATUSES.filter((status) => status !== 'fulfilled')),
      amountMinor: fc.integer({ min: 1, max: 500_000 }),
    }) as fc.Arbitrary<GeneratedPledge>;
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 5_000_000 }),
        fc.array(donationArb, { maxLength: 15 }),
        fc.array(pledgeArb, { maxLength: 6 }),
        async (goal, donations, pledges) => {
          await reset();
          const campaignId = await writeCampaign(goal, donations, pledges);
          const sql = await store.totalsFor(campaignId, goal);
          expect(sql).toEqual(await expectedTotals(campaignId, goal));
        },
      ),
      { numRuns: 25, seed: 103_2031 },
    );
  }, 300_000);

  it('counts only its own campaign’s rows', async () => {
    const mine = await writeCampaign(
      10_000,
      [{ status: 'paid', amountMinor: 1_000, feeMinor: 50, donor: DONOR, anonymous: false }],
      [{ status: 'open', amountMinor: 700 }],
    );
    await writeCampaign(
      10_000,
      [{ status: 'paid', amountMinor: 9_000, feeMinor: 450, donor: DONOR, anonymous: false }],
      [{ status: 'open', amountMinor: 9_000 }],
    );
    expect(await store.totalsFor(mine, 10_000)).toMatchObject({
      raisedMinor: 1_000,
      pledgedMinor: 700,
      donorCount: 1,
    });
  });

  it('is what the donor page, the organizer page and the payout all read', async () => {
    const campaignId = await startCampaign(10_000);
    await giveThroughWebhook(DONOR, 4_000);
    await giveThroughWebhook(DONOR_TWO, 1_000, { anonymous: true });
    const view = await donors.view(null, null, EVENT, T0);
    const summary = await campaigns.summary(actor(ORGANIZER), EVENT);
    expect(view.campaign?.totals).toEqual(summary.campaign.totals);
    expect(view.campaign?.totals).toMatchObject({ raisedMinor: 5_000, percent: 50, donorCount: 2 });
    expect(summary.feeMinor).toBe(250);

    await campaigns.closeEarly(actor(ORGANIZER), EVENT, T0);
    expect(await payouts.execute(campaignId, new Date(T0.getTime() + 73 * HOUR))).toBe(true);
    const transfer = stripe.calls.find((call) => call.method === 'createTransfer');
    expect(transfer?.args).toMatchObject({ amount: summary.campaign.totals.raisedMinor });
  });
});

/* ---------------------------------------------------------------------------
 * The webhook, the ledger and the payout
 * ------------------------------------------------------------------------- */

describe('the webhook path, against the real ledger', () => {
  it('counts a gift once however often payment_intent.succeeded is delivered', async () => {
    const campaignId = await startCampaign();
    const donationId = await giveThroughWebhook(DONOR, 2_000, {}, 3);
    const [donation] = await dataSource.query<{ status: string; total_minor: string }[]>(
      `SELECT status, total_minor::text FROM event_donations WHERE id = $1`,
      [donationId],
    );
    expect(donation).toEqual({ status: 'paid', total_minor: '2100' });
    expect(await store.totalsFor(campaignId, 10_000)).toMatchObject({
      raisedMinor: 2_000,
      donationCount: 1,
    });
    const rows = await dataSource.query<
      {
        type: string;
        status: string;
        amount: string;
        fee_amount: string;
        payee_id: string;
        stream: string;
      }[]
    >(`SELECT type, status, amount::text, fee_amount::text, payee_id, stream FROM transactions`);
    expect(rows).toEqual([
      {
        type: 'donation',
        status: 'succeeded',
        amount: '2100',
        fee_amount: '100',
        payee_id: ORGANIZER,
        stream: 'donation_fee',
      },
    ]);
    const paidMoves = await dataSource.query<{ n: string }[]>(
      `SELECT count(*)::text AS n FROM event_fundraising_transitions WHERE to_status = 'paid'`,
    );
    expect(paidMoves[0]?.n).toBe('1');
  });

  it('keeps a pledge with the donation that names it', async () => {
    const campaignId = await startCampaign();
    const pledge = await donors.pledge(
      actor(DONOR),
      EVENT,
      { amountMinor: 3_000, anonymous: false },
      T0,
    );
    expect(await store.totalsFor(campaignId, 10_000)).toMatchObject({ pledgedMinor: 3_000 });
    const donationId = await giveThroughWebhook(DONOR, 3_000, { pledgeId: pledge.id });
    const [row] = await dataSource.query<{ status: string; fulfilled_donation_id: string }[]>(
      `SELECT status, fulfilled_donation_id FROM event_pledges WHERE id = $1`,
      [pledge.id],
    );
    expect(row).toEqual({ status: 'fulfilled', fulfilled_donation_id: donationId });
    expect(await store.totalsFor(campaignId, 10_000)).toMatchObject({
      pledgedMinor: 0,
      raisedMinor: 3_000,
    });
  });

  it('refunds Stripe-first, then pays out the remaining gifts alone', async () => {
    const campaignId = await startCampaign();
    const refunded = await giveThroughWebhook(DONOR, 2_000);
    await giveThroughWebhook(DONOR_TWO, 1_000);
    await campaigns.refund(actor(ORGANIZER), EVENT, refunded, 'duplicate', T0);
    expect(stripe.calls.some((call) => call.method === 'refund')).toBe(true);
    const refunds = await dataSource.query<{ amount: string; parent: string }[]>(
      `SELECT amount::text, parent_transaction_id AS parent FROM transactions WHERE type = 'refund'`,
    );
    expect(refunds.map((row) => row.amount)).toEqual(['2100']);

    await campaigns.closeEarly(actor(ORGANIZER), EVENT, T0);
    expect(await payouts.execute(campaignId, new Date(T0.getTime() + 73 * HOUR))).toBe(true);
    const payout = await dataSource.query<
      { amount: string; fee_amount: string; payee_id: string }[]
    >(`SELECT amount::text, fee_amount::text, payee_id FROM transactions WHERE type = 'payout'`);
    expect(payout).toEqual([{ amount: '1000', fee_amount: '0', payee_id: ORGANIZER }]);
    const transfers = stripe.calls.filter((call) => call.method === 'createTransfer');
    expect(transfers).toHaveLength(1);
    expect(transfers[0]?.args).toMatchObject({
      amount: 1_000,
      idempotencyKey: `fundraising-payout:${campaignId}`,
    });
  });

  it('detaches an erased donor and withdraws their open pledge', async () => {
    await startCampaign();
    await giveThroughWebhook(DONOR, 2_000);
    await donors.pledge(actor(DONOR), EVENT, { amountMinor: 500, anonymous: false }, T0);
    await rights.erase(DONOR);
    const rows = await dataSource.query<{ n: string }[]>(
      `SELECT (SELECT count(*) FROM event_donations WHERE donor_user_id = $1)
            + (SELECT count(*) FROM event_pledges WHERE pledger_user_id = $1) AS n`,
      [DONOR],
    );
    expect(rows[0]?.n).toBe('0');
    const kept = await dataSource.query<{ status: string }[]>(
      `SELECT status FROM event_donations UNION ALL SELECT status FROM event_pledges ORDER BY 1`,
    );
    expect(kept.map((row) => row.status)).toEqual(['cancelled', 'paid']);
  });
});

/* ---------------------------------------------------------------------------
 * What the database refuses
 * ------------------------------------------------------------------------- */

describe('the constraints', () => {
  it('refuses a total that is not gift plus fee, and a paid row with no payment', async () => {
    const campaignId = await startCampaign();
    expect(
      await sqlState(() =>
        dataSource.query(
          `INSERT INTO event_donations (campaign_id, event_id, currency, amount_minor, fee_minor, total_minor)
           VALUES ($1, $2, 'CAD', 1000, 50, 1000)`,
          [campaignId, EVENT],
        ),
      ),
    ).toBe('23514');
    expect(
      await sqlState(() =>
        dataSource.query(
          `INSERT INTO event_donations (campaign_id, event_id, status, currency, amount_minor, fee_minor, total_minor)
           VALUES ($1, $2, 'paid', 'CAD', 1000, 0, 1000)`,
          [campaignId, EVENT],
        ),
      ),
    ).toBe('23514');
  });

  it('refuses a second donation citing one payment, and a second open pledge', async () => {
    const campaignId = await startCampaign();
    const donationId = await giveThroughWebhook(DONOR, 1_000);
    const [row] = await dataSource.query<{ transaction_id: string }[]>(
      `SELECT transaction_id FROM event_donations WHERE id = $1`,
      [donationId],
    );
    expect(
      await sqlState(() =>
        dataSource.query(
          `INSERT INTO event_donations
             (campaign_id, event_id, status, currency, amount_minor, fee_minor, total_minor, transaction_id, paid_at)
           VALUES ($1, $2, 'paid', 'CAD', 1000, 50, 1050, $3, now())`,
          [campaignId, EVENT, row?.transaction_id],
        ),
      ),
    ).toBe('23505');
    await donors.pledge(actor(DONOR_TWO), EVENT, { amountMinor: 500, anonymous: false }, T0);
    expect(
      await sqlState(() =>
        dataSource.query(
          `INSERT INTO event_pledges (campaign_id, event_id, pledger_user_id, currency, amount_minor)
           VALUES ($1, $2, $3, 'CAD', 900)`,
          [campaignId, EVENT, DONOR_TWO],
        ),
      ),
    ).toBe('23505');
  });

  it('refuses a second campaign on one event, and an unknown status', async () => {
    await startCampaign();
    expect(
      await sqlState(() =>
        dataSource.query(
          `INSERT INTO event_fundraising_campaigns (event_id, goal_minor, currency, deadline)
           VALUES ($1, 100, 'CAD', now())`,
          [EVENT],
        ),
      ),
    ).toBe('23505');
    expect(
      await sqlState(() =>
        dataSource.query(`UPDATE event_fundraising_campaigns SET status = 'paused'`),
      ),
    ).toBe('23514');
  });

  it('keeps the transition log append-only', async () => {
    await startCampaign();
    await giveThroughWebhook(DONOR, 1_000);
    expect(
      await sqlState(() =>
        dataSource.query(`UPDATE event_fundraising_transitions SET reason = 'rewritten'`),
      ),
    ).toBe('0A000');
    expect(
      await sqlState(() => dataSource.query(`DELETE FROM event_fundraising_transitions`)),
    ).toBe('0A000');
  });
});
