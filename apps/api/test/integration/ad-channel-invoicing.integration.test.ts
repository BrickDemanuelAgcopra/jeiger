/* oxlint-disable no-await-in-loop -- migrations run in order, and fixtures are written one by one. */
/**
 * Invoicing email placements and syndicated spend against real PostgreSQL
 * (every migration), the real ledger and a fake Stripe (TASK-106k · `MON-3`;
 * ADR-169; PRD §12 q1126–q1128).
 *
 * The acceptance:
 *
 * - **invoice arithmetic** — one invoice per advertiser and currency carries
 *   the auction's completed days, every email send group of a completed UTC
 *   day at its booking's frozen per-thousand price, and every syndicated day's
 *   difference from what was billed, each part rounded down on its own; a
 *   send group is billed once, a restated day by its difference, a credit
 *   (a day restated downwards) netted and never refunded; the CHECKs hold;
 * - **decline** — a declined card fails the invoice and makes the advertiser
 *   `past_due`, the standing the candidate cache reads, so its bookings stop
 *   filling and its syndicated campaigns are withdrawn (both read the cache);
 *   paying by hand lifts it.
 */

import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { DataSource, type MigrationInterface } from 'typeorm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { AdInvoiceSplitSchema, AdInvoiceSchema } from '@jeiger/contracts';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { AdChannelInvoicing1789011400000 } from '../../src/migrations/1789011400000-AdChannelInvoicing.js';
import { AdsStore } from '../../src/modules/ads/ads.store.js';
import { toInvoice } from '../../src/modules/ads/ads.views.js';
import { AdInvoiceService } from '../../src/modules/ads/billing/ad-invoice.service.js';
import { EnterpriseAdsStore } from '../../src/modules/ads/enterprise/enterprise-ads.store.js';
import { AdBillingService } from '../../src/modules/commerce/ad-billing/ad-billing.service.js';
import { TransactionRow } from '../../src/modules/commerce/entities/transaction.entity.js';
import { LedgerService } from '../../src/modules/commerce/ledger/ledger.service.js';
import { LedgerStore } from '../../src/modules/commerce/ledger/ledger.store.js';
import { RefundService } from '../../src/modules/commerce/refunds/refund.service.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import type { ConfigStore } from '../../src/modules/config/config-store.service.js';
import { FeeScheduleRowEntity } from '../../src/modules/monetization/entities/fee-schedule.entity.js';
import { FeeResolverService } from '../../src/modules/monetization/fees/fee-resolver.service.js';
import { FeeStore } from '../../src/modules/monetization/fees/fee.store.js';
import { FakeStripeGateway } from '../modules/commerce/support/commerce-fakes.js';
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
/** The nightly run at 02:00 UTC on 6 October bills 5 October and before. */
const NIGHT = new Date('2026-10-06T02:00:00.000Z');
const NEXT_NIGHT = new Date('2026-10-07T02:00:00.000Z');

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

let dataSource: DataSource;
let stripe: FakeStripeGateway;
let ledger: LedgerService;
let store: AdsStore;
let invoices: AdInvoiceService;
const failures: unknown[] = [];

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
    defaultMethodProviderId: async (userId: string) => (userId === PAYER ? 'pm_saved' : null),
    providerIdFor: async (userId: string, methodId: string) =>
      userId === PAYER ? `pm_${methodId.slice(0, 8)}` : null,
    profileFor: async () => ({ country: 'GB' }),
  };
  const adBilling = new AdBillingService(billingMember as never, ledger, refunds, stripe);
  store = new AdsStore(dataSource);
  invoices = new AdInvoiceService(
    store,
    { paymentFailed: async (invoice: unknown) => failures.push(invoice) } as never,
    adBilling,
    new EnterpriseAdsStore(dataSource),
  );
}, 300_000);

// P92a · TASK-092a's acceptance: every row a test left is attributed.
afterEach(async () => {
  await expectEveryTransactionAttributed(dataSource);
});

afterAll(async () => {
  if (dataSource?.isInitialized) await dataSource.destroy();
});

/* -------------------------------------------------------------- fixtures */

/** A business advertiser with a billing member and one auction campaign. */
async function advertiser(): Promise<{ businessId: string; campaignId: string }> {
  const businessId = randomUUID();
  await dataSource.query(
    `INSERT INTO advertisers (business_id, billing_user_id, status) VALUES ($1, $2, 'active')`,
    [businessId, PAYER],
  );
  // The payer's billing country is the ledger row's region (P92a's attribution).
  await dataSource.query(
    `INSERT INTO billing_profiles (user_id, country, currency) VALUES ($1, 'GB', 'GBP')
     ON CONFLICT (user_id) DO NOTHING`,
    [PAYER],
  );
  const [row] = (await dataSource.query(
    `INSERT INTO ad_campaigns (business_id, kind, status, name, objective, subject_type, subject_id,
        placements, targeting, bid_model, bid_minor, daily_budget_minor, currency, timezone, region,
        headline, cta, review_status)
     VALUES ($1, 'auction', 'active', 'Loaves', 'traffic', 'product', $2, '{search}', '{}'::jsonb,
        'cpc', 50, 2000, 'GBP', 'Europe/London', 'GB', 'Fresh bread', 'view', 'approved')
     RETURNING id`,
    [businessId, randomUUID()],
  )) as Raw[];
  return { businessId, campaignId: String(row?.['id']) };
}

async function spend(campaignId: string, day: string, millis: number): Promise<void> {
  await dataSource.query(
    `INSERT INTO ad_daily_stats (campaign_id, day, placement, impressions, clicks, spend_millis)
     VALUES ($1, $2, 'search', 10, 1, $3)`,
    [campaignId, day, millis],
  );
}

let slotSequence = 0;

/** An approved email booking at a per-thousand price, with its send groups. */
async function booking(
  who: { businessId: string; campaignId: string },
  pricePerThousand: number,
): Promise<string> {
  slotSequence += 1;
  const [slot] = (await dataSource.query(
    `INSERT INTO email_ad_slots (template_key, position, name, status)
     VALUES ('marketing.campaign', $1, 'Newsletter', 'open')
     ON CONFLICT (template_key, position) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
    [slotSequence % 2 === 0 ? 'top' : 'bottom'],
  )) as Raw[];
  const [row] = (await dataSource.query(
    `INSERT INTO email_ad_bookings (slot_id, campaign_id, business_id, starts_on, ends_on, max_sends,
        currency, fee_schedule_id, fee_terms_json, price_per_thousand_minor, status, decided_at)
     VALUES ($1, $2, $3, '2026-10-01', '2026-10-31', 1000000, 'GBP', $4, '{"feeType":"fixed"}'::jsonb,
        $5, 'approved', now())
     RETURNING id`,
    [slot?.['id'], who.campaignId, who.businessId, randomUUID(), pricePerThousand],
  )) as Raw[];
  return String(row?.['id']);
}

async function sent(bookingId: string, day: string, recipients: number): Promise<string> {
  await dataSource.query(`UPDATE email_ad_bookings SET sends = sends + $2 WHERE id = $1`, [
    bookingId,
    recipients,
  ]);
  const [row] = (await dataSource.query(
    `INSERT INTO email_ad_sends (booking_id, send_key, day, recipients)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [bookingId, `send-${randomUUID()}`, day, recipients],
  )) as Raw[];
  return String(row?.['id']);
}

let networkId: string | null = null;

async function network(): Promise<string> {
  if (networkId !== null) return networkId;
  const [row] = (await dataSource.query(
    `INSERT INTO ad_networks (key, name, adapter, status, activated_at)
     VALUES ('partner_net', 'Partner Net', 'partner_net', 'active', now()) RETURNING id`,
  )) as Raw[];
  networkId = String(row?.['id']);
  return networkId;
}

/** A network's report of one campaign-day; a second report of the day restates it. */
async function reported(
  campaignId: string,
  day: string,
  grossMinor: number,
  sharePct = 30,
): Promise<void> {
  const share = Math.floor((grossMinor * sharePct) / 100);
  await dataSource.query(
    `INSERT INTO ad_syndication_daily (network_id, campaign_id, day, impressions, clicks, currency,
        gross_minor, fee_schedule_id, fee_terms_json, network_share_minor, net_minor)
     VALUES ($1, $2, $3, 100, 5, 'GBP', $4, $5, '{"feeType":"pct"}'::jsonb, $6, $7)
     ON CONFLICT (network_id, campaign_id, day) DO UPDATE
       SET gross_minor = EXCLUDED.gross_minor, network_share_minor = EXCLUDED.network_share_minor,
           net_minor = EXCLUDED.net_minor, updated_at = now()`,
    [await network(), campaignId, day, grossMinor, randomUUID(), share, grossMinor - share],
  );
}

async function invoicesOf(businessId: string): Promise<Raw[]> {
  return (await dataSource.query(
    `SELECT *, period_start::text AS period_from, period_end::text AS period_to
       FROM ad_invoices WHERE business_id = $1 ORDER BY created_at, id`,
    [businessId],
  )) as Raw[];
}

async function syndicatedLinesOf(campaignId: string): Promise<Raw[]> {
  return (await dataSource.query(
    `SELECT l.* FROM ad_invoice_syndication_lines l
       JOIN ad_syndication_daily d ON d.id = l.daily_id
      WHERE d.campaign_id = $1 ORDER BY l.created_at, l.id`,
    [campaignId],
  )) as Raw[];
}

/* ------------------------------------------------------------------ tests */

describe('the migration', () => {
  it('goes down and up again', async () => {
    const runner = dataSource.createQueryRunner();
    try {
      await new AdChannelInvoicing1789011400000().down(runner);
      const [column] = (await dataSource.query(
        `SELECT count(*)::int AS n FROM information_schema.columns
          WHERE table_name = 'ad_invoices' AND column_name LIKE 'email_%'`,
      )) as Raw[];
      expect(column?.['n']).toBe(0);
      await new AdChannelInvoicing1789011400000().up(runner);
    } finally {
      await runner.release();
    }
  });
});

describe('one invoice, three parts', () => {
  it('bills the auction, the email sends and the syndicated gross of completed days, each rounded down', async () => {
    const who = await advertiser();
    await spend(who.campaignId, '2026-10-05', 12_345_678); // 12 345.678 → 12 345
    const bookingId = await booking(who, 2_500); // £25.00 per thousand sends
    await sent(bookingId, '2026-10-04', 1_500); // 3 750 000 millis
    await sent(bookingId, '2026-10-05', 333); // 832 500 millis
    await sent(bookingId, '2026-10-06', 9_999); // today: not yet
    await reported(who.campaignId, '2026-10-05', 40_000);

    const run = await invoices.run(NIGHT);
    expect(run).toMatchObject({ invoices: 1, failed: 0 });
    const [invoice, ...more] = await invoicesOf(who.businessId);
    expect(more).toEqual([]);
    expect(invoice).toMatchObject({
      currency: 'GBP',
      period_from: '2026-10-04',
      period_to: '2026-10-05',
      spend_millis: '12345678',
      email_millis: '4582500',
      email_minor: '4582',
      syndicated_minor: '40000',
      syndicated_share_minor: '12000',
      amount_minor: String(12_345 + 4_582 + 40_000),
      status: 'paid',
    });

    // The split names every part, and each list sums to the invoice.
    const split = AdInvoiceSplitSchema.parse(invoice?.['split_json']);
    expect(split.lines).toEqual([
      { line: 'cpc', amount: 12_345 },
      { line: 'email', amount: 4_582 },
      { line: 'syndicated', amount: 40_000 },
    ]);
    expect(split.markets).toEqual([{ market: 'GB', amount: 56_927 }]);

    // One ledger row, the auction's stream, the whole amount.
    const transaction = await ledger.findById(String(invoice?.['transaction_id']));
    expect(transaction).toMatchObject({ type: 'ad_spend', amount: 56_927, status: 'succeeded' });

    // The advertiser's view says what part was email and what was networks.
    const row = await store.findInvoice(String(invoice?.['id']));
    expect(AdInvoiceSchema.parse(toInvoice(row!))).toMatchObject({
      amountMinor: 56_927,
      emailMinor: 4_582,
      syndicatedMinor: 40_000,
    });

    // Each completed send group is on the invoice once; today's waits.
    const lines = (await dataSource.query(
      `SELECT recipients, millis FROM ad_invoice_email_lines WHERE invoice_id = $1 ORDER BY recipients`,
      [invoice?.['id']],
    )) as Raw[];
    expect(lines).toEqual([
      { recipients: 333, millis: '832500' },
      { recipients: 1_500, millis: '3750000' },
    ]);
  });

  it('bills nothing twice: a second run the same night raises nothing, the next night bills today’s sends', async () => {
    const who = await advertiser();
    const bookingId = await booking(who, 2_000);
    await sent(bookingId, '2026-10-05', 1_000);
    const today = await sent(bookingId, '2026-10-06', 2_000);
    await invoices.run(NIGHT);
    await invoices.run(NIGHT);
    expect((await invoicesOf(who.businessId)).map((row) => row['amount_minor'])).toEqual(['2000']);

    await invoices.run(NEXT_NIGHT);
    const rows = await invoicesOf(who.businessId);
    expect(rows.map((row) => row['amount_minor'])).toEqual(['2000', '4000']);
    const [claimed] = (await dataSource.query(
      `SELECT invoice_id FROM ad_invoice_email_lines WHERE send_id = $1`,
      [today],
    )) as Raw[];
    expect(claimed?.['invoice_id']).toBe(rows[1]?.['id']);
    // A send group can never be claimed twice.
    await expect(
      dataSource.query(
        `INSERT INTO ad_invoice_email_lines (invoice_id, send_id, booking_id, recipients,
            price_per_thousand_minor, millis)
         VALUES ($1, $2, $3, 2000, 2000, 4000000)`,
        [rows[0]?.['id'], today, bookingId],
      ),
    ).rejects.toThrow(/ad_invoice_email_lines_send_unique/u);
  });

  it('leaves sends worth less than a minor unit to accumulate', async () => {
    const who = await advertiser();
    const bookingId = await booking(who, 3);
    await sent(bookingId, '2026-10-05', 200); // 600 millis: under a penny
    expect(await invoices.run(NIGHT)).toMatchObject({ invoices: 0 });
    expect(await invoicesOf(who.businessId)).toEqual([]);
    await sent(bookingId, '2026-10-06', 200); // 1 200 millis together
    await invoices.run(NEXT_NIGHT);
    const [invoice] = await invoicesOf(who.businessId);
    expect(invoice).toMatchObject({ email_millis: '1200', email_minor: '1', amount_minor: '1' });
  });

  it('bills a restated syndicated day by its difference, and nets a downward restatement without refunding it', async () => {
    const who = await advertiser();
    await reported(who.campaignId, '2026-10-04', 10_000);
    await invoices.run(NIGHT);
    // The network restates the 4th upwards: the next invoice bills 2 000 more.
    await reported(who.campaignId, '2026-10-04', 12_000);
    await invoices.run(NEXT_NIGHT);
    expect((await invoicesOf(who.businessId)).map((row) => row['syndicated_minor'])).toEqual([
      '10000',
      '2000',
    ]);

    // Restated down to 9 000: a credit of 3 000 with nothing to net it against waits.
    await reported(who.campaignId, '2026-10-04', 9_000);
    await invoices.run(new Date('2026-10-08T02:00:00Z'));
    expect(await invoicesOf(who.businessId)).toHaveLength(2);
    expect(
      await store.advertisersWithUnbilled(new Date('2026-10-08T02:00:00Z'), 1_000),
    ).not.toContain(who.businessId);

    // A new day of 5 000 outweighs it: 2 000 is billed, and the lines add up to what is reported.
    await reported(who.campaignId, '2026-10-08', 5_000);
    await invoices.run(new Date('2026-10-09T02:00:00Z'));
    const rows = await invoicesOf(who.businessId);
    expect(rows.map((row) => row['syndicated_minor'])).toEqual(['10000', '2000', '2000']);
    const lines = await syndicatedLinesOf(who.campaignId);
    expect(lines.reduce((sum, line) => sum + Number(line['gross_minor']), 0)).toBe(9_000 + 5_000);
    // Nothing was refunded: no refund row anywhere for this advertiser's invoices.
    const refunds = (await dataSource.query(
      `SELECT count(*)::int AS n FROM transactions t
         JOIN ad_invoices i ON i.transaction_id = t.parent_transaction_id
        WHERE i.business_id = $1 AND t.type = 'refund'`,
      [who.businessId],
    )) as Raw[];
    expect(refunds[0]?.['n']).toBe(0);
  });

  it('holds the parts in the database', async () => {
    const who = await advertiser();
    const insert = (
      amount: number,
      spendMillis: number,
      emailMillis: number,
      emailMinor: number,
      syndicated: number,
    ) =>
      dataSource.query(
        `INSERT INTO ad_invoices (business_id, currency, period_start, period_end, amount_minor,
            spend_millis, email_millis, email_minor, syndicated_minor)
         VALUES ($1, 'GBP', '2026-10-01', '2026-10-01', $2, $3, $4, $5, $6)`,
        [who.businessId, amount, spendMillis, emailMillis, emailMinor, syndicated],
      );
    await expect(insert(10, 5_000, 4_000, 4, 2)).rejects.toThrow(/ad_invoices_parts_check/u);
    await expect(insert(9, 5_000, 4_000, 3, 1)).rejects.toThrow(/ad_invoices_email_check/u);
    await expect(insert(4, 5_000, 0, 0, -1)).rejects.toThrow(/ad_invoices_syndicated_check/u);
    await insert(11, 5_999, 4_000, 4, 2);
    await dataSource.query(`DELETE FROM ad_invoices WHERE business_id = $1`, [who.businessId]);
  });

  it('keeps every claim append-only', async () => {
    const who = await advertiser();
    const bookingId = await booking(who, 1_000);
    await sent(bookingId, '2026-10-05', 1_000);
    await reported(who.campaignId, '2026-10-05', 1_000);
    await invoices.run(NIGHT);
    await expect(
      dataSource.query(`UPDATE ad_invoice_email_lines SET recipients = 1`),
    ).rejects.toThrow(/append-only/u);
    await expect(dataSource.query(`DELETE FROM ad_invoice_syndication_lines`)).rejects.toThrow(
      /append-only/u,
    );
  });
});

describe('a decline', () => {
  it('makes the advertiser past due — the candidate cache’s standing — until the invoice is paid by hand', async () => {
    const who = await advertiser();
    const bookingId = await booking(who, 2_000);
    await sent(bookingId, '2026-10-05', 5_000);
    await reported(who.campaignId, '2026-10-05', 7_000);
    stripe.declineNextWith('card_declined');
    expect(await invoices.run(NIGHT)).toMatchObject({ invoices: 1, failed: 1 });
    const [invoice] = await invoicesOf(who.businessId);
    expect(invoice).toMatchObject({
      status: 'failed',
      last_error: 'card_declined',
      amount_minor: '17000',
    });
    // `past_due` is what `AdCandidateCache` reads: neither the email filler nor the
    // syndication sweep sees this advertiser's campaigns as live any more.
    expect((await store.findAdvertiser(who.businessId))?.status).toBe('past_due');
    expect(failures.length).toBeGreaterThan(0);

    // Nothing re-charges it, and the next night's sends wait on a past-due advertiser's card.
    await invoices.run(NEXT_NIGHT);
    expect((await invoicesOf(who.businessId))[0]).toMatchObject({ status: 'failed', attempts: 1 });

    // Paid by hand, on-session: the browser confirms, and `ad.payment.updated` settles it.
    const paid = await invoices.payByHand(
      who.businessId,
      String(invoice?.['id']),
      PAYER,
      'GB',
      undefined,
    );
    expect(paid.clientSecret).toMatch(/_secret_test$/u);
    await ledger.advance(paid.transactionId, 'succeeded');
    await invoices.settled(String(invoice?.['id']), 'succeeded', paid.transactionId);
    expect((await invoicesOf(who.businessId))[0]).toMatchObject({ status: 'paid' });
    expect((await store.findAdvertiser(who.businessId))?.status).toBe('active');
  });
});
