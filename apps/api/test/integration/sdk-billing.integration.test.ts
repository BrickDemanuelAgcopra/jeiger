/* oxlint-disable no-await-in-loop -- migrations run in order, and steps run in the order the assertions depend on. */
/**
 * SDK billing against PostgreSQL (TASK-107d · `MON-4`; ADR-173).
 *
 * TASK-107d's acceptance, on the real tables, the real ledger, the real fee
 * resolver, the real engine gateway resolver and a signature-verified webhook:
 *
 * - **invoice arithmetic** — a licence owes an invoice for every ended month
 *   of its billable span once its usage is final, priced by the `sdk_licence`
 *   row keyed on its partner on the month's metered calls; a rev-share
 *   statement is the `sdk_rev_share` row on the declared gross, capped at it;
 *   every bill is one `sdk_licence` ledger row naming the partner; the CHECKs
 *   hold the arithmetic in the database;
 * - **idempotent charge** — racing runs raise and charge a month once, racing
 *   charges reach Stripe once, a lost webhook is reconciled, and money that
 *   arrives for a bill already paid is refunded;
 * - **decline suspends the keys** — a declined card fails the bill and makes
 *   the licence `past_due`, and the gateway refuses its key (`past_due`) until
 *   the bill is paid by hand through the signed `payment_intent.succeeded`.
 *
 * Stripe is `FakeStripeGateway` with the **real** webhook signature check (no
 * Stripe test key). The schema is every migration in `src/migrations` (P89's
 * rule). Each test makes its own partner, business and licence, and charges
 * its own bills (`raise` + `charge`) wherever a shared run could consume
 * another test's decline.
 */

import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { Stripe } from 'stripe';
import { DataSource, type MigrationInterface } from 'typeorm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  AdminSdkInvoiceSchema,
  SdkInvoiceSchema,
  type DomainEventEnvelope,
} from '@jeiger/contracts';

import { mintPrefixedSecret } from '../../src/common/bearer-token.js';
import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import type { DataRightsRegistry } from '../../src/infra/data-rights/data-rights.registry.js';
import type { DataRightsContributor } from '../../src/infra/data-rights/data-rights.types.js';
import { SdkBilling1789011900000 } from '../../src/migrations/1789011900000-SdkBilling.js';
import type { BusinessService } from '../../src/modules/business/listing/business.service.js';
import { WebhookEventRow } from '../../src/modules/commerce/entities/commerce-ops.entity.js';
import { TransactionRow } from '../../src/modules/commerce/entities/transaction.entity.js';
import { LedgerService } from '../../src/modules/commerce/ledger/ledger.service.js';
import { LedgerStore } from '../../src/modules/commerce/ledger/ledger.store.js';
import { RefundService } from '../../src/modules/commerce/refunds/refund.service.js';
import { SdkBillingService } from '../../src/modules/commerce/sdk-billing/sdk-billing.service.js';
import { SdkPaymentAnnouncer } from '../../src/modules/commerce/sdk-billing/sdk-payment.announcer.js';
import { PaymentIntentWebhookHandler } from '../../src/modules/commerce/webhooks/handlers/payment-intent.handler.js';
import { WebhookDispatcherService } from '../../src/modules/commerce/webhooks/webhook-dispatcher.service.js';
import { WebhookLogStore } from '../../src/modules/commerce/webhooks/webhook-log.store.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import type { ConfigStore } from '../../src/modules/config/config-store.service.js';
import type { FlagsService } from '../../src/modules/flags/flags.service.js';
import type {
  SdkLicensee,
  SdkLicenseesPort,
} from '../../src/modules/monetization/affiliates/sdk-licensees.port.js';
import { FeeScheduleRowEntity } from '../../src/modules/monetization/entities/fee-schedule.entity.js';
import { FeeResolverService } from '../../src/modules/monetization/fees/fee-resolver.service.js';
import { FeeStore } from '../../src/modules/monetization/fees/fee.store.js';
import { SdkBillingStore } from '../../src/modules/monetization/sdk/billing/sdk-billing.store.js';
import { SdkInvoicesService } from '../../src/modules/monetization/sdk/billing/sdk-invoices.service.js';
import { SdkPaymentListener } from '../../src/modules/monetization/sdk/billing/sdk-payment.listener.js';
import { SdkCallerResolver } from '../../src/modules/monetization/sdk/gateway/sdk-caller.resolver.js';
import { SdkDataRightsContributor } from '../../src/modules/monetization/sdk/sdk-data-rights.contributor.js';
import { SdkLicencesService } from '../../src/modules/monetization/sdk/sdk-licences.service.js';
import { SdkStore } from '../../src/modules/monetization/sdk/sdk.store.js';
import { SdkGatewayError, SdkRejectedError } from '../../src/modules/monetization/sdk/sdk.types.js';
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
/** Manages billing and holds a saved card. */
const PAYER = randomUUID();
/** Manages billing too, but has no saved card. */
const NO_CARD = randomUUID();

const OCT_1 = new Date('2026-10-01T00:25:00.000Z');
const OCT_8 = new Date('2026-10-08T12:00:00.000Z');
const NOV_1 = new Date('2026-11-01T00:25:00.000Z');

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
    if (error instanceof SdkRejectedError || error instanceof SdkGatewayError) return error.reason;
    throw error;
  }
  return 'accepted';
}

class FakeLicensees implements SdkLicenseesPort {
  readonly partners = new Map<string, SdkLicensee>();

  add(): SdkLicensee {
    const row: SdkLicensee = {
      partnerId: randomUUID(),
      name: 'Arcade Co',
      kind: 'integration',
      state: 'active',
      businessId: randomUUID(),
    };
    this.partners.set(row.partnerId, row);
    return row;
  }

  async partner(partnerId: string): Promise<SdkLicensee | null> {
    return this.partners.get(partnerId) ?? null;
  }

  async partnerOfBusiness(businessId: string): Promise<SdkLicensee | null> {
    return [...this.partners.values()].find((p) => p.businessId === businessId) ?? null;
  }
}

interface Made {
  readonly licenceId: string;
  readonly partnerId: string;
  readonly businessId: string;
}

describe('SDK billing against PostgreSQL', () => {
  let dataSource: DataSource;
  let stripe: FakeStripeGateway;
  let ledger: LedgerService;
  let sdkStore: SdkStore;
  let billingStore: SdkBillingStore;
  let invoices: SdkInvoicesService;
  let licences: SdkLicencesService;
  let resolver: SdkCallerResolver;
  let dispatcher: WebhookDispatcherService;
  let listener: SdkPaymentListener;
  let contributor: DataRightsContributor;
  const licensees = new FakeLicensees();
  const published: DomainEventEnvelope[] = [];
  const savedCards = new Set<string>([PAYER]);

  /** A licence inserted as it stands, its partner a business with the payer chosen. */
  async function licence(
    options: {
      readonly startsOn?: string;
      readonly endsOn?: string | null;
      readonly state?: 'draft' | 'active' | 'suspended' | 'ended';
      readonly activatedAt?: string | null;
      readonly endedAt?: string | null;
      readonly payer?: string | null;
    } = {},
  ): Promise<Made> {
    const partner = licensees.add();
    const state = options.state ?? 'active';
    const [row] = (await dataSource.query(
      `INSERT INTO sdk_licences
         (partner_id, name, engines, rate_limit_per_minute, starts_on, ends_on, state,
          state_reason, payer_user_id, activated_at, ended_at)
       VALUES ($1, 'Arcade', ARRAY['rps', 'reviews'], 100, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id`,
      [
        partner.partnerId,
        options.startsOn ?? '2026-08-01',
        options.endsOn ?? null,
        state,
        state === 'suspended' || state === 'ended' ? 'because' : null,
        options.payer === undefined ? PAYER : options.payer,
        options.activatedAt === undefined ? '2026-08-10T09:00:00Z' : options.activatedAt,
        options.endedAt ?? null,
      ],
    )) as Raw[];
    return {
      licenceId: String(row?.['id']),
      partnerId: partner.partnerId,
      businessId: String(partner.businessId),
    };
  }

  /** A month of usage as the rollup leaves it: daily rows and the month per engine. */
  async function usage(
    licenceId: string,
    month: string,
    calls: Partial<Record<'rps' | 'reviews', number>>,
    status: 'open' | 'closed' = 'closed',
  ): Promise<void> {
    for (const [engine, count] of Object.entries(calls)) {
      await dataSource.query(
        `INSERT INTO sdk_usage_daily (licence_id, day, engine, calls) VALUES ($1, $2, $3, $4)`,
        [licenceId, `${month}-15`, engine, count],
      );
      await dataSource.query(
        `INSERT INTO sdk_usage_monthly (licence_id, month, engine, calls, status, computed_at, closed_at)
         VALUES ($1, $2, $3, $4, $5, now(), $6)`,
        [licenceId, month, engine, count, status, status === 'closed' ? new Date() : null],
      );
    }
  }

  /** A `fee_schedule` row; keyed on the partner unless `partnerId` is null. */
  async function price(
    stream: 'sdk_licence' | 'sdk_rev_share',
    partnerId: string | null,
    row: { feeType: 'pct' | 'fixed'; value: number; min?: number; currency?: string },
  ): Promise<string> {
    const [inserted] = (await dataSource.query(
      `INSERT INTO fee_schedule (stream, region, partner_id, effective_date, fee_type, value, min, currency)
       VALUES ($1, NULL, $2, '2026-01-01', $3, $4, $5, $6) RETURNING id`,
      [stream, partnerId, row.feeType, row.value, row.min ?? null, row.currency ?? 'CAD'],
    )) as Raw[];
    return String(inserted?.['id']);
  }

  async function billsOf(licenceId: string): Promise<Raw[]> {
    return (await dataSource.query(
      `SELECT * FROM sdk_invoices WHERE licence_id = $1 ORDER BY month, kind`,
      [licenceId],
    )) as Raw[];
  }

  async function billingStatusOf(licenceId: string): Promise<string> {
    const [row] = (await dataSource.query(`SELECT billing_status FROM sdk_licences WHERE id = $1`, [
      licenceId,
    ])) as Raw[];
    return String(row?.['billing_status']);
  }

  const intentsFor = (invoiceId: string): number =>
    stripe.calls.filter(
      (call) =>
        call.method === 'createPaymentIntent' &&
        (call.args as { metadata?: Record<string, string> }).metadata?.['jeiger_sdk_invoice'] ===
          invoiceId,
    ).length;

  /** A key for the licence, inserted as `SdkKeysService` would leave it. */
  async function keyFor(licenceId: string): Promise<string> {
    const minted = mintPrefixedSecret('jsk_');
    await dataSource.query(
      `INSERT INTO sdk_keys (licence_id, name, key_hash, prefix) VALUES ($1, 'server', $2, $3)`,
      [licenceId, minted.hash, minted.token.slice(0, 12)],
    );
    return minted.token;
  }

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
      if (envelope.name === 'sdk.payment.updated') await listener.onPayment(envelope);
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
    const port = new SdkBillingService(billingMember as never, ledger, refunds, stripe);
    const businesses = {
      get: async (id: string) => ({ id, status: 'published', locationId: 'loc-ca' }),
      configContext: async () => ({ region: 'CA' }),
    } as unknown as BusinessService;
    const flags = { isOn: async () => true } as unknown as FlagsService;

    sdkStore = new SdkStore(dataSource);
    billingStore = new SdkBillingStore(dataSource);
    invoices = new SdkInvoicesService(
      billingStore,
      sdkStore,
      businesses,
      { can: async (userId: string) => userId === PAYER || userId === NO_CARD } as never,
      licensees,
      fees,
      port,
    );
    licences = new SdkLicencesService(sdkStore, new AuditService(dataSource), flags, licensees);
    const redis = { get: async () => null, set: async () => 'OK' };
    resolver = new SdkCallerResolver(sdkStore, flags, redis as never, licensees);
    listener = new SdkPaymentListener(invoices);

    const contributors: DataRightsContributor[] = [];
    new SdkDataRightsContributor(
      {
        register: (entry: DataRightsContributor) => contributors.push(entry),
      } as unknown as DataRightsRegistry,
      sdkStore,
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
        quiet as never,
        new SdkPaymentAnnouncer(events as never),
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

  it('goes down and up again, and refuses down past a fee row', async () => {
    const runner = dataSource.createQueryRunner();
    try {
      await new SdkBilling1789011900000().down(runner);
      const [columns] = (await dataSource.query(
        `SELECT count(*)::int AS n FROM information_schema.columns
          WHERE table_name = 'sdk_licences'
            AND column_name IN ('billing_status', 'payer_user_id', 'activated_at', 'ended_at')`,
      )) as Raw[];
      expect(columns?.['n']).toBe(0);
      await expect(
        dataSource.query(
          `INSERT INTO fee_schedule (stream, effective_date, fee_type, value, currency)
           VALUES ('sdk_licence', '2026-01-01', 'fixed', 100, 'CAD')`,
        ),
      ).rejects.toThrow(/fee_schedule_stream_check/u);
      await new SdkBilling1789011900000().up(runner);
      const id = await price('sdk_licence', randomUUID(), { feeType: 'fixed', value: 1 });
      await expect(new SdkBilling1789011900000().down(runner)).rejects.toThrow(
        /fee or ledger rows exist/u,
      );
      await dataSource.query(`DELETE FROM fee_schedule WHERE id = $1`, [id]);
    } finally {
      await runner.release();
    }
  });

  it('stamps the first activation and the end on the licence, and a reinstatement moves neither', async () => {
    const made = await licence({ state: 'draft', activatedAt: null });
    await licences.transition(made.licenceId, { action: 'activate', reason: null }, ADMIN);
    const activated = await sdkStore.licence(made.licenceId);
    expect(activated?.activatedAt).toBeInstanceOf(Date);
    await licences.transition(made.licenceId, { action: 'suspend', reason: 'review' }, ADMIN);
    await licences.transition(made.licenceId, { action: 'reinstate', reason: null }, ADMIN);
    expect((await sdkStore.licence(made.licenceId))?.activatedAt).toEqual(activated?.activatedAt);
    await licences.transition(made.licenceId, { action: 'end', reason: 'over' }, ADMIN);
    const ended = await sdkStore.licence(made.licenceId);
    expect(ended).toMatchObject({ state: 'ended', billingStatus: 'current' });
    expect(ended?.endedAt).toBeInstanceOf(Date);
    // An active licence must have been activated; only an ended one has an end.
    await expect(
      dataSource.query(`UPDATE sdk_licences SET activated_at = NULL WHERE id = $1`, [
        (await licence()).licenceId,
      ]),
    ).rejects.toThrow(/sdk_licences_activated_check/u);
    await expect(
      dataSource.query(`UPDATE sdk_licences SET ended_at = now() WHERE id = $1`, [
        (await licence()).licenceId,
      ]),
    ).rejects.toThrow(/sdk_licences_ended_check/u);
  });

  it('invoices each ended month on its metered calls, priced by the partner’s row, as one sdk_licence row', async () => {
    const made = await licence();
    // 2 000 bps a call — 0.2 minor units, $2 a thousand — with a 5 000 monthly minimum.
    const rowId = await price('sdk_licence', made.partnerId, {
      feeType: 'pct',
      value: 2_000,
      min: 5_000,
    });
    // Another partner's row and a dearer global row do not apply: the partner's ranks first.
    await price('sdk_licence', randomUUID(), { feeType: 'fixed', value: 999_999 });
    await usage(made.licenceId, '2026-08', { rps: 40_000, reviews: 10_000 });
    await usage(made.licenceId, '2026-09', { rps: 1_000 });

    // August only while September is in progress; the month in progress is never owed.
    expect(
      await invoices.raise(made.licenceId, '2026-08', new Date('2026-09-15T00:00:00Z')),
    ).not.toBeNull();
    expect(await invoices.raise(made.licenceId, '2026-09', new Date('2026-09-15T00:00:00Z'))).toBe(
      null,
    );
    expect(await invoices.raise(made.licenceId, '2026-09', OCT_1)).not.toBeNull();
    expect(await invoices.raise(made.licenceId, '2026-09', OCT_1)).toBeNull();

    const [august, september] = await billsOf(made.licenceId);
    expect(august).toMatchObject({
      kind: 'licence',
      base: '50000',
      amount_minor: '10000',
      currency: 'CAD',
      fee_schedule_id: rowId,
      status: 'pending',
      payer_user_id: PAYER,
      partner_id: made.partnerId,
      business_id: made.businessId,
    });
    // 1 000 calls price 200, below the monthly minimum.
    expect(september).toMatchObject({ base: '1000', amount_minor: '5000', status: 'pending' });

    const charged = await invoices.charge((await billingStore.invoice(String(august?.['id'])))!);
    expect(charged?.status).toBe('succeeded');
    const [paid] = await billsOf(made.licenceId);
    expect(paid).toMatchObject({ status: 'paid', attempts: 1 });
    const transaction = await ledger.findById(String(paid?.['transaction_id']));
    expect(transaction).toMatchObject({
      type: 'sdk_licence',
      stream: 'sdk_licence',
      amount: 10_000,
      feeAmount: 10_000,
      currency: 'CAD',
      status: 'succeeded',
      payerId: PAYER,
      feeScheduleId: rowId,
      partnerId: made.partnerId,
    });
    const [stored] = (await dataSource.query(`SELECT metadata FROM transactions WHERE id = $1`, [
      paid?.['transaction_id'],
    ])) as Raw[];
    expect(stored?.['metadata']).toMatchObject({
      sdk_invoice: paid?.['id'],
      licence_id: made.licenceId,
      month: '2026-08',
      kind: 'licence',
    });

    // The licensee reads its bills; another business sees none of them; the console sees all.
    const listed = await invoices.listForLicence(made.businessId, made.licenceId, {
      after: null,
      limit: 10,
    });
    expect(listed.items.map((item) => SdkInvoiceSchema.parse(item).month)).toEqual([
      '2026-09',
      '2026-08',
    ]);
    expect(
      await rejection(invoices.getForBusiness(randomUUID(), made.licenceId, String(paid?.['id']))),
    ).toBe('not_found');
    expect(AdminSdkInvoiceSchema.parse(await invoices.get(String(paid?.['id'])))).toMatchObject({
      partnerId: made.partnerId,
      feeScheduleId: rowId,
      transactionId: paid?.['transaction_id'],
    });
    await invoices.charge((await billingStore.invoice(String(september?.['id'])))!);
  });

  it('waits for the month’s usage to be final, and bills a month with no calls', async () => {
    const made = await licence();
    await price('sdk_licence', made.partnerId, { feeType: 'fixed', value: 30_000 });
    // August's rollup has not closed it; September has daily rows the rollup never saw.
    await usage(made.licenceId, '2026-08', { rps: 10 }, 'open');
    await dataSource.query(
      `INSERT INTO sdk_usage_daily (licence_id, day, engine, calls) VALUES ($1, '2026-09-03', 'rps', 7)`,
      [made.licenceId],
    );
    expect(await invoices.raise(made.licenceId, '2026-08', OCT_1)).toBeNull();
    expect(await invoices.raise(made.licenceId, '2026-09', OCT_1)).toBeNull();
    const due = await billingStore.billableMonths(OCT_1, 10_000);
    expect(due.filter((row) => row.licenceId === made.licenceId)).toEqual([]);

    // A month with no calls at all is final, and a flat fee is owed for it.
    const quiet = await licence();
    await price('sdk_licence', quiet.partnerId, { feeType: 'fixed', value: 30_000 });
    const owed = (await billingStore.billableMonths(OCT_1, 10_000)).filter(
      (row) => row.licenceId === quiet.licenceId,
    );
    expect(owed.map((row) => row.month)).toEqual(['2026-08', '2026-09']);
    const raised = await invoices.raise(quiet.licenceId, '2026-09', OCT_1);
    expect(raised).toMatchObject({ base: 0, amountMinor: 30_000, status: 'pending' });
    await invoices.charge(raised!);
    await invoices.charge((await invoices.raise(quiet.licenceId, '2026-08', OCT_1))!);
  });

  it('owes nothing before activation or after the end, and a suspended month whole', async () => {
    const before = await licence({ state: 'draft', activatedAt: null });
    expect(await invoices.raise(before.licenceId, '2026-08', OCT_1)).toBeNull();

    // Activated mid-September, ended early October, suspended now: September and October.
    const made = await licence({
      state: 'ended',
      activatedAt: '2026-09-20T00:00:00Z',
      endedAt: '2026-10-03T00:00:00Z',
    });
    const owed = (await billingStore.billableMonths(new Date('2027-03-01T00:25:00Z'), 10_000))
      .filter((row) => row.licenceId === made.licenceId)
      .map((row) => row.month);
    expect(owed).toEqual(['2026-09', '2026-10']);
    expect(await invoices.raise(made.licenceId, '2026-08', NOV_1)).toBeNull();
    expect(await invoices.raise(made.licenceId, '2026-11', new Date('2026-12-01T01:00:00Z'))).toBe(
      null,
    );

    const suspended = await licence({ state: 'suspended' });
    const raised = await invoices.raise(suspended.licenceId, '2026-08', OCT_1);
    // No row prices it: decided once as nothing due, with no currency, never charged.
    expect(raised).toMatchObject({
      status: 'nothing_due',
      amountMinor: 0,
      currency: null,
      feeScheduleId: null,
    });
    expect(intentsFor(raised!.id)).toBe(0);
    expect(await invoices.raise(suspended.licenceId, '2026-08', OCT_1)).toBeNull();
  });

  it('prices a declared statement on the gross, capped at it, and charges it on sdk_rev_share', async () => {
    const made = await licence();
    // 15 % with a 50 000 floor: the floor is capped at a small gross.
    const rowId = await price('sdk_rev_share', made.partnerId, {
      feeType: 'pct',
      value: 1_500,
      min: 50_000,
    });
    const held = (await sdkStore.licence(made.licenceId))!;

    const declared = await invoices.declare(
      held,
      { month: '2026-08', grossMinor: 1_000_000, currency: 'CAD' },
      PAYER,
      OCT_8,
    );
    expect(SdkInvoiceSchema.parse(declared)).toMatchObject({
      kind: 'rev_share',
      grossMinor: 1_000_000,
      calls: null,
      amountMinor: 150_000,
      status: 'pending',
    });
    const small = await invoices.declare(
      held,
      { month: '2026-09', grossMinor: 20_000, currency: 'CAD' },
      PAYER,
      OCT_8,
    );
    expect(small.amountMinor).toBe(20_000);

    // Once a month; never the month in progress or one before activation.
    expect(
      await rejection(
        invoices.declare(held, { month: '2026-08', grossMinor: 1, currency: 'CAD' }, PAYER, OCT_8),
      ),
    ).toBe('already_declared');
    for (const month of ['2026-10', '2026-07']) {
      expect(
        await rejection(
          invoices.declare(held, { month, grossMinor: 1, currency: 'CAD' }, PAYER, OCT_8),
        ),
      ).toBe('month_not_billable');
    }
    // A row in another currency prices nothing.
    const other = await licence();
    await price('sdk_rev_share', other.partnerId, { feeType: 'pct', value: 1_500 });
    const usd = await invoices.declare(
      (await sdkStore.licence(other.licenceId))!,
      { month: '2026-08', grossMinor: 1_000_000, currency: 'USD' },
      PAYER,
      OCT_8,
    );
    expect(usd).toMatchObject({ amountMinor: 0, status: 'nothing_due', currency: 'USD' });

    const outcome = await invoices.charge((await billingStore.invoice(declared.id))!);
    expect(outcome?.status).toBe('succeeded');
    await invoices.charge((await billingStore.invoice(small.id))!);
    const bill = (await billingStore.invoice(declared.id))!;
    expect(bill).toMatchObject({ status: 'paid', declaredBy: PAYER, feeScheduleId: rowId });
    expect(await ledger.findById(bill.transactionId!)).toMatchObject({
      type: 'sdk_licence',
      stream: 'sdk_rev_share',
      amount: 150_000,
      partnerId: made.partnerId,
    });
  });

  it('makes a declined licence past due — its keys refused — until the bill is paid by hand', async () => {
    const made = await licence({ startsOn: '2026-08-01' });
    await price('sdk_licence', made.partnerId, { feeType: 'fixed', value: 25_000 });
    const secret = await keyFor(made.licenceId);
    await expect(resolver.resolve(secret, undefined, 'rps', OCT_8)).resolves.toMatchObject({
      licence: { id: made.licenceId },
    });

    const raised = (await invoices.raise(made.licenceId, '2026-08', OCT_1))!;
    stripe.declineNextWith('card_declined');
    expect((await invoices.charge(raised))?.status).toBe('failed');
    expect((await billsOf(made.licenceId))[0]).toMatchObject({
      status: 'failed',
      last_error: 'card_declined',
      attempts: 1,
    });
    expect(await billingStatusOf(made.licenceId)).toBe('past_due');

    // The keys stop: the gateway refuses past due, after the licence is found in force.
    expect(await rejection(resolver.resolve(secret, undefined, 'rps', OCT_8))).toBe('past_due');
    // The licence itself is untouched: still active, nothing an administrator must undo.
    expect((await sdkStore.licence(made.licenceId))?.state).toBe('active');

    // Nothing re-charges it on its own; a later month is still raised and charged.
    await invoices.raise(made.licenceId, '2026-09', OCT_1);
    const september = (await billsOf(made.licenceId))[1]!;
    await invoices.charge((await billingStore.invoice(String(september['id'])))!);
    expect((await billsOf(made.licenceId))[0]).toMatchObject({ status: 'failed', attempts: 1 });
    expect(await billingStatusOf(made.licenceId)).toBe('past_due');

    // Only a failed bill is paid by hand, and only by its own business.
    expect(
      await rejection(
        invoices.payByHand(
          made.businessId,
          made.licenceId,
          String(september['id']),
          PAYER,
          undefined,
        ),
      ),
    ).toBe('not_payable');
    expect(
      await rejection(
        invoices.payByHand(randomUUID(), made.licenceId, raised.id, PAYER, undefined),
      ),
    ).toBe('not_found');

    // Paid by hand, on-session; the signed webhook settles it and the keys work again.
    const attempt = await invoices.payByHand(
      made.businessId,
      made.licenceId,
      raised.id,
      PAYER,
      undefined,
    );
    expect(attempt.clientSecret).toMatch(/_secret_test$/u);
    expect((await billsOf(made.licenceId))[0]).toMatchObject({ status: 'failed', attempts: 2 });
    await deliver(attempt.transactionId, 'payment_intent.succeeded');
    expect((await billsOf(made.licenceId))[0]).toMatchObject({
      status: 'paid',
      transaction_id: attempt.transactionId,
    });
    expect(await billingStatusOf(made.licenceId)).toBe('current');
    await expect(resolver.resolve(secret, undefined, 'rps', OCT_8)).resolves.toMatchObject({
      licence: { billingStatus: 'current' },
    });
  });

  it('fails a bill nobody pays, and a member with a card takes the bill over', async () => {
    const made = await licence({ payer: null });
    await price('sdk_licence', made.partnerId, { feeType: 'fixed', value: 12_000 });
    await invoices.charge((await invoices.raise(made.licenceId, '2026-08', OCT_1))!);
    expect((await billsOf(made.licenceId))[0]).toMatchObject({
      status: 'failed',
      last_error: 'no_billing_member',
      payer_user_id: null,
    });
    expect(await billingStatusOf(made.licenceId)).toBe('past_due');

    const held = (await sdkStore.licence(made.licenceId))!;
    expect(await rejection(invoices.takeOverPayer(made.businessId, held, NO_CARD))).toBe(
      'no_payment_method',
    );
    expect(await rejection(invoices.takeOverPayer(made.businessId, held, randomUUID()))).toBe(
      'not_billing_member',
    );
    await invoices.takeOverPayer(made.businessId, held, PAYER);
    // The failed bill keeps its payer (none); September's is charged to the new one.
    await invoices.charge((await invoices.raise(made.licenceId, '2026-09', OCT_1))!);
    expect(
      (await billsOf(made.licenceId)).map((row) => [
        row['month'],
        row['status'],
        row['payer_user_id'],
      ]),
    ).toEqual([
      ['2026-08', 'failed', null],
      ['2026-09', 'paid', PAYER],
    ]);
    expect(await billingStatusOf(made.licenceId)).toBe('past_due');
  });

  it('raises and charges a month once when three runs race, and refunds a second payment', async () => {
    const made = await licence({ startsOn: '2026-09-01', activatedAt: '2026-09-01T00:00:00Z' });
    await price('sdk_licence', made.partnerId, { feeType: 'fixed', value: 7_000 });
    await Promise.all([invoices.run(OCT_1), invoices.run(OCT_1), invoices.run(OCT_1)]);
    const [only, ...more] = await billsOf(made.licenceId);
    expect(more).toEqual([]);
    expect(only).toMatchObject({ month: '2026-09', status: 'paid', attempts: 1 });
    expect(intentsFor(String(only?.['id']))).toBe(1);

    // Two racing charges of one pending bill reach Stripe once.
    const other = await licence({ startsOn: '2026-09-01', activatedAt: '2026-09-01T00:00:00Z' });
    await price('sdk_licence', other.partnerId, { feeType: 'fixed', value: 7_000 });
    const raised = (await invoices.raise(other.licenceId, '2026-09', OCT_1))!;
    stripe.declineNextWith('card_declined');
    const outcomes = await Promise.all([invoices.charge(raised), invoices.charge(raised)]);
    expect(outcomes.filter((outcome) => outcome !== null)).toHaveLength(1);
    expect(intentsFor(raised.id)).toBe(1);

    // Two tabs pay the failed bill; the second payment is refunded, a redelivery changes nothing.
    const first = await invoices.payByHand(
      other.businessId,
      other.licenceId,
      raised.id,
      PAYER,
      undefined,
    );
    const second = await invoices.payByHand(
      other.businessId,
      other.licenceId,
      raised.id,
      PAYER,
      undefined,
    );
    await deliver(first.transactionId, 'payment_intent.succeeded');
    await deliver(second.transactionId, 'payment_intent.succeeded');
    await listener.onPayment({
      id: randomUUID(),
      version: 1,
      name: 'sdk.payment.updated',
      occurredAt: new Date().toISOString(),
      actor: { type: 'system' },
      subject: { type: 'transaction', id: first.transactionId },
      payload: { transactionId: first.transactionId, status: 'succeeded', reference: raised.id },
    } as DomainEventEnvelope);
    expect((await billsOf(other.licenceId))[0]).toMatchObject({
      status: 'paid',
      transaction_id: first.transactionId,
    });
    const refunded = (await dataSource.query(
      `SELECT count(*)::int AS n FROM transactions WHERE type = 'refund' AND parent_transaction_id = $1`,
      [second.transactionId],
    )) as Raw[];
    expect(refunded[0]?.['n']).toBe(1);
    expect(await billingStatusOf(other.licenceId)).toBe('current');
  });

  it('reconciles a charge whose webhook never came', async () => {
    const made = await licence();
    await price('sdk_licence', made.partnerId, { feeType: 'fixed', value: 4_000 });
    const raised = (await invoices.raise(made.licenceId, '2026-08', OCT_1))!;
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
    const [pending] = await billsOf(made.licenceId);
    expect(pending).toMatchObject({ status: 'pending', attempts: 1 });
    await ledger.advance(String(pending?.['transaction_id']), 'succeeded');
    const result = await invoices.run(OCT_8);
    expect(result.reconciled).toBeGreaterThanOrEqual(1);
    expect((await billsOf(made.licenceId))[0]).toMatchObject({ status: 'paid', attempts: 1 });
  });

  it('holds the arithmetic and the one-per-month rule in the database', async () => {
    const made = await licence();
    const rowId = await price('sdk_licence', made.partnerId, { feeType: 'fixed', value: 1 });
    const insert = (
      month: string,
      kind: string,
      base: number,
      amount: number,
      status: string,
      currency: string | null = 'CAD',
      feeScheduleId: string | null = rowId,
    ) =>
      dataSource.query(
        `INSERT INTO sdk_invoices
           (licence_id, partner_id, business_id, month, kind, base, currency, fee_schedule_id,
            amount_minor, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          made.licenceId,
          made.partnerId,
          made.businessId,
          month,
          kind,
          base,
          currency,
          feeScheduleId,
          amount,
          status,
        ],
      );
    await expect(insert('2026-08', 'licence', 10, 0, 'pending')).rejects.toThrow(
      /sdk_invoices_nothing_due_check/u,
    );
    await expect(insert('2026-08', 'licence', 10, 5, 'nothing_due')).rejects.toThrow(
      /sdk_invoices_nothing_due_check/u,
    );
    await expect(insert('2026-08', 'rev_share', 10, 11, 'pending')).rejects.toThrow(
      /sdk_invoices_share_check/u,
    );
    await expect(insert('2026-08', 'licence', 10, 5, 'pending', 'CAD', null)).rejects.toThrow(
      /sdk_invoices_priced_check/u,
    );
    await expect(insert('2026-08', 'rev_share', 10, 0, 'nothing_due', null, null)).rejects.toThrow(
      /sdk_invoices_currency_check/u,
    );
    await expect(insert('2026-08', 'rental', 10, 5, 'pending')).rejects.toThrow(
      /sdk_invoices_kind_check/u,
    );
    await expect(insert('2026-13', 'licence', 10, 5, 'pending')).rejects.toThrow(/check/u);
    await insert('2026-08', 'licence', 10, 0, 'nothing_due', null, null);
    await expect(insert('2026-08', 'licence', 10, 0, 'nothing_due', null, null)).rejects.toThrow(
      /sdk_invoices_month_unique/u,
    );
    await expect(
      dataSource.query(`UPDATE sdk_licences SET billing_status = 'late' WHERE id = $1`, [
        made.licenceId,
      ]),
    ).rejects.toThrow(/sdk_licences_billing_status_check/u);
  });

  it('erases a payer and a declarant from the bills and exports what they paid or declared', async () => {
    const person = randomUUID();
    savedCards.add(person);
    const made = await licence({ payer: person });
    await price('sdk_licence', made.partnerId, { feeType: 'fixed', value: 3_000 });
    await price('sdk_rev_share', made.partnerId, { feeType: 'pct', value: 1_000 });
    await invoices.charge((await invoices.raise(made.licenceId, '2026-08', OCT_1))!);
    const held = (await sdkStore.licence(made.licenceId))!;
    await invoices.declare(
      held,
      { month: '2026-08', grossMinor: 10_000, currency: 'CAD' },
      person,
      OCT_8,
    );

    const exported = (await contributor.exportFor(person)) as { bills: Raw[] };
    expect(
      exported.bills.map((bill) => [bill['kind'], bill['chargedToYou'], bill['declaredByYou']]),
    ).toEqual([
      ['licence', true, false],
      ['rev_share', true, true],
    ]);
    const outcome = await contributor.erase(person);
    expect(outcome.retained).toMatchObject({
      sdk_payer_references: 3,
      sdk_declarant_references: 1,
    });
    expect(
      (await billsOf(made.licenceId)).map((row) => [row['payer_user_id'], row['declared_by']]),
    ).toEqual([
      [null, null],
      [null, null],
    ]);
    expect((await sdkStore.licence(made.licenceId))?.payerUserId).toBeNull();
  });
});
