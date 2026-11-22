/* oxlint-disable no-await-in-loop -- migrations run in order, and steps run in the order the assertions depend on. */
/**
 * Partner billing against PostgreSQL (TASK-106b · `MON-3`; ADR-163).
 *
 * TASK-106b's acceptance, on the real tables, the real fee resolver, the real
 * ledger and a signature-verified webhook:
 *
 * - **statement arithmetic** — a month's membership (a `certified_membership`
 *   row keyed on the program) plus last month's commission entries net of
 *   claw-backs, with a credit carried forward when claw-backs win, and every
 *   CHECK that holds the arithmetic in the database;
 * - **decline → past_due** — a declined card fails the statement, makes the
 *   certification `past_due`, takes away the badge and stops new referrals,
 *   until the statement is paid by hand through the signed
 *   `payment_intent.succeeded` path;
 * - **idempotent charge** — two runs raise and charge once, two racing charges
 *   of one statement reach Stripe once, and money that arrives for a statement
 *   already paid is refunded.
 *
 * Stripe is `FakeStripeGateway` with the **real** webhook signature check
 * (`public-api-billing.integration.test.ts`'s reason: no Stripe test key). The
 * schema is built from **every** migration in `src/migrations` (P89's rule).
 * Each test makes its own program, certification and business, so nothing is
 * reset between tests (the ledger cannot be).
 */

import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { Stripe } from 'stripe';
import { DataSource, type MigrationInterface } from 'typeorm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PartnerStatementSchema, type DomainEventEnvelope } from '@jeiger/contracts';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { PartnerBilling1789010800000 } from '../../src/migrations/1789010800000-PartnerBilling.js';
import type { ServiceProvidersPort } from '../../src/modules/business/service-providers/service-providers.port.js';
import { WebhookEventRow } from '../../src/modules/commerce/entities/commerce-ops.entity.js';
import { TransactionRow } from '../../src/modules/commerce/entities/transaction.entity.js';
import { LedgerService } from '../../src/modules/commerce/ledger/ledger.service.js';
import { LedgerStore } from '../../src/modules/commerce/ledger/ledger.store.js';
import { PartnerBillingService } from '../../src/modules/commerce/partner-billing/partner-billing.service.js';
import { PartnerPaymentAnnouncer } from '../../src/modules/commerce/partner-billing/partner-payment.announcer.js';
import { RefundService } from '../../src/modules/commerce/refunds/refund.service.js';
import { PaymentIntentWebhookHandler } from '../../src/modules/commerce/webhooks/handlers/payment-intent.handler.js';
import { WebhookDispatcherService } from '../../src/modules/commerce/webhooks/webhook-dispatcher.service.js';
import { WebhookLogStore } from '../../src/modules/commerce/webhooks/webhook-log.store.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import type { ConfigStore } from '../../src/modules/config/config-store.service.js';
import type { FlagsService } from '../../src/modules/flags/flags.service.js';
import { FeeScheduleRowEntity } from '../../src/modules/monetization/entities/fee-schedule.entity.js';
import { FeeResolverService } from '../../src/modules/monetization/fees/fee-resolver.service.js';
import { FeeStore } from '../../src/modules/monetization/fees/fee.store.js';
import { PartnerBillingAccountService } from '../../src/modules/monetization/partners/billing/partner-billing-account.service.js';
import { PartnerBillingAnnouncer } from '../../src/modules/monetization/partners/billing/partner-billing.announcer.js';
import { PartnerBillingStore } from '../../src/modules/monetization/partners/billing/partner-billing.store.js';
import { PartnerPaymentListener } from '../../src/modules/monetization/partners/billing/partner-payment.listener.js';
import { PartnerStatementsService } from '../../src/modules/monetization/partners/billing/partner-statements.service.js';
import { CertifiedProgramsService } from '../../src/modules/monetization/partners/certified-programs.service.js';
import { PartnersStore } from '../../src/modules/monetization/partners/partners.store.js';
import { PartnerRejectedError } from '../../src/modules/monetization/partners/partners.types.js';
import { ReferralJobsService } from '../../src/modules/monetization/partners/referral-jobs.service.js';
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
const PAYER = randomUUID();
/** The first billing run of October bills October's membership and September's commission. */
const OCTOBER = new Date('2026-10-01T00:35:00.000Z');
const NOVEMBER = new Date('2026-11-01T00:35:00.000Z');
const DECEMBER = new Date('2026-12-01T00:35:00.000Z');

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

describe('partner billing against PostgreSQL', () => {
  let dataSource: DataSource;
  let stripe: FakeStripeGateway;
  let ledger: LedgerService;
  let partners: PartnersStore;
  let store: PartnerBillingStore;
  let statements: PartnerStatementsService;
  let accounts: PartnerBillingAccountService;
  let programs: CertifiedProgramsService;
  let jobs: ReferralJobsService;
  let dispatcher: WebhookDispatcherService;
  let listener: PartnerPaymentListener;
  let flagOn = true;
  const published: DomainEventEnvelope[] = [];
  const triggers: { templateKey: string; variables: Record<string, unknown> }[] = [];
  const savedCards = new Set<string>([PAYER]);

  /** A business certified in its own program, with a membership row and a billing member. */
  async function member(
    options: { membershipMinor?: number | null; withPayer?: boolean } = {},
  ): Promise<{ businessId: string; programId: string; certificationId: string }> {
    const businessId = randomUUID();
    const [program] = (await dataSource.query(
      `INSERT INTO certified_programs (category_id, name, badge_label, criteria_json, state)
       VALUES ($1, 'Certified Plumbers', 'Certified', '[{"key":"licensed","label":"Licensed"}]', 'open')
       RETURNING id`,
      [randomUUID()],
    )) as Raw[];
    const programId = String(program?.['id']);
    const [certification] = (await dataSource.query(
      `INSERT INTO certifications (program_id, business_id, state, certified_at, decided_at)
       VALUES ($1, $2, 'certified', '2026-08-01T00:00:00Z', '2026-08-01T00:00:00Z')
       RETURNING id`,
      [programId, businessId],
    )) as Raw[];
    const membership = options.membershipMinor === undefined ? 4_900 : options.membershipMinor;
    if (membership !== null) {
      await dataSource.query(
        `INSERT INTO fee_schedule (stream, region, partner_id, effective_date, fee_type, value, currency)
         VALUES ('certified_membership', 'CA', $1, '2026-01-01', 'fixed', $2, 'CAD')`,
        [programId, membership],
      );
    }
    if (options.withPayer !== false) await accounts.setBillingMember(businessId, PAYER);
    return { businessId, programId, certificationId: String(certification?.['id']) };
  }

  /** A reported job with commission entries recorded at the given instants. */
  async function commission(
    who: { businessId: string; programId: string; certificationId: string },
    entries: readonly { kind: 'charge' | 'clawback'; amountMinor: number; at: string }[],
  ): Promise<string> {
    const [job] = (await dataSource.query(
      `INSERT INTO referral_jobs (program_id, certification_id, business_id, lead_id, state, region,
         value_minor, currency, reported_at, won_at)
       VALUES ($1, $2, $3, $4, 'reported', 'CA', 100000, 'CAD', '2026-08-15T00:00:00Z',
         '2026-08-10T00:00:00Z')
       RETURNING id`,
      [who.programId, who.certificationId, who.businessId, randomUUID()],
    )) as Raw[];
    const jobId = String(job?.['id']);
    for (const entry of entries) {
      await dataSource.query(
        `INSERT INTO referral_commission_entries (job_id, kind, cause, amount_minor, currency, created_at)
         VALUES ($1, $2, 'reported', $3, 'CAD', $4)`,
        [jobId, entry.kind, entry.amountMinor, entry.at],
      );
    }
    return jobId;
  }

  async function statementsOf(certificationId: string): Promise<Raw[]> {
    return (await dataSource.query(
      `SELECT * FROM partner_statements WHERE certification_id = $1 ORDER BY month, currency`,
      [certificationId],
    )) as Raw[];
  }

  async function billingStatusOf(certificationId: string): Promise<string> {
    const [row] = (await dataSource.query(
      `SELECT billing_status FROM certifications WHERE id = $1`,
      [certificationId],
    )) as Raw[];
    return String(row?.['billing_status']);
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
      if (envelope.name === 'partner.payment.updated') await listener.onPayment(envelope);
    }
  }

  const intentsFor = (statementId: string): number =>
    stripe.calls.filter(
      (call) =>
        call.method === 'createPaymentIntent' &&
        (call.args as { metadata?: Record<string, string> }).metadata?.[
          'jeiger_partner_statement'
        ] === statementId,
    ).length;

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
    const config = new FakeConfigStore();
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
      profileFor: async () => ({ country: 'CA' }),
    };
    const partnerBilling = new PartnerBillingService(
      billingMember as never,
      ledger,
      refunds,
      stripe,
    );
    const providers = {
      describe: async (ids: readonly string[]) =>
        new Map(
          ids.map((id) => [
            id,
            { businessId: id, name: 'Acme Plumbing', country: 'CA', categoryIds: [] },
          ]),
        ),
    } as unknown as ServiceProvidersPort;
    const notifications = {
      trigger: async (trigger: { templateKey: string; variables: Record<string, unknown> }) => {
        triggers.push(trigger);
        return { notificationId: randomUUID(), enqueued: 1 };
      },
    };
    const flags = { isOn: async () => flagOn } as unknown as FlagsService;
    partners = new PartnersStore(dataSource);
    store = new PartnerBillingStore(dataSource);
    const announcer = new PartnerBillingAnnouncer(notifications as never, partners, providers);
    accounts = new PartnerBillingAccountService(
      store,
      { can: async () => true } as never,
      partnerBilling,
    );
    statements = new PartnerStatementsService(
      store,
      partners,
      announcer,
      flags,
      partnerBilling,
      fees,
      providers,
    );
    listener = new PartnerPaymentListener(statements);
    const audit = new AuditService(dataSource);
    programs = new CertifiedProgramsService(
      partners,
      audit,
      flags,
      { ancestors: async () => [] } as never,
      providers,
    );
    jobs = new ReferralJobsService(
      partners,
      programs,
      audit,
      flags,
      fees,
      { get: async () => null, list: async () => ({ items: [], nextAfter: null }) } as never,
      providers,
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
        new PartnerPaymentAnnouncer(events as never),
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
    flagOn = true;
    await expectEveryTransactionAttributed(dataSource);
  });

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  it('goes down and up again', async () => {
    const runner = dataSource.createQueryRunner();
    try {
      // Refuses while the ledger holds a statement payment; this test runs first.
      await new PartnerBilling1789010800000().down(runner);
      const [column] = (await dataSource.query(
        `SELECT count(*)::int AS n FROM information_schema.columns
          WHERE table_name = 'certifications' AND column_name = 'billing_status'`,
      )) as Raw[];
      expect(column?.['n']).toBe(0);
      await new PartnerBilling1789010800000().up(runner);
    } finally {
      await runner.release();
    }
  });

  it('bills the month’s membership and last month’s net commission once, as one partner_statement row', async () => {
    const who = await member();
    const jobId = await commission(who, [
      { kind: 'charge', amountMinor: 3_000, at: '2026-09-10T00:00:00Z' },
      { kind: 'clawback', amountMinor: 500, at: '2026-09-20T00:00:00Z' },
      // October's — next month's statement carries it.
      { kind: 'charge', amountMinor: 1_000, at: '2026-10-01T00:10:00Z' },
    ]);

    const first = await statements.run(OCTOBER);
    expect(first).toMatchObject({ failed: 0 });
    const [statement, ...more] = await statementsOf(who.certificationId);
    expect(more).toEqual([]);
    expect(statement).toMatchObject({
      month: '2026-10',
      currency: 'CAD',
      membership_minor: '4900',
      commission_minor: '2500',
      credit_brought_minor: '0',
      amount_minor: '7400',
      credit_carried_minor: '0',
      status: 'paid',
      attempts: 1,
      billing_user_id: PAYER,
    });
    const [transaction] = (await dataSource.query(`SELECT * FROM transactions WHERE id = $1`, [
      statement?.['transaction_id'],
    ])) as Raw[];
    expect(transaction).toMatchObject({
      type: 'partner_statement',
      stream: 'certified_membership',
      amount: '7400',
      fee_amount: '7400',
      currency: 'CAD',
      region: 'CA',
      payer_id: PAYER,
      // The membership row is keyed on the program, so the ledger names it.
      partner_id: who.programId,
      status: 'succeeded',
    });
    expect(transaction?.['metadata']).toMatchObject({ commission_minor: '2500' });

    // Read through the contracts schema, lines and all.
    const read = await accounts.statementOf(who.businessId, String(statement?.['id']));
    expect(PartnerStatementSchema.safeParse(JSON.parse(JSON.stringify(read))).success).toBe(true);
    expect(read.lines.map((line) => [line.jobId, line.kind, line.amountMinor])).toEqual([
      [jobId, 'charge', 3_000],
      [jobId, 'clawback', 500],
    ]);

    // A second run, and a second raise, bill nothing more.
    await statements.run(new Date('2026-10-01T01:35:00.000Z'));
    expect(await statements.raise(who.certificationId, OCTOBER)).toEqual([]);
    expect(await statementsOf(who.certificationId)).toHaveLength(1);
    expect(intentsFor(String(statement?.['id']))).toBe(1);

    // November: no new membership row needed — the same row bills November, with October's entry.
    await statements.run(NOVEMBER);
    const november = (await statementsOf(who.certificationId))[1];
    expect(november).toMatchObject({
      month: '2026-11',
      membership_minor: '4900',
      commission_minor: '1000',
      amount_minor: '5900',
      status: 'paid',
    });
  });

  it('carries a claw-back larger than the month’s charges forward as a credit, never a refund', async () => {
    // An unpriced program: commission only.
    const who = await member({ membershipMinor: null });
    await commission(who, [{ kind: 'charge', amountMinor: 5_000, at: '2026-09-05T00:00:00Z' }]);
    await statements.run(OCTOBER);

    // October: the September job is clawed back in full; a smaller one is charged.
    const second = await commission(who, [
      { kind: 'charge', amountMinor: 1_000, at: '2026-10-12T00:00:00Z' },
    ]);
    const [firstJob] = (await dataSource.query(
      `SELECT id FROM referral_jobs WHERE certification_id = $1 AND id <> $2`,
      [who.certificationId, second],
    )) as Raw[];
    await dataSource.query(
      `INSERT INTO referral_commission_entries (job_id, kind, cause, amount_minor, currency, created_at)
       VALUES ($1, 'clawback', 'dispute_upheld', 5000, 'CAD', '2026-10-20T00:00:00Z')`,
      [firstJob?.['id']],
    );
    await statements.run(NOVEMBER);

    // November: a later charge eats the credit.
    await commission(who, [{ kind: 'charge', amountMinor: 6_000, at: '2026-11-03T00:00:00Z' }]);
    await statements.run(DECEMBER);

    const rows = await statementsOf(who.certificationId);
    expect(
      rows.map((row) => [
        row['month'],
        row['commission_minor'],
        row['credit_brought_minor'],
        row['amount_minor'],
        row['credit_carried_minor'],
        row['status'],
      ]),
    ).toEqual([
      ['2026-10', '5000', '0', '5000', '0', 'paid'],
      ['2026-11', '-4000', '0', '0', '-4000', 'nothing_due'],
      ['2026-12', '6000', '-4000', '2000', '0', 'paid'],
    ]);
    // Nothing was refunded: the credit was spent, not paid back.
    const refunds = (await dataSource.query(
      `SELECT count(*)::int AS n FROM transactions t
         JOIN partner_statements s ON s.transaction_id = t.parent_transaction_id
        WHERE s.certification_id = $1 AND t.type = 'refund'`,
      [who.certificationId],
    )) as Raw[];
    expect(refunds[0]?.['n']).toBe(0);
    // Charged less the credit still held equals everything owed (5,000 + 1,000 − 5,000 + 6,000).
    expect(rows.reduce((sum, row) => sum + Number(row['amount_minor']), 0)).toBe(7_000);
  });

  it('makes a declined member past due — no badge, no new referrals — until it pays by hand', async () => {
    const who = await member();
    expect(await programs.certifiedAmong([who.businessId])).toEqual(new Set([who.businessId]));

    stripe.declineNextWith('card_declined');
    await statements.run(OCTOBER);
    const [failed] = await statementsOf(who.certificationId);
    expect(failed).toMatchObject({ status: 'failed', last_error: 'card_declined', attempts: 1 });
    expect(await billingStatusOf(who.certificationId)).toBe('past_due');
    expect(triggers.at(-1)).toMatchObject({
      templateKey: 'business.partner_payment_failed',
      variables: { programName: 'Certified Plumbers', month: '2026-10', amount: 'CA$49.00' },
    });
    expect((await accounts.view(who.businessId)).pastDueCertificationIds).toEqual([
      who.certificationId,
    ]);

    // The certification itself is untouched; the badge and the referrals are withheld.
    const [state] = (await dataSource.query(`SELECT state FROM certifications WHERE id = $1`, [
      who.certificationId,
    ])) as Raw[];
    expect(state?.['state']).toBe('certified');
    expect(await programs.certifiedAmong([who.businessId])).toEqual(new Set());
    const opening = await jobs.openFromLeadEvent({
      id: randomUUID(),
      version: 1,
      name: 'service_lead.updated',
      occurredAt: '2026-10-02T12:00:00.000Z',
      actor: { type: 'system' },
      subject: { type: 'service_lead', id: randomUUID() },
      payload: { leadId: randomUUID(), businessId: who.businessId, status: 'won', change: 'won' },
    } as DomainEventEnvelope);
    expect(opening).toEqual({ outcome: 'ignored', why: 'not_certified' });

    // Nothing re-charges it on its own.
    await statements.run(new Date('2026-10-02T00:35:00.000Z'));
    expect((await statementsOf(who.certificationId))[0]).toMatchObject({
      status: 'failed',
      attempts: 1,
    });

    // Only a failed statement can be paid by hand.
    const other = await member();
    await statements.run(OCTOBER);
    const [paid] = await statementsOf(other.certificationId);
    await expect(
      statements.payByHand(other.businessId, String(paid?.['id']), PAYER, undefined),
    ).rejects.toMatchObject({ reason: 'not_payable' });
    await expect(
      statements.payByHand(other.businessId, String(failed?.['id']), PAYER, undefined),
    ).rejects.toMatchObject({ reason: 'not_found' });

    // Paid by hand, on-session; the signed webhook settles it.
    const attempt = await statements.payByHand(
      who.businessId,
      String(failed?.['id']),
      PAYER,
      undefined,
    );
    expect(attempt.clientSecret).toMatch(/_secret_test$/u);
    await deliver(attempt.transactionId, 'payment_intent.succeeded');
    expect((await statementsOf(who.certificationId))[0]).toMatchObject({
      status: 'paid',
      transaction_id: attempt.transactionId,
      attempts: 2,
    });
    expect(await billingStatusOf(who.certificationId)).toBe('current');
    expect(await programs.certifiedAmong([who.businessId])).toEqual(new Set([who.businessId]));
  });

  it('fails a statement nobody pays for as no_billing_member', async () => {
    const who = await member({ withPayer: false });
    await statements.run(OCTOBER);
    expect((await statementsOf(who.certificationId))[0]).toMatchObject({
      status: 'failed',
      last_error: 'no_billing_member',
      billing_user_id: null,
    });
    expect(await billingStatusOf(who.certificationId)).toBe('past_due');
  });

  it('charges a statement once when two runs race for it, and refunds a second payment', async () => {
    const who = await member();
    stripe.declineNextWith('card_declined');
    const [raised] = await statements.raise(who.certificationId, OCTOBER);
    if (raised === undefined) throw new Error('nothing raised');

    // Two runs read the same pending statement and both try to charge it.
    const outcomes = await Promise.all([statements.charge(raised), statements.charge(raised)]);
    expect(outcomes.filter((outcome) => outcome !== null)).toHaveLength(1);
    expect(intentsFor(raised.id)).toBe(1);
    const [failed] = await statementsOf(who.certificationId);
    expect(failed).toMatchObject({ status: 'failed', attempts: 1 });

    // Two tabs: two on-session attempts opened while it was failed, both confirmed.
    const first = await statements.payByHand(who.businessId, raised.id, PAYER, undefined);
    const second = await statements.payByHand(who.businessId, raised.id, PAYER, undefined);
    await deliver(first.transactionId, 'payment_intent.succeeded');
    await deliver(second.transactionId, 'payment_intent.succeeded');
    // A redelivery changes nothing.
    await listener.onPayment({
      id: randomUUID(),
      version: 1,
      name: 'partner.payment.updated',
      occurredAt: new Date().toISOString(),
      actor: { type: 'system' },
      subject: { type: 'transaction', id: first.transactionId },
      payload: { transactionId: first.transactionId, status: 'succeeded', reference: raised.id },
    } as DomainEventEnvelope);

    const refunds = (await dataSource.query(
      `SELECT parent_transaction_id FROM transactions WHERE type = 'refund' AND parent_transaction_id = ANY($1::uuid[])`,
      [[first.transactionId, second.transactionId]],
    )) as Raw[];
    expect(refunds.map((row) => row['parent_transaction_id'])).toEqual([second.transactionId]);
    expect((await statementsOf(who.certificationId))[0]).toMatchObject({
      status: 'paid',
      transaction_id: first.transactionId,
    });
  });

  it('decides a membership once a month, and not while the program is switched off', async () => {
    const off = await member();
    flagOn = false;
    expect(await statements.raise(off.certificationId, OCTOBER)).toEqual([]);
    flagOn = true;
    // Decided for October already: switching on later in the month bills nothing more.
    expect(await statements.raise(off.certificationId, new Date('2026-10-15T00:35:00Z'))).toEqual(
      [],
    );
    expect(await statementsOf(off.certificationId)).toEqual([]);
    const [decided] = (await dataSource.query(
      `SELECT membership_minor, statement_id FROM partner_membership_months
        WHERE certification_id = $1 AND month = '2026-10'`,
      [off.certificationId],
    )) as Raw[];
    expect(decided).toEqual({ membership_minor: '0', statement_id: null });
    // …and it is no longer a candidate this month.
    const october = new Date('2026-10-01T00:00:00Z');
    expect(await store.certificationsToBill('2026-10', october, 10_000)).not.toContain(
      off.certificationId,
    );

    // A suspended member is billed no membership; its commission still is.
    const suspended = await member();
    await commission(suspended, [{ kind: 'charge', amountMinor: 800, at: '2026-09-02T00:00:00Z' }]);
    await dataSource.query(
      `UPDATE certifications SET state = 'suspended', reason = 'audit' WHERE id = $1`,
      [suspended.certificationId],
    );
    const [onlyCommission] = await statements.raise(suspended.certificationId, OCTOBER);
    expect(onlyCommission).toMatchObject({ membershipMinor: 0, commissionMinor: 800 });

    // November bills the switched-off member normally.
    const [november] = await statements.raise(off.certificationId, NOVEMBER);
    expect(november).toMatchObject({
      month: '2026-11',
      membershipMinor: 4_900,
      amountMinor: 4_900,
    });
  });

  it('refuses the rows the rules forbid', async () => {
    const who = await member();
    const insert = (values: {
      membership: number;
      commission: number;
      credit: number;
      amount: number;
      carried: number;
      status: string;
      month?: string;
    }) =>
      dataSource.query(
        `INSERT INTO partner_statements (certification_id, program_id, business_id, month, currency,
           membership_minor, membership_fee_schedule_id, commission_minor, credit_brought_minor,
           amount_minor, credit_carried_minor, status)
         VALUES ($1, $2, $3, $4, 'CAD', $5::bigint, CASE WHEN $5::bigint > 0 THEN gen_random_uuid() END,
           $6, $7, $8, $9, $10)
         RETURNING id`,
        [
          who.certificationId,
          who.programId,
          who.businessId,
          values.month ?? '2026-07',
          values.membership,
          values.commission,
          values.credit,
          values.amount,
          values.carried,
          values.status,
        ],
      );
    // The arithmetic holds: amount = max(total, 0), carried = min(total, 0).
    await expect(
      insert({
        membership: 100,
        commission: 50,
        credit: 0,
        amount: 100,
        carried: 0,
        status: 'pending',
      }),
    ).rejects.toThrow(/partner_statements_arithmetic_check/u);
    await expect(
      insert({
        membership: 0,
        commission: -50,
        credit: 0,
        amount: 0,
        carried: 0,
        status: 'nothing_due',
      }),
    ).rejects.toThrow(/partner_statements_arithmetic_check/u);
    // A credit is never brought in as a debt.
    await expect(
      insert({
        membership: 0,
        commission: 0,
        credit: 10,
        amount: 10,
        carried: 0,
        status: 'pending',
      }),
    ).rejects.toThrow(/partner_statements_signs_check/u);
    // Nothing is never a charge.
    await expect(
      insert({ membership: 0, commission: 0, credit: 0, amount: 0, carried: 0, status: 'pending' }),
    ).rejects.toThrow(/partner_statements_nothing_due_check/u);
    // A status outside the catalogue.
    await expect(
      insert({ membership: 0, commission: 5, credit: 0, amount: 5, carried: 0, status: 'owed' }),
    ).rejects.toThrow(/partner_statements_status_check/u);

    // One statement per certification, month and currency.
    const [row] = (await insert({
      membership: 0,
      commission: 5,
      credit: 0,
      amount: 5,
      carried: 0,
      status: 'pending',
    })) as Raw[];
    await expect(
      insert({ membership: 0, commission: 7, credit: 0, amount: 7, carried: 0, status: 'pending' }),
    ).rejects.toThrow(/partner_statements_month_unique/u);

    // A commission entry is billed once, and a line is never edited.
    const jobId = await commission(who, [
      { kind: 'charge', amountMinor: 5, at: '2026-06-01T00:00:00Z' },
    ]);
    const [entry] = (await dataSource.query(
      `SELECT id FROM referral_commission_entries WHERE job_id = $1`,
      [jobId],
    )) as Raw[];
    await store.transaction((manager) =>
      store.insertLines(manager, String(row?.['id']), [String(entry?.['id'])]),
    );
    const [other] = (await insert({
      membership: 0,
      commission: 5,
      credit: 0,
      amount: 5,
      carried: 0,
      status: 'pending',
      month: '2026-06',
    })) as Raw[];
    await expect(
      store.transaction((manager) =>
        store.insertLines(manager, String(other?.['id']), [String(entry?.['id'])]),
      ),
    ).rejects.toThrow(/partner_statement_lines_entry_unique/u);
    await expect(
      dataSource.query(`DELETE FROM partner_statement_lines WHERE entry_id = $1`, [entry?.['id']]),
    ).rejects.toThrow(/append-only/u);

    // A billing status outside the catalogue.
    await expect(
      dataSource.query(`UPDATE certifications SET billing_status = 'late' WHERE id = $1`, [
        who.certificationId,
      ]),
    ).rejects.toThrow(/certifications_billing_status_check/u);
  });

  it('answers a payment for a statement that does not exist, or is not a statement, by doing nothing', async () => {
    await expect(
      statements.settled(randomUUID(), 'succeeded', randomUUID()),
    ).resolves.toBeUndefined();
    await expect(
      statements.payByHand(randomUUID(), randomUUID(), PAYER, undefined),
    ).rejects.toBeInstanceOf(PartnerRejectedError);
  });
});
