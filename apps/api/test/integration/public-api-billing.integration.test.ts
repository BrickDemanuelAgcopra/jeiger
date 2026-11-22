/* oxlint-disable no-await-in-loop -- migrations run in order, and steps run in the order the assertions depend on. */
/**
 * Invoicing and abuse detection for the public API against PostgreSQL and
 * Redis (P91b · `MON-3`, `MON-1`; ADR-119).
 *
 * TASK-091b's acceptance, on the real tables, the real ledger and a
 * signature-verified webhook:
 *
 * - **an invoice charged in Stripe test mode** — a closed month raises one
 *   invoice (tier price + the overage the rollup priced through a real
 *   `fee_schedule` row), charged off-session to the billing member's saved card
 *   as one `api_overage` ledger row; a second run raises nothing. Stripe is
 *   `FakeStripeGateway` with the **real** webhook signature check — this repo
 *   has no Stripe test key (`apps/api/.env` holds `sk_test_replace_me`; P26,
 *   q476), and `commerce-stripe-live.integration.test.ts` is where the vendor
 *   contract runs the day one exists;
 * - **`past_due` blocks calls** — a declined card fails the invoice, marks the
 *   application `past_due` and the gateway's resolver answers 402 on the same
 *   key, until the invoice is paid by hand through the signed
 *   `payment_intent.succeeded` path;
 * - **a detection files once** — metered refusals flushed into the signals
 *   table cross a set threshold, the scan records one finding and files one
 *   Trust & Safety case, and every rescan of the day files nothing.
 *
 * The schema is built from **every** migration in `src/migrations` (P89's rule).
 */

import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { Redis } from 'ioredis';
import { Stripe } from 'stripe';
import { DataSource, type MigrationInterface } from 'typeorm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { mintPrefixedSecret } from '../../src/common/bearer-token.js';
import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import type { ServiceProvidersPort } from '../../src/modules/business/service-providers/service-providers.port.js';
import { ApiBillingService } from '../../src/modules/commerce/api-billing/api-billing.service.js';
import { ApiPaymentAnnouncer } from '../../src/modules/commerce/api-billing/api-payment.announcer.js';
import { WebhookEventRow } from '../../src/modules/commerce/entities/commerce-ops.entity.js';
import { TransactionRow } from '../../src/modules/commerce/entities/transaction.entity.js';
import { LedgerService } from '../../src/modules/commerce/ledger/ledger.service.js';
import { LedgerStore } from '../../src/modules/commerce/ledger/ledger.store.js';
import { RefundService } from '../../src/modules/commerce/refunds/refund.service.js';
import { PaymentIntentWebhookHandler } from '../../src/modules/commerce/webhooks/handlers/payment-intent.handler.js';
import { WebhookDispatcherService } from '../../src/modules/commerce/webhooks/webhook-dispatcher.service.js';
import { WebhookLogStore } from '../../src/modules/commerce/webhooks/webhook-log.store.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import type { ConfigStore } from '../../src/modules/config/config-store.service.js';
import { FeeScheduleRowEntity } from '../../src/modules/monetization/entities/fee-schedule.entity.js';
import { FeeResolverService } from '../../src/modules/monetization/fees/fee-resolver.service.js';
import { FeeStore } from '../../src/modules/monetization/fees/fee.store.js';
import { ApiAbuseScanService } from '../../src/modules/monetization/public-api/abuse/api-abuse-scan.service.js';
import { ApiBillingAccountService } from '../../src/modules/monetization/public-api/billing/api-billing-account.service.js';
import { ApiBillingAnnouncer } from '../../src/modules/monetization/public-api/billing/api-billing.announcer.js';
import { ApiBillingStore } from '../../src/modules/monetization/public-api/billing/api-billing.store.js';
import { ApiInvoiceService } from '../../src/modules/monetization/public-api/billing/api-invoice.service.js';
import { ApiPaymentListener } from '../../src/modules/monetization/public-api/billing/api-payment.listener.js';
import { ApiCallerResolver } from '../../src/modules/monetization/public-api/gateway/api-caller.resolver.js';
import { redisKeys } from '../../src/modules/monetization/public-api/public-api.constants.js';
import { PublicApiRejectedError } from '../../src/modules/monetization/public-api/public-api.errors.js';
import { PublicApiStore } from '../../src/modules/monetization/public-api/public-api.store.js';
import type { PublicApiRedis } from '../../src/modules/monetization/public-api/public-api.types.js';
import { MeterService } from '../../src/modules/monetization/public-api/usage/meter.service.js';
import { UsageAlertService } from '../../src/modules/monetization/public-api/usage/usage-alert.service.js';
import { UsageRollupService } from '../../src/modules/monetization/public-api/usage/usage-rollup.service.js';
import type { TrustDetectionInput } from '../../src/modules/trust/detections/trust-detections.port.js';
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
import {
  businessOwner,
  networkOwner,
} from '../../src/modules/monetization/public-api/public-api.owner.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 10,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const MIGRATIONS_DIR = join(import.meta.dirname, '../../src/migrations');
const ACTOR = randomUUID();
const PAYER = randomUUID();
const MONTH = '2026-08';
const CLOSED_AT = new Date('2026-09-01T00:05:00.000Z');
const BILLED_AT = new Date('2026-09-01T00:20:00.000Z');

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

describe('invoicing and abuse detection against PostgreSQL and Redis', () => {
  let dataSource: DataSource;
  let redis: Redis;
  let store: PublicApiStore;
  let billingStore: ApiBillingStore;
  let stripe: FakeStripeGateway;
  let ledger: LedgerService;
  let invoices: ApiInvoiceService;
  let accounts: ApiBillingAccountService;
  let rollup: UsageRollupService;
  let meter: MeterService;
  let scan: ApiAbuseScanService;
  let resolver: ApiCallerResolver;
  let dispatcher: WebhookDispatcherService;
  let listener: ApiPaymentListener;
  let config: FakeConfigStore;
  const published: DomainEventEnvelope[] = [];
  const triggers: { templateKey: string; variables: Record<string, unknown> }[] = [];
  const filed: TrustDetectionInput[] = [];
  const savedCards = new Set<string>([PAYER]);

  /** A tier, an application on it with a key, and the business's billing member. */
  async function customer(priceMinor: number, withPayer = true) {
    const businessId = randomUUID();
    const plan = await store.transaction(async (manager) =>
      store.insertPlan(
        {
          slug: `t_${randomUUID().slice(0, 8)}`,
          name: 'Tier',
          description: null,
          includedCallsPerMonth: 10,
          rateLimitPerMinute: 60,
          scopes: ['places:read'],
          fields: { places: ['name'] },
          priceMinor,
          currency: 'USD',
        },
        ACTOR,
        manager,
      ),
    );
    await dataSource.query(`UPDATE api_plans SET status = 'active' WHERE id = $1`, [plan.id]);
    // 10,000 bps a call = one minor unit per call past the allowance (ADR-118 §9).
    await dataSource.query(
      `INSERT INTO fee_schedule (stream, plan_id, effective_date, fee_type, value, currency)
       VALUES ('api_overage', $1, '2026-01-01', 'pct', 10000, 'USD')`,
      [plan.id],
    );
    const application = await store.transaction(async (manager) =>
      store.insertApplication(
        {
          owner: businessOwner(businessId),
          apiPlanId: plan.id,
          name: 'Sync',
          description: null,
          apiVersion: '1',
          createdBy: ACTOR,
        },
        manager,
      ),
    );
    const key = mintPrefixedSecret('jk_');
    await store.transaction(async (manager) =>
      store.insertKey(
        {
          applicationId: application.id,
          name: 'server',
          keyHash: key.hash,
          prefix: key.token.slice(0, 11),
          scopes: ['places:read'],
          allowedCidrs: [],
          createdBy: ACTOR,
        },
        manager,
      ),
    );
    if (withPayer) await accounts.setBillingMember(businessOwner(businessId), PAYER);
    return { businessId, planId: plan.id, applicationId: application.id, key: key.token };
  }

  /** `calls` served in August, rolled up and closed by the first run of September. */
  async function closeAugust(applicationId: string, calls: number): Promise<void> {
    await store.upsertDaily([{ applicationId, day: '2026-08-14', resource: 'places', calls }]);
    await rollup.run(CLOSED_AT);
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
      if (envelope.name === 'api.payment.updated') await listener.onPayment(envelope);
    }
  }

  async function invoiceFor(applicationId: string) {
    const [row] = (await dataSource.query(
      `SELECT * FROM api_invoices WHERE application_id = $1 AND month = $2`,
      [applicationId, MONTH],
    )) as Record<string, unknown>[];
    return row;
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
    redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379');
    store = new PublicApiStore(dataSource);
    billingStore = new ApiBillingStore(dataSource);
    stripe = new FakeStripeGateway();
    config = new FakeConfigStore();

    const fees = new FeeResolverService(
      new FeeStore(dataSource.getRepository(FeeScheduleRowEntity)),
      config as unknown as ConfigStore,
    );
    const ledgerStore = new LedgerStore(dataSource.getRepository(TransactionRow), dataSource);
    ledger = attributedLedger(dataSource, ledgerStore, fees);
    const refunds = new RefundService(
      ledger,
      ledgerStore,
      config as never,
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
      // P100h · the billing country commerce keeps per payer, asked only for a charge with no region.
      profileFor: async () => ({ country: 'GB' }),
    };
    const apiBilling = new ApiBillingService(billingMember as never, ledger, refunds, stripe);
    const providers = {
      describe: async (ids: readonly string[]) =>
        new Map(ids.map((id) => [id, { businessId: id, name: 'Acme', country: 'US' }])),
    } as unknown as ServiceProvidersPort;
    const notifications = {
      trigger: async (trigger: { templateKey: string; variables: Record<string, unknown> }) => {
        triggers.push(trigger);
        return { notificationId: randomUUID(), enqueued: 1 };
      },
    };
    const announcer = new ApiBillingAnnouncer(notifications as never, providers, {
      describe: async () => new Map(),
    });
    const rbac = { can: async () => true };
    accounts = new ApiBillingAccountService(billingStore, rbac as never, apiBilling);
    invoices = new ApiInvoiceService(billingStore, store, announcer, apiBilling, providers);
    listener = new ApiPaymentListener(invoices);
    rollup = new UsageRollupService(
      store,
      fees,
      providers,
      new UsageAlertService(billingStore, config as unknown as ConfigStore, announcer),
    );
    meter = new MeterService(redis as unknown as PublicApiRedis, store, billingStore);
    scan = new ApiAbuseScanService(billingStore, config as unknown as ConfigStore, {
      open: async (input: TrustDetectionInput) => {
        filed.push(input);
        return { caseId: randomUUID(), opened: true };
      },
    });
    resolver = new ApiCallerResolver(
      store,
      { resolve: async () => null } as never,
      { cached: async () => ({ allowed: true }) } as never,
      config as unknown as ConfigStore,
    );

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
    dispatcher = new WebhookDispatcherService(
      new WebhookLogStore(dataSource.getRepository(WebhookEventRow)),
      noop as never,
      noop as never,
      new PaymentIntentWebhookHandler(
        ledger,
        { fulfil: async () => false } as never,
        {} as never,
        {} as never,
        { announce: async () => undefined } as never,
        { announce: async () => undefined } as never,
        new ApiPaymentAnnouncer(events as never),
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
      noop as never,
      { handleAccountUpdated: async () => undefined, handlePayout: async () => undefined } as never,
    );
  }, 240_000);

  // P92a · TASK-092a's acceptance: every row a test left is attributed.
  afterEach(async () => {
    await expectEveryTransactionAttributed(dataSource);
  });

  afterAll(async () => {
    await redis.del(redisKeys.meterDirty());
    redis.disconnect();
    await dataSource.destroy();
  });

  it('charges a closed month to the billing member once, as one api_overage ledger row', async () => {
    const { applicationId } = await customer(2_500);
    // 14 calls, 10 included: 4 over at one minor unit each, plus the tier's 2,500.
    await closeAugust(applicationId, 14);

    const first = await invoices.run(BILLED_AT);
    expect(first.raised).toBeGreaterThanOrEqual(1);
    const invoice = await invoiceFor(applicationId);
    expect(invoice).toMatchObject({
      status: 'paid',
      plan_price_minor: '2500',
      overage_calls: '4',
      overage_amount_minor: '4',
      amount_minor: '2504',
      currency: 'USD',
      billing_user_id: PAYER,
      attempts: 1,
    });
    const [transaction] = (await dataSource.query(
      `SELECT type, stream, amount::int, fee_amount::int, status, metadata->>'api_invoice' AS invoice
         FROM transactions WHERE id = $1`,
      [invoice?.['transaction_id']],
    )) as Record<string, unknown>[];
    expect(transaction).toEqual({
      type: 'api_overage',
      stream: 'api_overage',
      amount: 2504,
      fee_amount: 2504,
      status: 'succeeded',
      invoice: invoice?.['id'],
    });
    const intent = stripe.calls.find(
      (call) =>
        call.method === 'createPaymentIntent' &&
        (call.args as { metadata: Record<string, string> }).metadata['jeiger_api_invoice'] ===
          invoice?.['id'],
    );
    expect(intent?.args).toMatchObject({ offSession: true, amount: 2504, currency: 'USD' });

    // A second run raises nothing and charges nothing.
    const intents = stripe.calls.filter((call) => call.method === 'createPaymentIntent').length;
    await invoices.run(BILLED_AT);
    expect(
      await dataSource.query(
        `SELECT count(*)::int AS n FROM api_invoices WHERE application_id = $1`,
        [applicationId],
      ),
    ).toEqual([{ n: 1 }]);
    expect(stripe.calls.filter((call) => call.method === 'createPaymentIntent')).toHaveLength(
      intents,
    );
  });

  it('records a month that cost nothing as nothing_due, and never charges it', async () => {
    const { applicationId } = await customer(0);
    await closeAugust(applicationId, 3);
    await invoices.run(BILLED_AT);
    expect(await invoiceFor(applicationId)).toMatchObject({
      status: 'nothing_due',
      amount_minor: '0',
      attempts: 0,
      transaction_id: null,
    });
  });

  it('makes a declined application past due, refuses its calls with 402, and lifts it when paid by hand', async () => {
    const { businessId, applicationId, key } = await customer(900);
    await closeAugust(applicationId, 10);
    await expect(resolver.resolve(key, undefined)).resolves.toBeDefined();

    stripe.declineNextWith('card_declined');
    await invoices.run(BILLED_AT);
    const failed = await invoiceFor(applicationId);
    expect(failed).toMatchObject({ status: 'failed', last_error: 'card_declined' });
    expect((await store.findApplication(applicationId))?.billingStatus).toBe('past_due');
    expect(triggers.map((trigger) => trigger.templateKey)).toContain('business.api_payment_failed');
    expect((await accounts.view(businessOwner(businessId))).pastDueApplicationIds).toEqual([
      applicationId,
    ]);

    const refused = await resolver.resolve(key, undefined).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(PublicApiRejectedError);
    expect((refused as PublicApiRejectedError).reason).toBe('past_due');

    // Nothing re-charges it on its own.
    await invoices.run(new Date('2026-09-02T00:20:00.000Z'));
    expect(await invoiceFor(applicationId)).toMatchObject({ status: 'failed', attempts: 1 });

    // Paid by hand, on-session; the signed webhook settles it.
    const attempt = await invoices.payByHand(
      businessOwner(businessId),
      String(failed?.['id']),
      PAYER,
      undefined,
    );
    expect(attempt.clientSecret).toMatch(/_secret_test$/u);
    await deliver(attempt.transactionId, 'payment_intent.succeeded');

    expect(await invoiceFor(applicationId)).toMatchObject({
      status: 'paid',
      transaction_id: attempt.transactionId,
      attempts: 2,
    });
    expect((await store.findApplication(applicationId))?.billingStatus).toBe('current');
    await expect(resolver.resolve(key, undefined)).resolves.toBeDefined();
  });

  it('fails an invoice nobody pays for as no_billing_member', async () => {
    const { applicationId } = await customer(100, false);
    await closeAugust(applicationId, 1);
    await invoices.run(BILLED_AT);
    expect(await invoiceFor(applicationId)).toMatchObject({
      status: 'failed',
      last_error: 'no_billing_member',
      billing_user_id: null,
    });
    expect((await store.findApplication(applicationId))?.billingStatus).toBe('past_due');
  });

  it('refunds money that arrives for an invoice already paid', async () => {
    const { businessId, applicationId } = await customer(700);
    await closeAugust(applicationId, 1);
    stripe.declineNextWith('card_declined');
    await invoices.run(BILLED_AT);
    const failed = await invoiceFor(applicationId);

    // Two tabs: two on-session attempts opened while it was failed, both confirmed.
    const first = await invoices.payByHand(
      businessOwner(businessId),
      String(failed?.['id']),
      PAYER,
      undefined,
    );
    const second = await invoices.payByHand(
      businessOwner(businessId),
      String(failed?.['id']),
      PAYER,
      undefined,
    );
    await deliver(first.transactionId, 'payment_intent.succeeded');
    await deliver(second.transactionId, 'payment_intent.succeeded');

    const refunds = (await dataSource.query(
      `SELECT parent_transaction_id FROM transactions WHERE type = 'refund' AND parent_transaction_id = $1`,
      [second.transactionId],
    )) as unknown[];
    expect(refunds).toHaveLength(1);
    expect(await invoiceFor(applicationId)).toMatchObject({
      status: 'paid',
      transaction_id: first.transactionId,
    });
  });

  it('refuses the rows the rules forbid', async () => {
    const { applicationId, planId, businessId } = await customer(100);
    await closeAugust(applicationId, 1);
    const insert = (status: string, amount: number, planPrice: number) =>
      dataSource.query(
        `INSERT INTO api_invoices (application_id, month, business_id, api_plan_id, plan_price_minor,
           overage_calls, overage_amount_minor, amount_minor, currency, status)
         VALUES ($1, $2, $3, $4, $5, 0, 0, $6, 'USD', $7)`,
        [applicationId, MONTH, businessId, planId, planPrice, amount, status],
      );
    // The total is the sum of its halves.
    await expect(insert('pending', 5, 4)).rejects.toThrow(/api_invoices_figures_check/u);
    // A charge is never for nothing, and nothing is never a charge.
    await expect(insert('pending', 0, 0)).rejects.toThrow(/api_invoices_nothing_due_check/u);
    // A paid invoice says when, and which ledger row paid it.
    await expect(insert('paid', 5, 5)).rejects.toThrow(/api_invoices_paid_check/u);
    // An invoice bills a month the rollup wrote — never one it did not.
    await expect(
      dataSource.query(
        `INSERT INTO api_invoices (application_id, month, business_id, api_plan_id, plan_price_minor,
           overage_calls, overage_amount_minor, amount_minor, currency, status)
         VALUES ($1, '2020-01', $2, $3, 1, 0, 0, 1, 'USD', 'pending')`,
        [applicationId, businessId, planId],
      ),
    ).rejects.toThrow(/api_invoices_month_fkey/u);
    await expect(
      dataSource.query(`UPDATE api_applications SET billing_status = 'overdue' WHERE id = $1`, [
        applicationId,
      ]),
    ).rejects.toThrow(/api_applications_billing_status_check/u);
    await expect(
      dataSource.query(
        `INSERT INTO api_usage_signals_daily (application_id, day, signal, count)
         VALUES ($1, '2026-09-01', 'scraped', 1)`,
        [applicationId],
      ),
    ).rejects.toThrow(/api_usage_signals_daily_signal_check/u);
  });

  it('tells the billing member once when a month reaches a share of its allowance', async () => {
    const { applicationId } = await customer(0);
    const before = triggers.length;
    // 9 of 10: past 80%, not yet 100%.
    await store.upsertDaily([{ applicationId, day: '2026-09-02', resource: 'places', calls: 9 }]);
    await rollup.run(new Date('2026-09-02T12:05:00.000Z'));
    await rollup.run(new Date('2026-09-02T13:05:00.000Z'));
    const alerts = triggers
      .slice(before)
      .filter((t) => t.templateKey === 'business.api_usage_alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.variables).toMatchObject({ percent: '80', calls: '9', includedCalls: '10' });
    expect(await billingStore.alertsSent(applicationId, '2026-09')).toEqual([80]);
  });

  it('meters refusals and pages as signals, and files one case per finding however often it scans', async () => {
    const { applicationId, businessId } = await customer(0);
    const day = new Date();
    for (let refusal = 0; refusal < 3; refusal += 1) {
      await meter.signal(applicationId, 'rate_limited', day);
    }
    await meter.signal(applicationId, 'paged', day);
    let more = true;
    while (more) more = (await meter.flush()).more;
    const signals = (await dataSource.query(
      `SELECT signal, count::int FROM api_usage_signals_daily WHERE application_id = $1 ORDER BY signal`,
      [applicationId],
    )) as Record<string, unknown>[];
    expect(signals).toEqual([
      { signal: 'paged', count: 1 },
      { signal: 'rate_limited', count: 3 },
    ]);
    // A signal is never a billed call.
    expect(
      await dataSource.query(
        `SELECT count(*)::int AS n FROM api_usage_daily WHERE application_id = $1`,
        [applicationId],
      ),
    ).toEqual([{ n: 0 }]);

    // Unset thresholds ask nothing.
    expect(await scan.scan(day)).toEqual({ days: [], findings: 0, filed: 0 });

    config.overrides.set('public_api.abuse_thresholds', { burst: 3, scrape: null });
    const before = filed.length;
    const first = await scan.scan(day);
    const mine = filed.slice(before).filter((input) => input.entityId === businessId);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      entityType: 'business',
      reason: 'api_abuse',
      detector: 'public_api.abuse_scan',
    });
    expect(first.findings).toBeGreaterThanOrEqual(1);

    // The same day, scanned again (and again after more refusals): nothing new is filed.
    await meter.signal(applicationId, 'rate_limited', day);
    do {
      more = (await meter.flush()).more;
    } while (more);
    await scan.scan(day);
    await scan.scan(day);
    expect(filed.filter((input) => input.entityId === businessId)).toHaveLength(1);
    const detections = (await dataSource.query(
      `SELECT kind, observed::int, threshold::int, case_id IS NOT NULL AS filed
         FROM api_abuse_detections WHERE application_id = $1`,
      [applicationId],
    )) as Record<string, unknown>[];
    expect(detections).toEqual([{ kind: 'burst', observed: 3, threshold: 3, filed: true }]);
    config.overrides.delete('public_api.abuse_thresholds');
  });

  it('detaches an erased billing member and keeps the invoices', async () => {
    const person = randomUUID();
    savedCards.add(person);
    const { businessId, applicationId } = await customer(100, false);
    await accounts.setBillingMember(businessOwner(businessId), person);
    await closeAugust(applicationId, 1);
    await invoices.run(BILLED_AT);
    expect(await invoiceFor(applicationId)).toMatchObject({ billing_user_id: person });

    expect(await billingStore.billingRowsOf(person)).toMatchObject({
      accounts: [{ businessId }],
      invoices: [{ applicationId }],
    });
    expect(await billingStore.detachPayer(person)).toBe(2);
    expect((await billingStore.findAccount(businessOwner(businessId)))?.billingUserId).toBeNull();
    expect(await invoiceFor(applicationId)).toMatchObject({
      billing_user_id: null,
      status: 'paid',
    });
  });

  /* --------------------------------------------- P100h · a Pro Network owns one */

  /** A network's application on a tier, with a key; the network's payer when asked. */
  async function networkCustomer(networkId: string, priceMinor: number) {
    const { planId } = await customer(priceMinor, false);
    const application = await store.transaction(async (manager) =>
      store.insertApplication(
        {
          owner: networkOwner(networkId),
          apiPlanId: planId,
          name: 'Network sync',
          description: null,
          apiVersion: '1',
          createdBy: ACTOR,
        },
        manager,
      ),
    );
    const key = mintPrefixedSecret('jk_');
    await store.transaction(async (manager) =>
      store.insertKey(
        {
          applicationId: application.id,
          name: 'server',
          keyHash: key.hash,
          prefix: key.token.slice(0, 11),
          scopes: ['places:read'],
          allowedCidrs: [],
          createdBy: ACTOR,
        },
        manager,
      ),
    );
    return { applicationId: application.id, key };
  }

  it('refuses an owner-keyed row that names both owners or neither (P100h)', async () => {
    const { applicationId, planId } = await customer(0, false);
    const both = [randomUUID(), randomUUID()];
    await expect(
      dataSource.query(
        `INSERT INTO api_applications (business_id, network_id, api_plan_id, name, api_version)
         VALUES ($1, $2, $3, 'x', '1')`,
        [...both, planId],
      ),
    ).rejects.toThrow(/api_applications_owner_check/u);
    await expect(
      dataSource.query(
        `INSERT INTO api_applications (api_plan_id, name, api_version) VALUES ($1, 'x', '1')`,
        [planId],
      ),
    ).rejects.toThrow(/api_applications_owner_check/u);
    await expect(
      dataSource.query(
        `INSERT INTO api_billing_accounts (business_id, network_id) VALUES ($1, $2)`,
        both,
      ),
    ).rejects.toThrow(/api_billing_accounts_owner_check/u);
    await expect(
      dataSource.query(`INSERT INTO api_billing_accounts (billing_user_id) VALUES ($1)`, [PAYER]),
    ).rejects.toThrow(/api_billing_accounts_owner_check/u);
    await expect(
      dataSource.query(
        `INSERT INTO api_abuse_detections
           (application_id, business_id, network_id, day, kind, observed, threshold)
         VALUES ($1, $2, $3, '2026-09-01', 'burst', 5, 5)`,
        [applicationId, ...both],
      ),
    ).rejects.toThrow(/api_abuse_detections_owner_check/u);
    // One network has one billing account, as one business does.
    const network = randomUUID();
    await dataSource.query(`INSERT INTO api_billing_accounts (network_id) VALUES ($1)`, [network]);
    await expect(
      dataSource.query(`INSERT INTO api_billing_accounts (network_id) VALUES ($1)`, [network]),
    ).rejects.toThrow(/api_billing_accounts_network_unique/u);
  });

  it('keeps a network’s applications, payer and invoices its own, and charges it with no business', async () => {
    const network = randomUUID();
    const otherNetwork = randomUUID();
    const networkPayer = randomUUID();
    savedCards.add(networkPayer);
    const { applicationId, key } = await networkCustomer(network, 1_000);
    await networkCustomer(otherNetwork, 1_000);
    // A business whose id equals the network's: nothing of either may leak to the other.
    const { applicationId: businessApplicationId } = await (async () => {
      const { planId } = await customer(0, false);
      const row = await store.transaction(async (manager) =>
        store.insertApplication(
          {
            owner: businessOwner(network),
            apiPlanId: planId,
            name: 'Same id',
            description: null,
            apiVersion: '1',
            createdBy: ACTOR,
          },
          manager,
        ),
      );
      return { applicationId: row.id };
    })();

    // The gateway's one join carries the owner.
    expect((await store.keyByHash(key.hash))?.application).toMatchObject({
      id: applicationId,
      businessId: null,
      networkId: network,
    });
    // Each owner reads its own applications only.
    expect((await store.applicationsOf(networkOwner(network))).map((row) => row.id)).toEqual([
      applicationId,
    ]);
    expect((await store.applicationsOf(businessOwner(network))).map((row) => row.id)).toEqual([
      businessApplicationId,
    ]);

    // Two payers on one id: the network's and the business's are two rows.
    await accounts.setBillingMember(networkOwner(network), networkPayer);
    await accounts.setBillingMember(businessOwner(network), PAYER);
    expect((await billingStore.findAccount(networkOwner(network)))?.billingUserId).toBe(
      networkPayer,
    );
    expect((await billingStore.findAccount(businessOwner(network)))?.billingUserId).toBe(PAYER);
    expect((await billingStore.findAccount(networkOwner(otherNetwork)))?.billingUserId).toBe(
      undefined,
    );

    // August: 12 calls, 10 included, 2 over → 1,000 + 2, charged to the network's payer.
    await closeAugust(applicationId, 12);
    await invoices.run(BILLED_AT);
    const invoice = await invoiceFor(applicationId);
    expect(invoice).toMatchObject({
      business_id: null,
      network_id: network,
      billing_user_id: networkPayer,
      amount_minor: '1002',
      status: 'paid',
    });
    const [transaction] = (await dataSource.query(
      `SELECT type, amount::int, status, region, metadata->>'network_id' AS network,
              metadata->>'business_id' AS business
         FROM transactions WHERE id = $1`,
      [invoice?.['transaction_id']],
    )) as Record<string, unknown>[];
    // A network has no country: the sale is attributed to its payer's billing country (P92a).
    expect(transaction).toEqual({
      type: 'api_overage',
      amount: 1002,
      status: 'succeeded',
      region: 'GB',
      network,
      business: null,
    });
    const intent = stripe.calls.find(
      (call) =>
        call.method === 'createPaymentIntent' &&
        (call.args as { metadata: Record<string, string> }).metadata['jeiger_api_invoice'] ===
          invoice?.['id'],
    );
    // The intent names no business rather than a blank one.
    const metadata = (intent?.args as { metadata?: Record<string, string> } | undefined)?.metadata;
    expect(metadata).toBeDefined();
    expect(metadata).not.toHaveProperty('jeiger_business_id');

    // The invoice lists are per owner: the business with the same id sees none of it.
    expect((await accounts.invoices(networkOwner(network))).map((row) => row.id)).toEqual([
      invoice?.['id'],
    ]);
    expect(await accounts.invoices(businessOwner(network))).toEqual([]);
    expect(await accounts.invoices(networkOwner(otherNetwork))).toEqual([]);
  });

  it('records a network’s abuse finding against the network and files nothing (q923)', async () => {
    const network = randomUUID();
    const { applicationId } = await networkCustomer(network, 0);
    await billingStore.upsertSignals([
      { applicationId, day: '2026-09-02', signal: 'rate_limited', count: 4 },
    ]);
    config.overrides.set('public_api.abuse_thresholds', { burst: 3, scrape: null });
    const before = filed.length;
    await scan.scan(new Date('2026-09-02T12:00:00.000Z'));
    expect(
      await dataSource.query(
        `SELECT business_id, network_id, case_id FROM api_abuse_detections WHERE application_id = $1`,
        [applicationId],
      ),
    ).toEqual([{ business_id: null, network_id: network, case_id: null }]);
    expect(filed.slice(before).map((input) => input.entityId)).not.toContain(network);
    config.overrides.delete('public_api.abuse_thresholds');
  });
});
