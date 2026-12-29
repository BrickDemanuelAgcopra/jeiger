/* oxlint-disable no-await-in-loop -- steps here run in the order the assertions depend on. */
/**
 * Cost-share settlements against PostgreSQL (P77 · TASK-077a · `CS-8`, `PAY-3`;
 * PDD §13 "Settlement", §21 `event.charge_at`; ADR-009 q2; ADR-085).
 *
 * The acceptance — **Stripe test confirm → charge → transfer; T-24h
 * scheduling; dispute hold; ledger invariants** — over the real migrations, the
 * real settlement store, the real ledger, refunds and fee resolver, and the
 * real webhook dispatch with Stripe's own signature verification:
 *
 *  - **confirm → charge → transfer**: an RPS Challenge decided by the game
 *    (the loser at 100%) opens a settlement on `event.confirmed`, charges the
 *    loser's saved card off-session, and after the event pays the venue by
 *    Connect transfer — collected less the RPS commission, less the
 *    venue-booking commission — with a gross `payout` row;
 *  - **T-24h scheduling**: the charge job is delayed to a day before the start,
 *    does nothing before its instant or for an instant the event no longer
 *    has, and moves with the event;
 *  - **dispute hold**: a chargeback holds the settlement (no payout, no
 *    release), files a Trust & Safety case on the event, marks the ledger
 *    charge `disputed` (q472); a won dispute reinstates it and the payout runs;
 *  - **ledger invariants**: `ledgerViolations` and `settlementViolations` are
 *    empty over every row the suite leaves behind;
 *  - the pay link (decline → link → reuse → pay), retries, reminders, the
 *    payment window, cancellations and the deposit rule, an unpayable venue,
 *    an unaccepted booking, stray money, the append-only log and erasure.
 *
 * `FakeStripeGateway` stands in for Stripe's API (this repository has no test
 * keys); the webhook's signature verification is the real one.
 */

import { randomUUID } from 'node:crypto';

import { Stripe } from 'stripe';
import { DataSource } from 'typeorm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ledgerViolations,
  settlementViolations,
  type CostShareScheme,
  type Transaction,
} from '@jeiger/contracts';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreatePlansAndQuotas1789000700000 } from '../../src/migrations/1789000700000-CreatePlansAndQuotas.js';
import { ListingUserSubscriptions1789019300000 } from '../../src/migrations/1789019300000-ListingUserSubscriptions.js';
import { CreateCommerceTables1789001900000 } from '../../src/migrations/1789001900000-CreateCommerceTables.js';
import { TransactionAttribution1789008500000 } from '../../src/migrations/1789008500000-TransactionAttribution.js';
import { TransactionBrand1789011610000 } from '../../src/migrations/1789011610000-TransactionBrand.js';
import { StoreBilling1789005900000 } from '../../src/migrations/1789005900000-StoreBilling.js';
import { LifetimePlans1789008600000 } from '../../src/migrations/1789008600000-LifetimePlans.js';
import { PriceBooks1789008700000 } from '../../src/migrations/1789008700000-PriceBooks.js';
import { OrganizerPlanPricing1789008800000 } from '../../src/migrations/1789008800000-OrganizerPlanPricing.js';
import { OrganizerSubscriptionQuantity1789008810000 } from '../../src/migrations/1789008810000-OrganizerSubscriptionQuantity.js';
import { ListingBillingSubscriptions1789019310000 } from '../../src/migrations/1789019310000-ListingBillingSubscriptions.js';
import { CreateSettlements1789005800000 } from '../../src/migrations/1789005800000-CreateSettlements.js';
import { SettlementOrganizerPayee1789012850000 } from '../../src/migrations/1789012850000-SettlementOrganizerPayee.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import type {
  SettlementParty,
  SettlementTerms,
} from '../../src/modules/costshare/settlement/cost-share-settlement.port.js';
import {
  DisputeRow,
  WebhookEventRow,
} from '../../src/modules/commerce/entities/commerce-ops.entity.js';
import { TransactionRow } from '../../src/modules/commerce/entities/transaction.entity.js';
import { LedgerService } from '../../src/modules/commerce/ledger/ledger.service.js';
import { LedgerStore } from '../../src/modules/commerce/ledger/ledger.store.js';
import { RefundService } from '../../src/modules/commerce/refunds/refund.service.js';
import { SettlementAnnouncer } from '../../src/modules/commerce/settlements/settlement-announcer.js';
import { SettlementDataRightsContributor } from '../../src/modules/commerce/settlements/settlement-data-rights.contributor.js';
import { SettlementPayService } from '../../src/modules/commerce/settlements/settlement-pay.service.js';
import { SettlementPayoutService } from '../../src/modules/commerce/settlements/settlement-payout.service.js';
import { SettlementScheduler } from '../../src/modules/commerce/settlements/settlement-scheduler.js';
import {
  SettlementRejectedError,
  SettlementService,
  chargeMoney,
  settlementMoney,
} from '../../src/modules/commerce/settlements/settlement.service.js';
import { SettlementStore } from '../../src/modules/commerce/settlements/settlement.store.js';
import { SettlementViewsService } from '../../src/modules/commerce/settlements/settlement-views.service.js';
import { CommerceMetrics } from '../../src/modules/commerce/webhooks/commerce-metrics.js';
import { DisputeWebhookHandler } from '../../src/modules/commerce/webhooks/handlers/dispute.handler.js';
import { PaymentIntentWebhookHandler } from '../../src/modules/commerce/webhooks/handlers/payment-intent.handler.js';
import { WebhookDispatcherService } from '../../src/modules/commerce/webhooks/webhook-dispatcher.service.js';
import { WebhookLogStore } from '../../src/modules/commerce/webhooks/webhook-log.store.js';
import { FeeScheduleRowEntity } from '../../src/modules/monetization/entities/fee-schedule.entity.js';
import { FeeResolverService } from '../../src/modules/monetization/fees/fee-resolver.service.js';
import { FeeStore } from '../../src/modules/monetization/fees/fee.store.js';
import type { NotificationTrigger } from '../../src/modules/notification/notification.types.js';
import {
  FakeConfigStore,
  FakeStripeGateway,
  TEST_WEBHOOK_SECRET,
  signedStripeDelivery,
  stripeEvent,
} from '../modules/commerce/support/commerce-fakes.js';
import {
  attributedLedger,
  expectEveryTransactionAttributed,
} from '../support/ledger-attribution.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 20,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const ORGANIZER = '77777777-aaaa-4aaa-8aaa-777777777701';
const LOSER = '77777777-bbbb-4bbb-8bbb-777777777702';
const CAROL = '77777777-cccc-4ccc-8ccc-777777777703';
const ADMIN = '77777777-dddd-4ddd-8ddd-777777777704';
const CAFE = '77777777-eeee-4eee-8eee-777777777705';
const PART_LOSER = '77777777-1111-4111-8111-777777777711';
const PART_GUEST = '77777777-2222-4222-8222-777777777712';
const PART_CAROL = '77777777-3333-4333-8333-777777777713';

const HOUR = 3_600_000;
const NOW = new Date();
const later = (hours: number) => new Date(NOW.getTime() + hours * HOUR);

let dataSource: DataSource;
let store: SettlementStore;
let ledger: LedgerService;
let stripe: FakeStripeGateway;
let config: FakeConfigStore;
let settlements: SettlementService;
let payouts: SettlementPayoutService;
let pay: SettlementPayService;
let views: SettlementViewsService;
let dispatcher: WebhookDispatcherService;
let triggers: NotificationTrigger[];
let published: { name: string; payload: unknown }[];
let filed: { entityType: string; entityId: string; reason: string; detector: string }[];
let jobs: { name: string; data: unknown; delay: number; id?: string }[];
let terms: Map<string, SettlementTerms>;
let bookings: Map<
  string,
  { bookingId: string; businessId: string; status: string; decidedAt: Date | null }
>;
let savedCards: Map<string, string>;
let payable: Set<string>;
let erasure: SettlementDataRightsContributor;
let registered: { erase: (userId: string) => Promise<unknown> } | undefined;

/* ------------------------------------------------------------------ helpers */

async function feeRow(stream: string, feeType: 'pct' | 'fixed', value: number) {
  await dataSource.query(
    `INSERT INTO fee_schedule (stream, region, effective_date, fee_type, value, currency)
     VALUES ($1, NULL, '2026-01-01', $2, $3, 'GBP')`,
    [stream, feeType, value],
  );
}

async function deliver(type: string, object: Record<string, unknown>) {
  const { body, signature } = signedStripeDelivery(
    stripeEvent(type, object, { id: `evt_${randomUUID()}` }),
  );
  const verified = Stripe.webhooks.constructEvent(body, signature, TEST_WEBHOOK_SECRET);
  return dispatcher.dispatch({
    id: verified.id,
    type: verified.type,
    payload: verified as unknown as Record<string, unknown>,
  });
}

function party(p: Partial<SettlementParty> & Pick<SettlementParty, 'pct'>): SettlementParty {
  return {
    party: 'participant',
    participantId: null,
    userId: null,
    name: 'Somebody',
    ...p,
  };
}

/** A confirmed event whose terms the settlement will read. */
function confirmed(overrides: Partial<SettlementTerms> = {}): string {
  const eventId = randomUUID();
  terms.set(eventId, {
    eventId,
    type: 'date',
    title: 'Dinner at the Cafe',
    currency: 'GBP',
    finalCostMinor: 4_800,
    scheme: 'CUSTOM' as CostShareScheme,
    organizerUserId: ORGANIZER,
    venueBusinessId: CAFE,
    startsAt: later(72),
    durationMin: 120,
    confirmedAt: new Date(NOW.getTime() - 60_000),
    decidedByRps: false,
    parties: [party({ party: 'organizer', userId: ORGANIZER, name: 'Organizer', pct: 100 })],
    ...overrides,
  });
  bookings.set(eventId, {
    bookingId: randomUUID(),
    businessId: CAFE,
    status: 'accepted',
    decidedAt: NOW,
  });
  return eventId;
}

async function chargesOf(eventId: string) {
  const settlement = await store.findByEvent(eventId);
  if (settlement === null) throw new Error('no settlement');
  return store.chargesOf(settlement.id);
}

function tokenFrom(trigger: NotificationTrigger | undefined): string {
  const url = String(trigger?.variables?.['payUrl'] ?? '');
  const token = new URL(url).searchParams.get('t');
  if (token === null) throw new Error(`no token in ${url}`);
  return token;
}

const dueNotices = () => triggers.filter((t) => t.templateKey === 'account.settlement_payment_due');

/** Every ledger row and every settlement satisfies its invariants. */
async function assertInvariants(): Promise<void> {
  const ledgerStore = new LedgerStore(dataSource.getRepository(TransactionRow), dataSource);
  const rows = await dataSource.getRepository(TransactionRow).find();
  const all = new Map<string, Transaction>();
  for (const row of rows) {
    const tx = await ledgerStore.findById(row.id);
    if (tx !== null) all.set(tx.id, tx);
  }
  for (const tx of all.values()) {
    if (tx.parentTransactionId !== null) continue;
    const children = [...all.values()].filter((child) => child.parentTransactionId === tx.id);
    expect(ledgerViolations(tx, children), `ledger row ${tx.id}`).toEqual([]);
  }
  const allSettlements = await dataSource.query<{ id: string }[]>('SELECT id FROM settlements');
  for (const { id } of allSettlements) {
    const settlement = await store.findById(id);
    if (settlement === null) continue;
    const charges = await store.chargesOf(id);
    const money = settlementMoney(settlement);
    expect(
      settlementViolations(
        {
          id,
          status: settlement.status,
          totalAmount: money.total,
          holdReason: settlement.holdReason,
          payoutStatus: settlement.payoutStatus,
          payoutTransactionId: settlement.payoutTransactionId,
          retainedAmount: money.retained,
        },
        charges.map((charge) => {
          const owed = chargeMoney(charge);
          return {
            id: charge.id,
            status: charge.status,
            amount: owed.amount,
            feeAmount: owed.fee,
            refundedAmount: owed.refunded,
            transactionId: charge.transactionId,
          };
        }),
        all,
      ),
      `settlement ${id} (${settlement.status})`,
    ).toEqual([]);
  }
}

/* -------------------------------------------------------------------- setup */

beforeAll(async () => {
  dataSource = new DataSource(dataSourceOptionsFrom(env));
  await dataSource.initialize();
  await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  const runner = dataSource.createQueryRunner();
  for (const Migration of [
    CreateConfigAndAdminAudit1789000000000,
    CreatePlansAndQuotas1789000700000,
    ListingUserSubscriptions1789019300000,
    CreateCommerceTables1789001900000,
    CreateSettlements1789005800000,
    // TASK-222 · `payee_user_id`, which `SettlementRow` declares (run 45028008687).
    SettlementOrganizerPayee1789012850000,
    // P92a · `partner_id`, `billing_subscriptions.region`, attribution frozen.
    TransactionAttribution1789008500000,
    // TASK-107b · `transactions.brand_id`, which `TransactionRow` declares.
    TransactionBrand1789011610000,
    // TASK-092b · `auto_renew`, which the perpetual CHECK names.
    StoreBilling1789005900000,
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
}, 120_000);

// P92a · TASK-092a's acceptance: every row a test left is attributed.
afterEach(async () => {
  await expectEveryTransactionAttributed(dataSource);
});

afterAll(async () => {
  if (dataSource.isInitialized) await dataSource.destroy();
});

beforeEach(async () => {
  for (const table of ['settlement_transitions', 'transactions', 'admin_audit']) {
    await dataSource.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
  }
  await dataSource.query(
    'TRUNCATE settlement_transitions, settlement_charges, settlements, disputes, webhook_events, transactions, fee_schedule, admin_audit CASCADE',
  );
  for (const table of ['settlement_transitions', 'transactions', 'admin_audit']) {
    await dataSource.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`);
  }

  triggers = [];
  published = [];
  filed = [];
  jobs = [];
  terms = new Map();
  bookings = new Map();
  savedCards = new Map([
    [ORGANIZER, 'pm_organizer'],
    [LOSER, 'pm_loser'],
  ]);
  payable = new Set([CAFE]);
  config = new FakeConfigStore();
  stripe = new FakeStripeGateway();

  const ledgerStore = new LedgerStore(dataSource.getRepository(TransactionRow), dataSource);
  const fees = new FeeResolverService(
    new FeeStore(dataSource.getRepository(FeeScheduleRowEntity)),
    config as never,
  );
  ledger = attributedLedger(dataSource, ledgerStore, fees);
  const audit = new AuditService(dataSource);
  const refunds = new RefundService(ledger, ledgerStore, config as never, audit, stripe);
  const connect = {
    accountFor: async (_type: string, ownerId: string) =>
      payable.has(ownerId) ? { stripeAccountId: 'acct_cafe', payoutsEnabled: true } : null,
  };
  const billing = {
    defaultMethodProviderId: async (userId: string) => savedCards.get(userId) ?? null,
    ensureCustomer: async (userId: string) => `cus_${userId.slice(0, 4)}`,
    assertNotFrozen: async () => undefined,
  };
  const businesses = {
    get: async (id: string) => {
      if (id !== CAFE) throw new Error('not found');
      return {
        id,
        name: 'The Cafe',
        address: { line1: '1 High St', country: 'GB' },
        venuePricing: { currency: 'GBP', depositPct: 20 },
      };
    },
  };
  const costShare = {
    termsFor: async (eventId: string) => terms.get(eventId),
    contactsFor: async (_eventId: string, ids: readonly string[]) =>
      ids.map((participantId) => ({
        participantId,
        email: `${participantId.slice(0, 8)}@example.test`,
        phone: null,
      })),
    organizes: async (userId: string) => userId === ORGANIZER,
  };
  const venueBookings = { bookingFor: async (eventId: string) => bookings.get(eventId) ?? null };
  const notifications = {
    trigger: async (trigger: NotificationTrigger) => {
      triggers.push(trigger);
      return { notificationId: randomUUID(), enqueued: trigger.recipients.length };
    },
  };
  const events = {
    publish: async (event: { name: string; payload: unknown }) => {
      published.push(event);
      return { id: randomUUID(), streamId: '1-0' };
    },
  };
  const trust = {
    open: async (input: {
      entityType: string;
      entityId: string;
      reason: string;
      detector: string;
    }) => {
      filed.push(input);
      return { caseId: randomUUID(), opened: true };
    },
  };
  const queues = {
    add: async (
      _queue: string,
      name: string,
      data: unknown,
      options: { delay?: number; idempotencyKey?: string } = {},
    ) => {
      if (
        options.idempotencyKey !== undefined &&
        jobs.some((job) => job.id === options.idempotencyKey)
      )
        return;
      jobs.push({
        name,
        data,
        delay: options.delay ?? 0,
        ...(options.idempotencyKey === undefined ? {} : { id: options.idempotencyKey }),
      });
    },
  };

  store = new SettlementStore(dataSource);
  const scheduler = new SettlementScheduler(queues as never);
  const announcer = new SettlementAnnouncer(
    notifications as never,
    events as never,
    config as never,
    costShare as never,
  );
  const metrics = new CommerceMetrics();
  settlements = new SettlementService(
    store,
    config as never,
    ledger,
    ledgerStore,
    refunds,
    connect as never,
    billing as never,
    businesses as never,
    announcer,
    scheduler,
    audit,
    metrics,
    fees,
    stripe,
    costShare as never,
    trust as never,
  );
  payouts = new SettlementPayoutService(
    store,
    settlements,
    config as never,
    ledger,
    refunds,
    connect as never,
    announcer,
    audit,
    metrics,
    fees,
    stripe,
    venueBookings as never,
  );
  pay = new SettlementPayService(
    store,
    settlements,
    ledger,
    billing as never,
    businesses as never,
    stripe,
    costShare as never,
  );
  views = new SettlementViewsService(store, ledger, businesses as never, costShare as never);
  registered = undefined;
  erasure = new SettlementDataRightsContributor(
    {
      register: (contributor: { erase: (userId: string) => Promise<unknown> }) =>
        (registered = contributor),
    } as never,
    store,
  );
  erasure.onModuleInit();

  const noop = { handle: async () => undefined };
  dispatcher = new WebhookDispatcherService(
    new WebhookLogStore(dataSource.getRepository(WebhookEventRow)),
    noop as never,
    noop as never,
    new PaymentIntentWebhookHandler(
      ledger,
      { fulfil: async () => false } as never,
      {} as never,
      settlements,
      // P79: the advertising announcer, never reached by a settlement row.
      { announce: async () => undefined } as never,
      // P86b: the ticket announcer, never reached by a settlement row either.
      { announce: async () => undefined } as never,
      // P91b: the API invoice announcer — it ignores every row that is not an API invoice.
      { announce: async () => undefined } as never,
      // TASK-092b: the lifetime fulfiller; it ignores every row that is not a lifetime sale.
      { fulfil: async () => null, isLifetimeSale: async () => false } as never,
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
    ),
    new DisputeWebhookHandler(
      dataSource.getRepository(DisputeRow),
      ledger,
      {} as never,
      settlements,
      { announce: async () => undefined } as never,
      // TASK-092b: the lifetime reconciler; a no-op for every other charge.
      { reconcile: async () => undefined } as never,
      {
        fulfil: async () => false,
        reconcile: async () => 0,
        revokeAll: async () => 0,
        packForStoreProduct: async () => null,
      } as never,
      { announce: async () => undefined } as never,
      // P103b: the donation announcer, which ignores every row that is not a donation.
      { announce: async () => undefined } as never,
    ),
    { handleAccountUpdated: async () => undefined, handlePayout: async () => undefined } as never,
  );
});

afterEach(async () => {
  await assertInvariants();
});

/* -------------------------------------------------------------------- tests */

describe('confirm → charge → transfer (the RPS loser pays 100%)', () => {
  it('charges the loser off-session and pays the venue after the event, net of both commissions', async () => {
    await feeRow('commission_rps', 'pct', 500); // 5%
    await feeRow('commission_venue_booking', 'pct', 1_000); // 10%
    const eventId = confirmed({
      decidedByRps: true,
      parties: [
        party({ party: 'organizer', userId: ORGANIZER, name: 'Organizer', pct: 0 }),
        party({ participantId: PART_LOSER, userId: LOSER, name: 'Lou', pct: 100 }),
      ],
    });

    const opened = await settlements.open(eventId, NOW);
    expect(opened?.status).toBe('scheduled');
    expect(opened?.stream).toBe('commission_rps');
    expect(opened?.region).toBe('GB');
    // Idempotent on the event: a redelivered `event.confirmed` finds the row.
    expect((await settlements.open(eventId, NOW))?.id).toBe(opened?.id);
    expect(await dataSource.query('SELECT count(*)::int AS n FROM settlements')).toEqual([
      { n: 1 },
    ]);

    const [charge] = await chargesOf(eventId);
    expect(charge?.payerUserId).toBe(LOSER);
    expect(chargeMoney(charge!)).toEqual({ amount: 4_800, fee: 240, refunded: 0 });

    // on_confirm: the charge job is due now.
    const chargeJob = jobs.find((job) => job.name === 'settlement-charge');
    expect(chargeJob?.delay).toBe(0);
    await settlements.chargeDue(opened!.id, (chargeJob!.data as { dueAt: number }).dueAt, NOW);

    const paid = (await chargesOf(eventId))[0]!;
    expect(paid.status).toBe('paid');
    const row = await ledger.findById(paid.transactionId!);
    expect(row).toMatchObject({
      type: 'settlement',
      payerId: LOSER,
      payeeId: CAFE,
      eventId,
      amount: 4_800,
      feeAmount: 240,
      stream: 'commission_rps',
      status: 'succeeded',
    });
    const intentCall = stripe.calls.find((call) => call.method === 'createPaymentIntent');
    expect(intentCall?.args).toMatchObject({
      paymentMethodId: 'pm_loser',
      offSession: true,
      amount: 4_800,
    });

    // The webhook for the same intent is a replay: nothing is charged or told twice.
    await deliver('payment_intent.succeeded', { id: row!.providerRef, metadata: {} });
    expect(triggers.filter((t) => t.templateKey === 'account.settlement_charged')).toHaveLength(1);

    const collected = await store.findById(opened!.id);
    expect(collected?.status).toBe('collected');
    const payoutJob = jobs.find((job) => job.name === 'settlement-payout');
    expect(payoutJob?.delay).toBeGreaterThan(70 * HOUR);

    // Before the event ends, nothing is paid.
    await payouts.payoutDue(opened!.id, null, NOW);
    expect(stripe.countOf('createTransfer')).toBe(0);

    await payouts.payoutDue(opened!.id, (payoutJob!.data as { dueAt: number }).dueAt, later(80));
    const paidOut = await store.findById(opened!.id);
    expect(paidOut).toMatchObject({ status: 'paid_out', payoutStatus: 'paid' });
    const payout = await ledger.findById(paidOut!.payoutTransactionId!);
    // Gross = 4,800 − 240 (RPS commission); fee = 10% of it; transfer = the rest.
    expect(payout).toMatchObject({
      type: 'payout',
      amount: 4_560,
      feeAmount: 456,
      stream: 'commission_venue_booking',
      payeeId: CAFE,
    });
    const transfer = [...stripe.transfers.values()][0];
    expect(transfer).toMatchObject({ amount: 4_104, destination: 'acct_cafe', currency: 'GBP' });
    expect(payout?.providerRef).toBe(transfer?.id);

    // A second payout job does nothing.
    await payouts.payoutDue(opened!.id, null, later(81));
    expect(stripe.countOf('createTransfer')).toBe(1);
    expect(published.map((event) => (event.payload as { change: string }).change)).toEqual(
      expect.arrayContaining(['opened', 'collecting', 'charge_paid', 'collected', 'paid_out']),
    );
  });

  it('records no settlement to charge when there is no venue, or nothing to pay', async () => {
    const noVenue = confirmed({ venueBusinessId: null });
    expect(await settlements.open(noVenue, NOW)).toMatchObject({
      status: 'not_required',
      closeReason: 'no_venue',
    });
    const free = confirmed({ finalCostMinor: 0 });
    expect(await settlements.open(free, NOW)).toMatchObject({
      status: 'not_required',
      closeReason: 'no_cost',
    });
    expect(jobs).toEqual([]);
    expect(await chargesOf(noVenue)).toEqual([]);
  });

  it('does not charge anybody for a venue that cannot be paid, and resumes when it can', async () => {
    payable.clear();
    const eventId = confirmed();
    const opened = await settlements.open(eventId, NOW);
    await settlements.chargeDue(opened!.id, null, NOW);
    expect(await store.findById(opened!.id)).toMatchObject({
      status: 'on_hold',
      holdReason: 'venue_not_payable',
    });
    expect(stripe.countOf('createPaymentIntent')).toBe(0);

    payable.add(CAFE);
    await settlements.sweep(later(1), 50);
    expect((await chargesOf(eventId))[0]?.status).toBe('paid');
  });
});

describe('T-24h and after_event scheduling (PDD §21 event.charge_at)', () => {
  it('delays the charge to a day before the start, refuses early or stale jobs, and moves with the event', async () => {
    config.set('event.charge_at', 'T-24h');
    const eventId = confirmed({ startsAt: later(72) });
    const opened = await settlements.open(eventId, NOW);
    expect(opened?.chargeDueAt.toISOString()).toBe(later(48).toISOString());
    const job = jobs.find((entry) => entry.name === 'settlement-charge')!;
    expect(Math.abs(job.delay - 48 * HOUR)).toBeLessThan(1_000);

    // Early: nothing moves.
    await settlements.chargeDue(opened!.id, (job.data as { dueAt: number }).dueAt, later(47));
    expect((await store.findById(opened!.id))?.status).toBe('scheduled');

    // The event moves a day later; the old job's instant is no longer the settlement's.
    terms.set(eventId, { ...terms.get(eventId)!, startsAt: later(96) });
    await settlements.eventRescheduled(eventId, NOW);
    const moved = await store.findById(opened!.id);
    expect(moved?.chargeDueAt.toISOString()).toBe(later(72).toISOString());
    await settlements.chargeDue(opened!.id, (job.data as { dueAt: number }).dueAt, later(49));
    expect((await store.findById(opened!.id))?.status).toBe('scheduled');

    const next = jobs.findLast((entry) => entry.name === 'settlement-charge')!;
    expect(Math.abs(next.delay - 72 * HOUR)).toBeLessThan(1_000);
    await settlements.chargeDue(opened!.id, (next.data as { dueAt: number }).dueAt, later(72));
    expect((await chargesOf(eventId))[0]?.status).toBe('paid');
  });

  it('charges after the event under after_event, and at confirmation under on_confirm', async () => {
    config.set('event.charge_at', 'after_event');
    const after = await settlements.open(confirmed({ startsAt: later(10), durationMin: 90 }), NOW);
    expect(after?.chargeDueAt.getTime()).toBe(later(11.5).getTime());
    config.set('event.charge_at', 'on_confirm');
    const now = await settlements.open(confirmed(), NOW);
    expect(now?.chargeDueAt.getTime()).toBe(NOW.getTime() - 60_000);
  });
});

describe('the pay link, retries, reminders and the payment window', () => {
  it('declines a saved card, asks through the link, retries the card, and records an unpaid share', async () => {
    const eventId = confirmed({
      type: 'meetup',
      finalCostMinor: 9_000,
      parties: [
        party({ party: 'organizer', userId: ORGANIZER, name: 'Organizer', pct: 40 }),
        party({ participantId: PART_GUEST, userId: null, name: 'Guest', pct: 30 }),
        party({ participantId: PART_CAROL, userId: CAROL, name: 'Carol', pct: 30 }),
      ],
    });
    const opened = await settlements.open(eventId, NOW);
    stripe.declineNextWith('authentication_required');
    await settlements.chargeDue(opened!.id, null, NOW);

    const byParty = async () => {
      const rows = await chargesOf(eventId);
      return {
        organizer: rows.find((row) => row.party === 'organizer')!,
        guest: rows.find((row) => row.participantId === PART_GUEST)!,
        carol: rows.find((row) => row.participantId === PART_CAROL)!,
      };
    };
    let rows = await byParty();
    expect(rows.organizer).toMatchObject({
      status: 'action_required',
      lastFailureCode: 'authentication_required',
      attempts: 1,
    });
    expect(rows.organizer.nextRetryAt?.getTime()).toBe(later(24).getTime());
    // The declined attempt is a failed row citing the intent Stripe left behind.
    const failed = await ledger.findById(rows.organizer.transactionId!);
    expect(failed?.status).toBe('failed');
    expect(failed?.providerRef).toMatch(/^pi_/u);
    expect(rows.guest.status).toBe('action_required');
    expect(rows.carol.status).toBe('action_required');
    expect(rows.guest.payBy?.getTime()).toBe(later(72).getTime());

    // Account payers are told in the app, with no link; the guest by email, with one.
    const notices = dueNotices();
    expect(notices).toHaveLength(3);
    const toGuest = notices.find((t) => t.recipients[0]?.email !== undefined);
    expect(toGuest?.variables?.['payUrl']).toMatch(/\/pay\/[0-9a-f-]{36}\?t=[A-Za-z0-9_-]{43}$/u);
    for (const notice of notices.filter((t) => t.recipients[0]?.userId !== undefined)) {
      expect(notice.variables?.['payUrl']).toBe('');
    }
    const token = tokenFrom(toGuest);

    // The link reads without paying; a forged token, or a real one under another charge, is the same 404.
    const view = await pay.linkView(rows.guest.id, token);
    expect(view).toMatchObject({
      amount: 2_700,
      sharePct: 30,
      payable: true,
      venueName: 'The Cafe',
    });
    await expect(pay.linkView(rows.guest.id, 'x'.repeat(43))).rejects.toMatchObject({
      reason: 'not_found',
    });
    await expect(pay.linkView(rows.carol.id, token)).rejects.toMatchObject({ reason: 'not_found' });

    // Opening the intent twice reuses the first.
    const first = await pay.intent(rows.guest.id, { token });
    const second = await pay.intent(rows.guest.id, { token });
    expect(second.clientSecret).toBe(first.clientSecret);
    expect(second.transactionId).toBe(first.transactionId);
    const linkIntent = (await ledger.findById(first.transactionId))!.providerRef!;

    // A card that fails in the browser leaves the intent open for another try.
    await deliver('payment_intent.payment_failed', {
      id: linkIntent,
      last_payment_error: { code: 'card_declined' },
    });
    expect((await ledger.findById(first.transactionId))?.status).toBe('pending');
    expect((await byParty()).guest.status).toBe('action_required');

    stripe.settleIntent(linkIntent, 'succeeded');
    await deliver('payment_intent.succeeded', { id: linkIntent, metadata: {} });
    rows = await byParty();
    expect(rows.guest.status).toBe('paid');
    await expect(pay.intent(rows.guest.id, { token })).rejects.toMatchObject({
      reason: 'already_paid',
    });

    // A reminder a day in mints a new link and retires the old one.
    await settlements.sweep(later(24), 50);
    rows = await byParty();
    expect(rows.carol.remindersSent).toBe(1);
    // The organizer's card is retried at the same instant, and takes.
    expect(rows.organizer.status).toBe('paid');
    expect(rows.organizer.attempts).toBe(2);

    // The window closes: Carol's share is unpaid, not re-apportioned.
    await settlements.sweep(later(73), 50);
    rows = await byParty();
    expect(rows.carol.status).toBe('unpaid');
    const settlement = await store.findByEvent(eventId);
    expect(settlement?.status).toBe('collected');
    const detail = await views.adminDetail(settlement!.id);
    expect(detail?.settlement.collectedAmount).toBe(3_600 + 2_700);
  });
});

describe('dispute hold (ADR-009 q2) and the ledger (q472)', () => {
  it('holds the payout and files a case; a won dispute reinstates the charge and the payout runs', async () => {
    const eventId = confirmed();
    const opened = await settlements.open(eventId, NOW);
    await settlements.chargeDue(opened!.id, null, NOW);
    const charge = (await chargesOf(eventId))[0]!;
    const row = (await ledger.findById(charge.transactionId!))!;

    await deliver('charge.dispute.created', {
      id: 'dp_settlement_1',
      payment_intent: row.providerRef,
      amount: 4_800,
      currency: 'gbp',
      reason: 'fraudulent',
      status: 'needs_response',
    });
    expect((await chargesOf(eventId))[0]?.status).toBe('disputed');
    expect(await store.findById(opened!.id)).toMatchObject({
      status: 'on_hold',
      holdReason: 'dispute',
      heldFrom: 'collected',
    });
    // q472: the charge reads disputed, not refunded, with the chargeback counted against it.
    expect(await ledger.findById(row.id)).toMatchObject({
      status: 'disputed',
      refundedAmount: 4_800,
    });
    expect(filed).toEqual([
      expect.objectContaining({
        entityType: 'event',
        entityId: eventId,
        reason: 'payment_dispute',
        detector: 'commerce.settlement_dispute',
      }),
    ]);

    // Held: no payout, and finance cannot release it while the dispute is open.
    await payouts.payoutDue(opened!.id, null, later(80));
    expect(stripe.countOf('createTransfer')).toBe(0);
    await expect(
      settlements.releaseHold(opened!.id, { type: 'admin', id: ADMIN }),
    ).rejects.toBeInstanceOf(SettlementRejectedError);

    await deliver('charge.dispute.closed', {
      id: 'dp_settlement_1',
      payment_intent: row.providerRef,
      amount: 4_800,
      currency: 'gbp',
      status: 'won',
    });
    expect(await ledger.findById(row.id)).toMatchObject({ status: 'succeeded', refundedAmount: 0 });
    expect((await chargesOf(eventId))[0]?.status).toBe('paid');
    expect((await store.findById(opened!.id))?.status).toBe('collected');

    await payouts.payoutDue(opened!.id, null, later(80));
    expect((await store.findById(opened!.id))?.status).toBe('paid_out');
  });

  it('a lost dispute ends the charge and the venue is paid what is left', async () => {
    const eventId = confirmed({
      type: 'meetup',
      parties: [
        party({ party: 'organizer', userId: ORGANIZER, name: 'Organizer', pct: 50 }),
        party({ participantId: PART_LOSER, userId: LOSER, name: 'Lou', pct: 50 }),
      ],
    });
    const opened = await settlements.open(eventId, NOW);
    await settlements.chargeDue(opened!.id, null, NOW);
    const lou = (await chargesOf(eventId)).find((row) => row.payerUserId === LOSER)!;
    const row = (await ledger.findById(lou.transactionId!))!;
    const dispute = {
      id: 'dp_settlement_2',
      payment_intent: row.providerRef,
      amount: 2_400,
      currency: 'gbp',
    };
    await deliver('charge.dispute.created', { ...dispute, status: 'needs_response' });
    await deliver('charge.dispute.closed', { ...dispute, status: 'lost' });

    expect(await ledger.findById(row.id)).toMatchObject({
      status: 'reversed',
      refundedAmount: 2_400,
    });
    expect((await chargesOf(eventId)).find((c) => c.id === lou.id)?.status).toBe('charged_back');
    await payouts.payoutDue(opened!.id, null, later(80));
    const paidOut = await store.findById(opened!.id);
    expect(paidOut?.status).toBe('paid_out');
    expect((await ledger.findById(paidOut!.payoutTransactionId!))?.amount).toBe(2_400);
  });
});

describe('cancellations, holds and finance', () => {
  it('keeps the deposit for a venue that accepted, refunds the rest pro rata, cancels unpaid shares', async () => {
    const eventId = confirmed({
      type: 'meetup',
      finalCostMinor: 10_000,
      parties: [
        party({ party: 'organizer', userId: ORGANIZER, name: 'Organizer', pct: 50 }),
        party({ participantId: PART_CAROL, userId: CAROL, name: 'Carol', pct: 50 }),
      ],
    });
    const opened = await settlements.open(eventId, NOW);
    expect(settlementMoney(opened!).deposit).toBe(2_000);
    await settlements.chargeDue(opened!.id, null, NOW);
    const carol = (await chargesOf(eventId)).find((row) => row.payerUserId === CAROL)!;
    // Carol opened the intent and left the tab.
    await pay.intent(carol.id, { userId: CAROL });

    await payouts.eventCancelled(eventId, later(1));
    const after = await chargesOf(eventId);
    const organizer = after.find((row) => row.party === 'organizer')!;
    // Only the organizer paid 5,000: the whole deposit is kept from it, the rest refunded.
    expect(organizer).toMatchObject({ status: 'partially_refunded' });
    expect(chargeMoney(organizer).refunded).toBe(3_000);
    expect(after.find((row) => row.id === carol.id)?.status).toBe('cancelled');
    const openIntent = (await ledger.findById(
      after.find((row) => row.id === carol.id)!.transactionId!,
    ))!;
    expect(openIntent.status).toBe('cancelled');
    expect(stripe.paymentIntents.get(openIntent.providerRef!)?.status).toBe('canceled');

    const closed = await store.findById(opened!.id);
    expect(closed).toMatchObject({
      status: 'refunded',
      closeReason: 'event_cancelled',
      payoutStatus: 'paid',
    });
    expect(settlementMoney(closed!).retained).toBe(2_000);
    expect((await ledger.findById(closed!.payoutTransactionId!))?.amount).toBe(2_000);
    expect(
      triggers.find((t) => t.templateKey === 'account.settlement_refunded')?.variables?.[
        'retained'
      ],
    ).toBe('yes');

    // A cancellation redelivered does nothing.
    await payouts.eventCancelled(eventId, later(2));
    expect(stripe.countOf('refund')).toBe(1);
  });

  it('refunds everything when the venue had not accepted the booking', async () => {
    const eventId = confirmed();
    bookings.set(eventId, {
      bookingId: randomUUID(),
      businessId: CAFE,
      status: 'requested',
      decidedAt: null,
    });
    const opened = await settlements.open(eventId, NOW);
    await settlements.chargeDue(opened!.id, null, NOW);
    await payouts.eventCancelled(eventId, later(1));
    expect((await chargesOf(eventId))[0]?.status).toBe('refunded');
    expect(await store.findById(opened!.id)).toMatchObject({
      status: 'refunded',
      payoutStatus: 'none',
    });
  });

  it('holds a payout the venue never accepted, which finance can pay on its word (audited)', async () => {
    const eventId = confirmed();
    bookings.set(eventId, {
      bookingId: randomUUID(),
      businessId: CAFE,
      status: 'declined',
      decidedAt: NOW,
    });
    const opened = await settlements.open(eventId, NOW);
    await settlements.chargeDue(opened!.id, null, NOW);
    await payouts.payoutDue(opened!.id, null, later(80));
    expect(await store.findById(opened!.id)).toMatchObject({
      status: 'on_hold',
      holdReason: 'venue_booking_not_accepted',
    });

    await payouts.retryPayout(opened!.id, ADMIN, later(81));
    expect((await store.findById(opened!.id))?.status).toBe('paid_out');
    const audit = await dataSource.query<{ action: string }[]>('SELECT action FROM admin_audit');
    expect(audit.map((row) => row.action)).toContain('settlement.payout_retry');
  });

  it('returns money that arrives for a share nobody wants any more', async () => {
    const eventId = confirmed({
      parties: [party({ participantId: PART_GUEST, userId: null, name: 'Guest', pct: 100 })],
    });
    const opened = await settlements.open(eventId, NOW);
    await settlements.chargeDue(opened!.id, null, NOW);
    const guest = (await chargesOf(eventId))[0]!;
    const token = tokenFrom(dueNotices()[0]);
    const intent = await pay.intent(guest.id, { token });
    const piId = (await ledger.findById(intent.transactionId))!.providerRef!;
    // The payer pays in a tab that was open when the window closed.
    stripe.settleIntent(piId, 'succeeded');
    await settlements.sweep(later(73), 50);
    expect((await chargesOf(eventId))[0]?.status).toBe('unpaid');
    await deliver('payment_intent.succeeded', { id: piId, metadata: {} });
    expect(stripe.calls.findLast((call) => call.method === 'refund')?.args).toMatchObject({
      paymentIntentId: piId,
      idempotencyKey: expect.stringMatching(/^settlement-stray:/u),
    });
    await expect(pay.intent(guest.id, { token })).rejects.toMatchObject({ reason: 'closed' });
  });

  it('closes a settlement nobody paid into, audited; refuses to cancel one somebody did', async () => {
    savedCards.clear();
    const eventId = confirmed();
    const opened = await settlements.open(eventId, NOW);
    await settlements.chargeDue(opened!.id, null, NOW);
    await payouts.cancelByAdmin(opened!.id, ADMIN, later(1));
    expect(await store.findById(opened!.id)).toMatchObject({
      status: 'cancelled',
      closeReason: 'admin_cancelled',
    });

    savedCards.set(ORGANIZER, 'pm_organizer');
    const paid = confirmed();
    const second = await settlements.open(paid, NOW);
    await settlements.chargeDue(second!.id, null, NOW);
    await expect(payouts.cancelByAdmin(second!.id, ADMIN)).rejects.toMatchObject({
      reason: 'not_allowed',
    });
    await payouts.refundByAdmin(second!.id, ADMIN);
    expect(await store.findById(second!.id)).toMatchObject({
      status: 'refunded',
      closeReason: 'admin_refunded',
    });
  });
});

describe('the organizer and the venue read it; the log is append-only; erasure unlinks', () => {
  it('shows the organizer every line and a payer only theirs, and the venue no payer', async () => {
    const eventId = confirmed({
      type: 'meetup',
      parties: [
        party({ party: 'organizer', userId: ORGANIZER, name: 'Organizer', pct: 50 }),
        party({ participantId: PART_LOSER, userId: LOSER, name: 'Lou', pct: 50 }),
      ],
    });
    const opened = await settlements.open(eventId, NOW);
    await settlements.chargeDue(opened!.id, null, NOW);

    const organizer = await views.forEvent(eventId, ORGANIZER);
    expect(organizer?.lines.map((line) => line.name).toSorted()).toEqual(['Lou', 'Organizer']);
    const payer = await views.forEvent(eventId, LOSER);
    expect(payer?.lines.map((line) => line.name)).toEqual(['Lou']);
    expect(await views.forEvent(eventId, CAROL)).toBeNull();

    const venue = await views.forBusiness(CAFE, { limit: 10, offset: 0 });
    expect(venue.items[0]).toMatchObject({ collectedAmount: 4_800, payoutAmount: null });
    expect(JSON.stringify(venue)).not.toContain(LOSER);

    const mine = await views.mine(LOSER);
    expect(mine.charges[0]).toMatchObject({ status: 'paid', amount: 2_400 });
  });

  it('refuses to edit the transition log, and erasure detaches without deleting money', async () => {
    const eventId = confirmed({
      parties: [party({ participantId: PART_LOSER, userId: LOSER, name: 'Lou', pct: 100 })],
    });
    const opened = await settlements.open(eventId, NOW);
    await settlements.chargeDue(opened!.id, null, NOW);
    await expect(
      dataSource.query(`UPDATE settlement_transitions SET reason = 'edited'`),
    ).rejects.toThrow(/append-only/u);
    await expect(dataSource.query('DELETE FROM settlement_transitions')).rejects.toThrow(
      /append-only/u,
    );

    await registered?.erase(LOSER);
    const charge = (await chargesOf(eventId))[0]!;
    expect(charge.payerUserId).toBeNull();
    expect(charge.status).toBe('paid');
  });
});
