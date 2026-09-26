/* oxlint-disable no-await-in-loop -- migrations run in order. */
/**
 * TASK-092h · `MON-5` — ARPU/ARPPU, cohort LTV and the forecast computed from a
 * fixture ledger in PostgreSQL (the acceptance), and the advertising invoice's
 * CPC/CPM and per-market split raised through the real `AdsStore` (q512, q786).
 *
 * The fixture ledger (every sale a `ticket` row, so no subscription machinery
 * is needed to write it):
 *
 * | payer | currency | Jul 2026   | Aug 2026   | Sep 2026   |
 * |-------|----------|------------|------------|------------|
 * | ann   | GBP      | 1000 / 100 | 1000 / 100 | 1000 / 100 |
 * | ben   | GBP      | 500 / 50   |            |            |
 * | cat   | GBP      |            | 300 / 30   |            |
 * | dan   | USD      |            | 2000 / 200 |            |
 *
 * (gross / net). Beside them: a failed charge and a refund, which are not sales,
 * and must move nothing.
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
  AdInvoiceSplitSchema,
  CohortLtvReportSchema,
  RevenueForecastReportSchema,
  UnitEconomicsReportSchema,
  millisToMinor,
  summariseAdRevenue,
} from '@jeiger/contracts';
import { DataSource, type MigrationInterface } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import type { RedisHyperLogLog } from '../../src/infra/redis/redis.types.js';
import {
  ActiveUsersService,
  activeKeyOf,
} from '../../src/modules/analytics/active-users.service.js';
import { AdsStore } from '../../src/modules/ads/ads.store.js';
import { FinanceAnalyticsService } from '../../src/modules/commerce/finance/finance-analytics.service.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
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

/** The union a `PFCOUNT` over several keys answers, over plain sets. */
class FakeHll {
  readonly sets = new Map<string, Set<string>>();
  add(day: string, ...members: string[]): void {
    const set = this.sets.get(activeKeyOf(day)) ?? new Set<string>();
    for (const member of members) set.add(member);
    this.sets.set(activeKeyOf(day), set);
  }
  async pfcount(...keys: string[]): Promise<number> {
    const union = new Set<string>();
    for (const key of keys) for (const member of this.sets.get(key) ?? []) union.add(member);
    return union.size;
  }
  async pfadd(): Promise<number> {
    return 0;
  }
  async expire(): Promise<number> {
    return 1;
  }
}

const ANN = randomUUID();
const BEN = randomUUID();
const CAT = randomUUID();
const DAN = randomUUID();

let dataSource: DataSource;
let hll: FakeHll;
let finance: FinanceAnalyticsService;

async function sale(
  payerId: string,
  currency: 'GBP' | 'USD',
  gross: number,
  net: number,
  at: string,
  status = 'succeeded',
): Promise<string> {
  const rows = await dataSource.query<{ id: string }[]>(
    `INSERT INTO transactions (type, payer_id, amount, fee_amount, currency, stream, surface, region, provider, status, created_at)
     VALUES ('ticket', $1, $2, $3, $4, 'ticket_fee', 'event', 'GB', 'internal', $5, $6)
     RETURNING id`,
    [payerId, gross, net, currency, status, new Date(at)],
  );
  return rows[0]!.id;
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

  const annJuly = await sale(ANN, 'GBP', 1_000, 100, '2026-07-05T10:00:00Z');
  await sale(ANN, 'GBP', 1_000, 100, '2026-08-05T10:00:00Z');
  await sale(ANN, 'GBP', 1_000, 100, '2026-09-05T10:00:00Z');
  await sale(BEN, 'GBP', 500, 50, '2026-07-20T10:00:00Z');
  await sale(CAT, 'GBP', 300, 30, '2026-08-15T10:00:00Z');
  await sale(DAN, 'USD', 2_000, 200, '2026-08-25T10:00:00Z');
  // Not sales: a declined card and a refund of Ann's July purchase.
  await sale(BEN, 'GBP', 9_999, 999, '2026-08-10T10:00:00Z', 'failed');
  await dataSource.query(
    `INSERT INTO transactions (type, payer_id, amount, fee_amount, currency, stream, surface, region, provider, status, parent_transaction_id, created_at)
     VALUES ('refund', $1, 1000, 0, 'GBP', 'ticket_fee', 'admin', 'GB', 'internal', 'succeeded', $2, '2026-08-06T10:00:00Z')`,
    [ANN, annJuly],
  );

  hll = new FakeHll();
  hll.add('2026-08-05', ANN, 'x1', 'x2', 'x3');
  hll.add('2026-08-15', CAT, 'x1', 'x4', 'x5');
  hll.add('2026-08-25', DAN, 'x6', 'x7');
  finance = new FinanceAnalyticsService(
    dataSource,
    new ActiveUsersService(hll as unknown as RedisHyperLogLog),
  );
}, 300_000);

afterAll(async () => {
  await dataSource?.destroy();
});

describe('ARPU/ARPPU/LTV computed from a fixture ledger (TASK-092h)', () => {
  it('gives August its ARPU over ten active accounts and its ARPPU over each currency’s payers', async () => {
    const report = UnitEconomicsReportSchema.parse(
      await finance.unitEconomics({
        from: new Date('2026-08-01T00:00:00Z'),
        to: new Date('2026-09-01T00:00:00Z'),
        now: new Date('2026-08-31T12:00:00Z'),
      }),
    );
    expect(report.activeAccounts).toBe(10);
    expect(report.payingAccounts).toBe(3);
    expect(report.currencies).toEqual([
      {
        currency: 'GBP',
        gross: 1_300,
        net: 130,
        payingAccounts: 2,
        arpu: { gross: 130, net: 13 },
        arppu: { gross: 650, net: 65 },
      },
      {
        currency: 'USD',
        gross: 2_000,
        net: 200,
        payingAccounts: 1,
        arpu: { gross: 200, net: 20 },
        arppu: { gross: 2_000, net: 200 },
      },
    ]);
  });

  it('leaves ARPU blank once the window is older than the active-account keys are kept', async () => {
    const report = await finance.unitEconomics({
      from: new Date('2026-08-01T00:00:00Z'),
      to: new Date('2026-09-01T00:00:00Z'),
      now: new Date('2026-10-15T00:00:00Z'),
    });
    expect(report.activeAccounts).toBeNull();
    expect(report.currencies[0]?.arpu).toEqual({ gross: null, net: null });
    expect(report.currencies[0]?.arppu).toEqual({ gross: 650, net: 65 });
  });

  it('accumulates each first-sale cohort’s revenue per member', async () => {
    const report = CohortLtvReportSchema.parse(
      await finance.cohorts({ fromCohort: '2026-07', toCohort: '2026-08', asOf: '2026-09' }),
    );
    expect(report.cohorts).toEqual([
      {
        cohort: '2026-07',
        currency: 'GBP',
        size: 2,
        months: [
          { offset: 0, gross: 750, net: 75 },
          { offset: 1, gross: 1_250, net: 125 },
          { offset: 2, gross: 1_750, net: 175 },
        ],
      },
      {
        cohort: '2026-08',
        currency: 'GBP',
        size: 1,
        months: [
          { offset: 0, gross: 300, net: 30 },
          { offset: 1, gross: 300, net: 30 },
        ],
      },
      {
        cohort: '2026-08',
        currency: 'USD',
        size: 1,
        months: [
          { offset: 0, gross: 2_000, net: 200 },
          { offset: 1, gross: 2_000, net: 200 },
        ],
      },
    ]);
  });

  it('draws a linear trend through the complete months and projects it', async () => {
    const report = RevenueForecastReportSchema.parse(
      await finance.forecast({ months: 3, horizon: 2, now: new Date('2026-10-15T00:00:00Z') }),
    );
    expect(report.asOf).toBe('2026-10');
    const gbp = report.currencies.find((row) => row.currency === 'GBP');
    // Net 150, 130, 100: slope −25, then 76.7 and 51.7.
    expect(gbp).toEqual({
      currency: 'GBP',
      history: [
        { month: '2026-07', net: 150 },
        { month: '2026-08', net: 130 },
        { month: '2026-09', net: 100 },
      ],
      projection: [
        { month: '2026-10', net: 77 },
        { month: '2026-11', net: 52 },
      ],
      slope: -25,
    });
    // USD's quiet July and September are measured zeros the line is drawn through.
    expect(report.currencies.find((row) => row.currency === 'USD')?.history).toEqual([
      { month: '2026-07', net: 0 },
      { month: '2026-08', net: 200 },
      { month: '2026-09', net: 0 },
    ]);
  });
});

describe('the advertising invoice split (q512, q786)', () => {
  it('is frozen on the invoice when it is raised, and the paid invoices are reported by line and market', async () => {
    const store = new AdsStore(dataSource);
    const business = randomUUID();
    const campaign = async (bidModel: 'cpc' | 'cpm', region: string | null): Promise<string> => {
      const id = randomUUID();
      await dataSource.query(
        `INSERT INTO ad_campaigns (id, business_id, kind, status, name, objective, subject_type, subject_id,
           placements, targeting, bid_model, bid_minor, daily_budget_minor, currency, timezone, region, headline, cta)
         VALUES ($1, $2, 'auction', 'active', 'p92h', $3, 'product', $4, '{search}', '{}',
           $5, 10, 1000, 'EUR', 'UTC', $6, 'An ad', $7)`,
        [id, business, AD_OBJECTIVES[0], randomUUID(), bidModel, region, AD_CTA_KEYS[0]],
      );
      return id;
    };
    const stats = async (campaignId: string, spendMillis: number) =>
      dataSource.query(
        `INSERT INTO ad_daily_stats (campaign_id, day, placement, impressions, spend_millis)
         VALUES ($1, '2026-09-20', 'search', 100, $2)`,
        [campaignId, spendMillis],
      );
    await stats(await campaign('cpc', 'GB'), 600_000);
    await stats(await campaign('cpm', 'GB'), 200_300);
    await stats(await campaign('cpm', null), 200_700);

    const [invoice] = await store.transaction((manager) =>
      store.invoiceUnbilled(
        manager,
        business,
        null,
        new Date('2026-09-22T00:00:00Z'),
        millisToMinor,
      ),
    );
    expect(invoice?.amountMinor).toBe('1001');
    const [row] = await dataSource.query<{ split_json: unknown }[]>(
      `SELECT split_json FROM ad_invoices WHERE id = $1`,
      [invoice!.id],
    );
    expect(AdInvoiceSplitSchema.parse(row!.split_json)).toEqual({
      lines: [
        { line: 'cpc', amount: 600 },
        { line: 'cpm', amount: 401 },
      ],
      markets: [
        { market: 'GB', amount: 800 },
        { market: null, amount: 201 },
      ],
    });

    // An invoice from before TASK-092h carries no split.
    await dataSource.query(
      `INSERT INTO ad_invoices (business_id, currency, period_start, period_end, amount_minor, spend_millis, status, paid_at)
       VALUES ($1, 'EUR', '2026-09-01', '2026-09-01', 99, 99000, 'paid', '2026-09-22T12:00:00Z')`,
      [business],
    );
    await dataSource.query(
      `UPDATE ad_invoices SET status = 'paid', paid_at = '2026-09-22T12:00:00Z' WHERE id = $1`,
      [invoice!.id],
    );
    const paid = await store.paidInvoicesBetween(
      new Date('2026-09-22T00:00:00Z'),
      new Date('2026-09-23T00:00:00Z'),
    );
    expect(summariseAdRevenue(paid)).toEqual([
      {
        currency: 'EUR',
        invoiced: 1_100,
        lines: [
          { line: 'cpc', amount: 600 },
          { line: 'cpm', amount: 401 },
        ],
        markets: [
          { market: 'GB', amount: 800 },
          { market: null, amount: 201 },
        ],
        unsplit: 99,
      },
    ]);
  });
});
