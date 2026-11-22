/* oxlint-disable no-await-in-loop -- migrations run in order, and steps run in the order the assertions depend on. */
/**
 * Data licence invoicing against PostgreSQL (TASK-106j · `MON-3`; ADR-168).
 *
 * TASK-106j's acceptance, on the real tables, the real ledger, the real data
 * licensing services (the review source reading the real `reviews` table) and
 * a signature-verified webhook:
 *
 * - **invoice arithmetic** — an export owes its price once; a feed owes it for
 *   every month its term touches, whole, as each begins, and nothing after a
 *   termination; every invoice is one `data_licence` row on the
 *   `data_licence` stream; the CHECKs hold the arithmetic in the database;
 * - **decline → past_due** — a declined card fails the invoice and makes the
 *   licence `past_due`, which refuses every release until the invoice is paid
 *   by hand through the signed `payment_intent.succeeded` path;
 * - **idempotent charge** — two runs raise and charge once, two racing
 *   charges of one invoice reach Stripe once, a release asked for while the
 *   run raises the same period is one invoice, and money that arrives for an
 *   invoice already paid is refunded.
 *
 * Stripe is `FakeStripeGateway` with the **real** webhook signature check
 * (`partner-billing.integration.test.ts`'s reason: no Stripe test key). The
 * schema is built from **every** migration in `src/migrations` (P89's rule).
 * Each test makes its own business, dataset and licence, so nothing is reset
 * between tests (the ledger cannot be).
 */

import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { Stripe } from 'stripe';
import { DataSource, type MigrationInterface } from 'typeorm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  AdminDataLicenceInvoiceSchema,
  AdminDataLicenceSchema,
  configKey,
  DataLicenceInvoiceSchema,
  DataLicenceSchema,
  type ConfigKey,
  type DataLicenceOffer,
  type DomainEventEnvelope,
} from '@jeiger/contracts';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import type { DataRightsRegistry } from '../../src/infra/data-rights/data-rights.registry.js';
import type { DataRightsContributor } from '../../src/infra/data-rights/data-rights.types.js';
import { DataLicenceBilling1789011300000 } from '../../src/migrations/1789011300000-DataLicenceBilling.js';
import type { BusinessService } from '../../src/modules/business/listing/business.service.js';
import { DataLicenceBillingService } from '../../src/modules/commerce/data-licence-billing/data-licence-billing.service.js';
import { DataLicencePaymentAnnouncer } from '../../src/modules/commerce/data-licence-billing/data-licence-payment.announcer.js';
import { WebhookEventRow } from '../../src/modules/commerce/entities/commerce-ops.entity.js';
import { TransactionRow } from '../../src/modules/commerce/entities/transaction.entity.js';
import { LedgerService } from '../../src/modules/commerce/ledger/ledger.service.js';
import { LedgerStore } from '../../src/modules/commerce/ledger/ledger.store.js';
import { RefundService } from '../../src/modules/commerce/refunds/refund.service.js';
import { PaymentIntentWebhookHandler } from '../../src/modules/commerce/webhooks/handlers/payment-intent.handler.js';
import { WebhookDispatcherService } from '../../src/modules/commerce/webhooks/webhook-dispatcher.service.js';
import { WebhookLogStore } from '../../src/modules/commerce/webhooks/webhook-log.store.js';
import { ReviewDatasetSource } from '../../src/modules/content/reviews/review-dataset.source.js';
import { REVIEW_RATINGS_SOURCE } from '../../src/modules/content/reviews/review-dataset.source.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import type { ConfigStore } from '../../src/modules/config/config-store.service.js';
import { ConfigValueUnavailableError } from '../../src/modules/config/config-store.types.js';
import type { FlagsService } from '../../src/modules/flags/flags.service.js';
import { DataLicenceBillingStore } from '../../src/modules/monetization/data-licensing/billing/data-licence-billing.store.js';
import { DataLicenceInvoicesService } from '../../src/modules/monetization/data-licensing/billing/data-licence-invoices.service.js';
import { DataLicencePaymentListener } from '../../src/modules/monetization/data-licensing/billing/data-licence-payment.listener.js';
import { DataLicencesService } from '../../src/modules/monetization/data-licensing/data-licences.service.js';
import { DataLicensingDataRightsContributor } from '../../src/modules/monetization/data-licensing/data-licensing-data-rights.contributor.js';
import { DataLicensingStore } from '../../src/modules/monetization/data-licensing/data-licensing.store.js';
import { DataLicensingRejectedError } from '../../src/modules/monetization/data-licensing/data-licensing.types.js';
import { DataReleasesService } from '../../src/modules/monetization/data-licensing/data-releases.service.js';
import { DatasetSourceRegistry } from '../../src/modules/monetization/data-licensing/dataset-sources.registry.js';
import { DatasetsService } from '../../src/modules/monetization/data-licensing/datasets.service.js';
import { FeeScheduleRowEntity } from '../../src/modules/monetization/entities/fee-schedule.entity.js';
import { FeeResolverService } from '../../src/modules/monetization/fees/fee-resolver.service.js';
import { FeeStore } from '../../src/modules/monetization/fees/fee.store.js';
import {
  FakeStripeGateway,
  TEST_WEBHOOK_SECRET,
  signedStripeDelivery,
  stripeEvent,
} from '../modules/commerce/support/commerce-fakes.js';
import { FakeConfigStore } from '../modules/entitlement/support/fakes.js';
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
const ADMIN = randomUUID();
/** Holds a saved card. */
const PAYER = randomUUID();
/** Manages billing too, but has no saved card. */
const NO_CARD = randomUUID();

const OCT_1 = new Date('2026-10-01T00:00:00.000Z');
const OCT_10 = new Date('2026-10-10T00:40:00.000Z');
const NOV_1 = new Date('2026-11-01T00:40:00.000Z');
const DEC_1 = new Date('2026-12-01T00:40:00.000Z');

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

type Raw = Record<string, unknown>;

async function rejection(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (error instanceof DataLicensingRejectedError) return error.reason;
    throw error;
  }
  return 'accepted';
}

const offer = (overrides: Partial<DataLicenceOffer> = {}): DataLicenceOffer => ({
  delivery: 'export',
  cadence: null,
  startsAt: '2026-10-01T00:00:00.000Z',
  endsAt: '2027-10-01T00:00:00.000Z',
  priceMinor: 250_000,
  currency: 'CAD',
  terms: 'Internal market research only. No resale, no re-identification.',
  ...overrides,
});

describe('data licence invoicing against PostgreSQL', () => {
  let dataSource: DataSource;
  let stripe: FakeStripeGateway;
  let ledger: LedgerService;
  let store: DataLicensingStore;
  let billingStore: DataLicenceBillingStore;
  let datasets: DatasetsService;
  let licences: DataLicencesService;
  let releases: DataReleasesService;
  let invoices: DataLicenceInvoicesService;
  let dispatcher: WebhookDispatcherService;
  let listener: DataLicencePaymentListener;
  let contributor: DataRightsContributor;
  const published: DomainEventEnvelope[] = [];
  const savedCards = new Set<string>([PAYER]);
  const knownBusinesses = new Set<string>();

  /** Every key at its catalogued default; `k_min` is 2 so a release can be made. */
  const config = {
    async get(key: ConfigKey): Promise<unknown> {
      if (key === 'data_licensing.k_min') return 2;
      const fallback = configKey(key)?.default;
      if (fallback !== undefined) return fallback;
      throw new ConfigValueUnavailableError(key);
    },
  };

  /** A licensee business, with reviews enough for one released cell. */
  async function business(): Promise<string> {
    const id = randomUUID();
    knownBusinesses.add(id);
    return id;
  }

  /** A published dataset over the reviews source; each test its own key. */
  async function dataset(): Promise<string> {
    const created = await datasets.create(
      {
        key: `ratings-${randomUUID().slice(0, 8)}`,
        title: 'Review ratings by month',
        description: 'How many reviews of each rating were written each month.',
        source: REVIEW_RATINGS_SOURCE.key,
        dimensions: ['reviewed', 'rating'],
        measures: ['reviews'],
        k: 2,
      },
      ADMIN,
    );
    await datasets.transition(created.id, { action: 'publish' }, ADMIN);
    return created.id;
  }

  /** Requested and offered by FIRM's billing member; `accept` is the caller's. */
  async function offered(
    overrides: Partial<DataLicenceOffer> = {},
  ): Promise<{ businessId: string; licenceId: string }> {
    const businessId = await business();
    const datasetId = await dataset();
    const requested = await licences.request(
      businessId,
      {
        datasetId,
        purpose: 'Sizing the restaurant market by satisfaction.',
        delivery: overrides.delivery ?? 'export',
        cadence: overrides.cadence ?? null,
      },
      PAYER,
    );
    await licences.offer(requested.id, offer(overrides), ADMIN);
    return { businessId, licenceId: requested.id };
  }

  async function active(
    overrides: Partial<DataLicenceOffer> = {},
  ): Promise<{ businessId: string; licenceId: string }> {
    const made = await offered(overrides);
    await licences.accept(made.businessId, made.licenceId, PAYER, new Date('2026-09-20T00:00:00Z'));
    return made;
  }

  async function invoicesOf(licenceId: string): Promise<Raw[]> {
    return (await dataSource.query(
      `SELECT * FROM data_licence_invoices WHERE licence_id = $1 ORDER BY period`,
      [licenceId],
    )) as Raw[];
  }

  async function billingStatusOf(licenceId: string): Promise<string> {
    const [row] = (await dataSource.query(
      `SELECT billing_status FROM data_licences WHERE id = $1`,
      [licenceId],
    )) as Raw[];
    return String(row?.['billing_status']);
  }

  const intentsFor = (invoiceId: string): number =>
    stripe.calls.filter(
      (call) =>
        call.method === 'createPaymentIntent' &&
        (call.args as { metadata?: Record<string, string> }).metadata?.[
          'jeiger_data_licence_invoice'
        ] === invoiceId,
    ).length;

  async function deliver(transactionId: string, type: string): Promise<void> {
    const row = await ledger.findById(transactionId);
    const created = stripe.calls.find(
      (call) =>
        call.method === 'createPaymentIntent' &&
        (call.args as { metadata?: Record<string, string> }).metadata?.['jeiger_transaction_id'] ===
          transactionId,
    );
    const metadata = (created?.args as { metadata?: Record<string, string> } | undefined)?.metadata;
    const { body, signature } = signedStripeDelivery(
      stripeEvent(
        type,
        { id: row?.providerRef, metadata: metadata ?? {} },
        { id: `evt_${randomUUID()}` },
      ),
    );
    const verified = Stripe.webhooks.constructEvent(body, signature, TEST_WEBHOOK_SECRET);
    const before = published.length;
    await dispatcher.dispatch({
      id: verified.id,
      type: verified.type,
      payload: verified as unknown as Record<string, unknown>,
    });
    for (const envelope of published.slice(before)) {
      if (envelope.name === 'data_licence.payment.updated') await listener.onPayment(envelope);
    }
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
    // Three people rate one kind of thing 5: one released cell at k = 2.
    for (const author of [randomUUID(), randomUUID(), randomUUID()]) {
      await dataSource.query(
        `INSERT INTO reviews (entity_type, entity_id, user_id, rating, status, created_at)
         VALUES ('business', $1, $2, 5, 'published', '2026-09-15T10:00:00Z')`,
        [randomUUID(), author],
      );
      await dataSource.query(
        `INSERT INTO data_licensing_consents (user_id, granted) VALUES ($1, true)`,
        [author],
      );
    }

    stripe = new FakeStripeGateway();
    const fakeConfig = new FakeConfigStore();
    const fees = new FeeResolverService(
      new FeeStore(dataSource.getRepository(FeeScheduleRowEntity)),
      fakeConfig as unknown as ConfigStore,
    );
    const ledgerStore = new LedgerStore(dataSource.getRepository(TransactionRow), dataSource);
    ledger = attributedLedger(dataSource, ledgerStore, fees);
    const refunds = new RefundService(
      ledger,
      ledgerStore,
      fakeConfig as never,
      new AuditService(dataSource),
      stripe,
    );
    const billingMember = {
      assertNotFrozen: async () => undefined,
      ensureCustomer: async (userId: string) => `cus_${userId.slice(0, 8)}`,
      defaultMethodProviderId: async (userId: string) =>
        savedCards.has(userId) ? 'pm_saved' : null,
      providerIdFor: async (userId: string, methodId: string) =>
        savedCards.has(userId) ? `pm_${methodId.slice(0, 8)}` : null,
      profileFor: async () => ({ country: 'CA' }),
    };
    const port = new DataLicenceBillingService(billingMember as never, ledger, refunds, stripe);

    const flags = { isOn: async () => true } as unknown as FlagsService;
    const businesses = {
      async get(id: string) {
        if (!knownBusinesses.has(id)) throw new Error('No such business.');
        return { id, status: 'published', locationId: 'loc-ca' };
      },
      configContext: async () => ({ region: 'CA' }),
    } as unknown as BusinessService;
    const audit = new AuditService(dataSource);
    store = new DataLicensingStore(dataSource);
    billingStore = new DataLicenceBillingStore(dataSource);
    const registry = new DatasetSourceRegistry();
    new ReviewDatasetSource(dataSource, registry).onModuleInit();
    licences = new DataLicencesService(store, audit, flags, businesses, port);
    invoices = new DataLicenceInvoicesService(
      billingStore,
      store,
      businesses,
      { can: async (userId: string) => userId === PAYER || userId === NO_CARD } as never,
      port,
    );
    releases = new DataReleasesService(store, registry, config as never, flags, licences, invoices);
    datasets = new DatasetsService(store, registry, releases, audit);
    listener = new DataLicencePaymentListener(invoices);

    const contributors: DataRightsContributor[] = [];
    new DataLicensingDataRightsContributor(
      {
        register: (entry: DataRightsContributor) => contributors.push(entry),
      } as unknown as DataRightsRegistry,
      store,
      billingStore,
    ).onModuleInit();
    contributor = contributors[0]!;

    const events = {
      publish: async (event: Omit<DomainEventEnvelope, 'id' | 'occurredAt' | 'version'>) => {
        const envelope = {
          ...event,
          id: randomUUID(),
          version: 1,
          occurredAt: new Date().toISOString(),
        } as DomainEventEnvelope;
        published.push(envelope);
        return { envelope, streamId: '1-0' };
      },
    };
    const noop = { handle: async () => undefined };
    const quiet = { announce: async () => undefined };
    dispatcher = new WebhookDispatcherService(
      new WebhookLogStore(dataSource.getRepository(WebhookEventRow)),
      noop as never,
      noop as never,
      new PaymentIntentWebhookHandler(
        ledger,
        { fulfil: async () => false } as never,
        {} as never,
        {} as never,
        quiet as never,
        quiet as never,
        quiet as never,
        { fulfil: async () => null, isLifetimeSale: async () => false } as never,
        {
          fulfil: async () => false,
          reconcile: async () => 0,
          revokeAll: async () => 0,
          packForStoreProduct: async () => null,
        } as never,
        quiet as never,
        quiet as never,
        quiet as never,
        new DataLicencePaymentAnnouncer(events as never),
        { announce: async () => undefined } as never,
        { announce: async () => undefined } as never,
      ),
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

  it('goes down and up again', async () => {
    const runner = dataSource.createQueryRunner();
    try {
      // Refuses while the ledger holds a licence payment; this test runs first.
      await new DataLicenceBilling1789011300000().down(runner);
      const [column] = (await dataSource.query(
        `SELECT count(*)::int AS n FROM information_schema.columns
          WHERE table_name = 'data_licences' AND column_name IN ('billing_status', 'payer_user_id')`,
      )) as Raw[];
      expect(column?.['n']).toBe(0);
      await new DataLicenceBilling1789011300000().up(runner);
    } finally {
      await runner.release();
    }
  });

  it('refuses to accept a priced licence without a saved card, and makes the acceptor its payer', async () => {
    const made = await offered();
    expect(await rejection(licences.accept(made.businessId, made.licenceId, NO_CARD))).toBe(
      'no_payment_method',
    );
    expect((await licences.getForBusiness(made.businessId, made.licenceId)).status).toBe('offered');

    // A free one needs no card.
    const free = await offered({ priceMinor: 0 });
    await licences.accept(free.businessId, free.licenceId, NO_CARD);

    const accepted = await licences.accept(made.businessId, made.licenceId, PAYER);
    expect(DataLicenceSchema.parse(accepted)).toMatchObject({
      status: 'active',
      billingStatus: 'current',
    });
    const admin = AdminDataLicenceSchema.parse(await licences.get(made.licenceId));
    expect(admin).toMatchObject({ payerUserId: PAYER, acceptedBy: PAYER });
  });

  it('invoices an export once, as its term begins, as one data_licence row', async () => {
    const { businessId, licenceId } = await active();

    // Before the term nothing is owed.
    await invoices.run(new Date('2026-09-30T23:00:00.000Z'));
    expect(await invoicesOf(licenceId)).toEqual([]);

    const first = await invoices.run(OCT_1);
    expect(first).toMatchObject({ failed: 0 });
    const [invoice, ...more] = await invoicesOf(licenceId);
    expect(more).toEqual([]);
    expect(invoice).toMatchObject({
      period: 'export',
      currency: 'CAD',
      price_minor: '250000',
      amount_minor: '250000',
      status: 'paid',
      attempts: 1,
      payer_user_id: PAYER,
      business_id: businessId,
    });
    const transaction = await ledger.findById(String(invoice?.['transaction_id']));
    expect(transaction).toMatchObject({
      type: 'data_licence',
      stream: 'data_licence',
      amount: 250_000,
      feeAmount: 250_000,
      status: 'succeeded',
      payerId: PAYER,
    });
    const [stored] = (await dataSource.query(`SELECT metadata FROM transactions WHERE id = $1`, [
      invoice?.['transaction_id'],
    ])) as Raw[];
    expect(stored?.['metadata']).toMatchObject({
      data_licence_invoice: invoice?.['id'],
      licence_id: licenceId,
      period: 'export',
    });

    // Later runs, however late, owe nothing more.
    expect(await invoices.run(NOV_1)).toMatchObject({ raised: 0, charged: 0 });
    expect(await invoices.run(new Date('2028-01-01T00:00:00Z'))).toMatchObject({ raised: 0 });
    expect(intentsFor(String(invoice?.['id']))).toBe(1);

    // The licensee reads it; another business sees none of it.
    const listed = await invoices.listForLicence(businessId, licenceId, { after: null, limit: 10 });
    expect(listed.items.map((item) => DataLicenceInvoiceSchema.parse(item).status)).toEqual([
      'paid',
    ]);
    const other = await business();
    expect(
      await rejection(invoices.listForLicence(other, licenceId, { after: null, limit: 10 })),
    ).toBe('not_found');
    expect(
      await rejection(invoices.getForBusiness(other, licenceId, String(invoice?.['id']))),
    ).toBe('not_found');
    expect(
      AdminDataLicenceInvoiceSchema.parse(await invoices.get(String(invoice?.['id']))),
    ).toMatchObject({ payerUserId: PAYER, transactionId: invoice?.['transaction_id'] });

    // Paid: the release is made.
    const release = await releases.deliver(businessId, licenceId, PAYER, OCT_10);
    expect(release.period).toBe('export');
  });

  it('invoices a feed for every month its term touches, whole, and nothing after a termination', async () => {
    const { businessId, licenceId } = await active({
      delivery: 'feed',
      cadence: 'monthly',
      startsAt: '2026-10-20T00:00:00.000Z',
      priceMinor: 40_000,
    });
    await invoices.run(new Date('2026-10-20T00:40:00.000Z'));
    await invoices.run(NOV_1);
    // Two runs in one month bill November once.
    await invoices.run(new Date('2026-11-15T00:40:00.000Z'));
    expect(
      (await invoicesOf(licenceId)).map((row) => [
        row['period'],
        row['amount_minor'],
        row['status'],
      ]),
    ).toEqual([
      ['2026-10', '40000', 'paid'],
      ['2026-11', '40000', 'paid'],
    ]);

    // A release asked for in a month the run has not reached raises and charges it itself.
    const december = await releases.deliver(
      businessId,
      licenceId,
      PAYER,
      new Date('2026-12-01T00:05:00Z'),
    );
    expect(december.period).toBe('2026-12');
    expect((await invoicesOf(licenceId)).map((row) => row['period'])).toEqual([
      '2026-10',
      '2026-11',
      '2026-12',
    ]);
    // …and the run that follows raises nothing more.
    expect(await invoices.run(DEC_1)).toMatchObject({ raised: 0 });

    // Terminated mid-December: January and after owe nothing.
    await licences.terminate(licenceId, 'The licensee asked to stop.', ADMIN);
    await invoices.run(new Date('2027-02-01T00:40:00Z'));
    expect(await invoicesOf(licenceId)).toHaveLength(3);
    const charged = (await dataSource.query(
      `SELECT sum(amount)::int AS total FROM transactions t
         JOIN data_licence_invoices i ON i.transaction_id = t.id
        WHERE i.licence_id = $1 AND t.status = 'succeeded'`,
      [licenceId],
    )) as Raw[];
    expect(charged[0]?.['total']).toBe(120_000);
  });

  it('a free licence is invoiced nothing_due, never charged, and delivers', async () => {
    const made = await offered({ priceMinor: 0 });
    await licences.accept(made.businessId, made.licenceId, NO_CARD);
    const release = await releases.deliver(made.businessId, made.licenceId, NO_CARD, OCT_10);
    expect(release.period).toBe('export');
    const [invoice] = await invoicesOf(made.licenceId);
    expect(invoice).toMatchObject({ status: 'nothing_due', amount_minor: '0', attempts: 0 });
    expect(intentsFor(String(invoice?.['id']))).toBe(0);
  });

  it('makes a declined licence past due — no release — until it is paid by hand', async () => {
    const { businessId, licenceId } = await active({ delivery: 'feed', cadence: 'monthly' });
    stripe.declineNextWith('card_declined');
    await invoices.run(OCT_1);
    const [failed] = await invoicesOf(licenceId);
    expect(failed).toMatchObject({ status: 'failed', last_error: 'card_declined', attempts: 1 });
    expect(await billingStatusOf(licenceId)).toBe('past_due');
    expect((await licences.getForBusiness(businessId, licenceId)).billingStatus).toBe('past_due');

    // Delivery stops — this period and the next.
    expect(await rejection(releases.deliver(businessId, licenceId, PAYER, OCT_10))).toBe(
      'past_due',
    );
    expect(await rejection(releases.deliver(businessId, licenceId, PAYER, NOV_1))).toBe('past_due');
    expect(
      (await dataSource.query(`SELECT * FROM data_releases WHERE licence_id = $1`, [licenceId]))
        .length,
    ).toBe(0);
    // The licence itself is untouched: still active, nothing an administrator must undo.
    expect((await licences.getForBusiness(businessId, licenceId)).status).toBe('active');

    // Nothing re-charges it on its own.
    await invoices.run(new Date('2026-10-02T00:40:00.000Z'));
    expect((await invoicesOf(licenceId))[0]).toMatchObject({ status: 'failed', attempts: 1 });

    // Only a failed invoice is paid by hand, and only by its own business.
    const paidOne = await active();
    await invoices.run(OCT_1);
    const [paid] = await invoicesOf(paidOne.licenceId);
    expect(
      await rejection(
        invoices.payByHand(
          paidOne.businessId,
          paidOne.licenceId,
          String(paid?.['id']),
          PAYER,
          undefined,
        ),
      ),
    ).toBe('not_payable');
    expect(
      await rejection(
        invoices.payByHand(paidOne.businessId, licenceId, String(failed?.['id']), PAYER, undefined),
      ),
    ).toBe('not_found');

    // Paid by hand, on-session; the signed webhook settles it and delivery resumes.
    const attempt = await invoices.payByHand(
      businessId,
      licenceId,
      String(failed?.['id']),
      PAYER,
      undefined,
    );
    expect(attempt.clientSecret).toMatch(/_secret_test$/u);
    expect((await invoicesOf(licenceId))[0]).toMatchObject({ status: 'failed', attempts: 2 });
    await deliver(attempt.transactionId, 'payment_intent.succeeded');
    expect((await invoicesOf(licenceId))[0]).toMatchObject({
      status: 'paid',
      transaction_id: attempt.transactionId,
      attempts: 2,
    });
    expect(await billingStatusOf(licenceId)).toBe('current');
    const release = await releases.deliver(businessId, licenceId, PAYER, OCT_10);
    expect(release.period).toBe('2026-10');
  });

  it('fails an invoice nobody pays for, and a member with a card takes the bill over', async () => {
    const { businessId, licenceId } = await active({ delivery: 'feed', cadence: 'monthly' });
    // Erasure detaches the payer from the licence.
    const outcome = await contributor.erase(PAYER);
    expect(outcome.retained).toMatchObject({ 'data_licences.payer_user_id': expect.any(Number) });
    await invoices.run(OCT_1);
    expect((await invoicesOf(licenceId))[0]).toMatchObject({
      status: 'failed',
      last_error: 'no_billing_member',
      payer_user_id: null,
    });
    expect(await billingStatusOf(licenceId)).toBe('past_due');

    // Taking over needs billing and a card.
    expect(await rejection(invoices.takeOverPayer(businessId, licenceId, NO_CARD))).toBe(
      'no_payment_method',
    );
    expect(await rejection(invoices.takeOverPayer(businessId, licenceId, randomUUID()))).toBe(
      'invalid_transition',
    );
    await invoices.takeOverPayer(businessId, licenceId, PAYER);
    expect(AdminDataLicenceSchema.parse(await licences.get(licenceId)).payerUserId).toBe(PAYER);
    // The failed invoice keeps its payer (none); November's is charged to the new one.
    await invoices.run(NOV_1);
    expect(
      (await invoicesOf(licenceId)).map((row) => [
        row['period'],
        row['status'],
        row['payer_user_id'],
      ]),
    ).toEqual([
      ['2026-10', 'failed', null],
      ['2026-11', 'paid', PAYER],
    ]);
    // Still past due: October is unpaid.
    expect(await billingStatusOf(licenceId)).toBe('past_due');
  });

  it('charges an invoice once when two runs race for it, and refunds a second payment', async () => {
    const { businessId, licenceId } = await active();
    stripe.declineNextWith('card_declined');
    const [raised] = await invoices.raise(licenceId, OCT_1);
    if (raised === undefined) throw new Error('nothing raised');
    // Raising again is nothing: one invoice per licence and period.
    expect(await invoices.raise(licenceId, OCT_10)).toEqual([]);

    // Two runs read the same pending invoice and both try to charge it.
    const outcomes = await Promise.all([invoices.charge(raised), invoices.charge(raised)]);
    expect(outcomes.filter((outcome) => outcome !== null)).toHaveLength(1);
    expect(intentsFor(raised.id)).toBe(1);
    expect((await invoicesOf(licenceId))[0]).toMatchObject({ status: 'failed', attempts: 1 });

    // Two tabs: two on-session attempts opened while it was failed, both confirmed.
    const first = await invoices.payByHand(businessId, licenceId, raised.id, PAYER, undefined);
    const second = await invoices.payByHand(businessId, licenceId, raised.id, PAYER, undefined);
    await deliver(first.transactionId, 'payment_intent.succeeded');
    await deliver(second.transactionId, 'payment_intent.succeeded');
    // A redelivery changes nothing.
    await listener.onPayment({
      id: randomUUID(),
      version: 1,
      name: 'data_licence.payment.updated',
      occurredAt: new Date().toISOString(),
      actor: { type: 'system' },
      subject: { type: 'transaction', id: first.transactionId },
      payload: { transactionId: first.transactionId, status: 'succeeded', reference: raised.id },
    } as DomainEventEnvelope);
    expect((await invoicesOf(licenceId))[0]).toMatchObject({
      status: 'paid',
      transaction_id: first.transactionId,
    });
    const refunded = (await dataSource.query(
      `SELECT count(*)::int AS n FROM transactions WHERE type = 'refund' AND parent_transaction_id = $1`,
      [second.transactionId],
    )) as Raw[];
    expect(refunded[0]?.['n']).toBe(1);
    expect(stripe.calls.filter((call) => call.method === 'refund').length).toBeGreaterThan(0);
  });

  it('raises one invoice when five releases are asked for at once', async () => {
    const { businessId, licenceId } = await active({ delivery: 'feed', cadence: 'monthly' });
    const outcomes = await Promise.allSettled(
      Array.from({ length: 5 }, () => releases.deliver(businessId, licenceId, PAYER, OCT_10)),
    );
    const [invoice, ...more] = await invoicesOf(licenceId);
    expect(more).toEqual([]);
    expect(intentsFor(String(invoice?.['id']))).toBe(1);
    // The ask that charged it delivers; one that met the charge in flight is told to wait.
    const reasons = outcomes.map((outcome) =>
      outcome.status === 'fulfilled'
        ? 'delivered'
        : outcome.reason instanceof DataLicensingRejectedError
          ? outcome.reason.reason
          : String(outcome.reason),
    );
    expect(reasons).toContain('delivered');
    for (const reason of reasons) expect(['delivered', 'payment_pending']).toContain(reason);
  });

  it('reconciles a charge whose webhook never came', async () => {
    const { licenceId } = await active();
    const [raised] = await invoices.raise(licenceId, OCT_1);
    if (raised === undefined) throw new Error('nothing raised');
    // A charge Stripe is still processing: the intent is created, the row stays pending.
    const create = stripe.createPaymentIntent.bind(stripe);
    stripe.createPaymentIntent = async (args) => ({
      ...(await create(args)),
      status: 'processing',
    });
    try {
      await invoices.charge(raised);
    } finally {
      stripe.createPaymentIntent = create;
    }
    const [pending] = await invoicesOf(licenceId);
    expect(pending).toMatchObject({ status: 'pending', attempts: 1 });
    // Stripe settles it; the envelope is lost; the ledger says so.
    await ledger.advance(String(pending?.['transaction_id']), 'succeeded');
    expect(await invoices.run(OCT_10)).toMatchObject({ reconciled: 1 });
    expect((await invoicesOf(licenceId))[0]).toMatchObject({ status: 'paid' });
  });

  it('holds the arithmetic and the one-per-period rule in the database', async () => {
    const { businessId, licenceId } = await active();
    const insert = (period: string, price: number, amount: number, status: string) =>
      dataSource.query(
        `INSERT INTO data_licence_invoices
           (licence_id, business_id, period, currency, price_minor, amount_minor, status)
         VALUES ($1, $2, $3, 'CAD', $4, $5, $6)`,
        [licenceId, businessId, period, price, amount, status],
      );
    await expect(insert('2026-10', 1_000, 900, 'pending')).rejects.toThrow(
      /data_licence_invoices_arithmetic_check/u,
    );
    await expect(insert('2026-10', 1_000, 1_000, 'nothing_due')).rejects.toThrow(
      /data_licence_invoices_nothing_due_check/u,
    );
    await expect(insert('2026-10', 0, 0, 'pending')).rejects.toThrow(
      /data_licence_invoices_nothing_due_check/u,
    );
    await expect(insert('2026-13', 1_000, 1_000, 'pending')).rejects.toThrow(/check/u);
    await insert('2026-10', 1_000, 1_000, 'pending');
    await expect(insert('2026-10', 1_000, 1_000, 'pending')).rejects.toThrow(
      /data_licence_invoices_period_unique/u,
    );
    await expect(
      dataSource.query(`UPDATE data_licences SET billing_status = 'late' WHERE id = $1`, [
        licenceId,
      ]),
    ).rejects.toThrow(/data_licences_billing_status_check/u);
    // Clear the hand-written pending row so later runs do not charge it.
    await dataSource.query(`DELETE FROM data_licence_invoices WHERE licence_id = $1`, [licenceId]);
  });

  it('exports the invoices an account was charged for', async () => {
    const payer = randomUUID();
    savedCards.add(payer);
    const made = await offered();
    await licences.accept(made.businessId, made.licenceId, payer);
    await invoices.run(OCT_1);
    const exported = (await contributor.exportFor(payer)) as Record<string, unknown>;
    expect(exported['dataLicenceInvoicesCharged']).toEqual([
      expect.objectContaining({ licenceId: made.licenceId, period: 'export', status: 'paid' }),
    ]);
  });
});
