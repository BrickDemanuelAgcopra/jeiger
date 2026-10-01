/* oxlint-disable no-await-in-loop -- migrations run in order. */
/**
 * Enterprise ads against PostgreSQL with **every migration applied** (P101c ·
 * `ADS-3`; ADR-143): the CHECKs that make a contract's rules database rules,
 * the one-open-contract index, the invoice run under net terms (metered spend
 * by completed period, flat fees by completed month, each claimed once), a
 * declined charge making the contract `past_due` and a paid one lifting it,
 * ending a contract completing its campaigns, and erasure.
 */

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { DataSource, QueryFailedError, type MigrationInterface } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { AdsStore } from '../../src/modules/ads/ads.store.js';
import { AdInvoiceService } from '../../src/modules/ads/billing/ad-invoice.service.js';
import { AdContractService } from '../../src/modules/ads/enterprise/ad-contract.service.js';
import { EnterpriseAdsStore } from '../../src/modules/ads/enterprise/enterprise-ads.store.js';
import { EnterpriseInvoiceService } from '../../src/modules/ads/enterprise/enterprise-invoice.service.js';
import type { AdChargeOutcome } from '../../src/modules/commerce/ad-billing/ad-billing.port.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 10,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const MIGRATIONS_DIR = join(import.meta.dirname, '../../src/migrations');
const ORG = '10c10c10-1111-4000-8000-000000000001';
const OTHER_ORG = '10c10c10-1111-4000-8000-000000000002';
const PAYER = '10c10c10-1111-4000-8000-000000000003';
const ADMIN = '10c10c10-1111-4000-8000-000000000004';
const LOC_A = '10c10c10-1111-4000-8000-0000000000a1';
const BUSINESS = '10c10c10-1111-4000-8000-0000000000b1';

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
let store: EnterpriseAdsStore;
let ads: AdsStore;
let charges: AdChargeOutcome[];
let invoices: AdInvoiceService;
let run: EnterpriseInvoiceService;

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
  store = new EnterpriseAdsStore(dataSource);
  ads = new AdsStore(dataSource);
  invoices = new AdInvoiceService(
    ads,
    { paymentFailed: async () => undefined } as never,
    {
      chargeSaved: async () =>
        charges.shift() ?? { status: 'succeeded', transactionId: crypto.randomUUID() },
    } as never,
    store,
  );
  run = new EnterpriseInvoiceService(store, invoices);
}, 180_000);

afterAll(async () => {
  await dataSource?.destroy();
});

beforeEach(async () => {
  charges = [];
  // The transition log is append-only by trigger, TRUNCATE included (the P79 suite's reset).
  await dataSource.query(`ALTER TABLE ad_campaign_transitions DISABLE TRIGGER USER`);
  await dataSource.query(
    `TRUNCATE ad_contract_fees, ad_daily_stats, ad_campaign_transitions, ad_invoices,
              ad_campaigns, ad_contract_lines, ad_contracts CASCADE`,
  );
  await dataSource.query(`ALTER TABLE ad_campaign_transitions ENABLE TRIGGER USER`);
});

/** An accepted contract with a Showcase CPM line and a Spotlight flat line. */
async function acceptedContract(
  over: {
    period?: 'daily' | 'monthly';
    netDays?: number;
    startsOn?: string;
    endsOn?: string | null;
  } = {},
) {
  const contract = await store.transaction((manager) =>
    store.insertContract(
      manager,
      {
        organizationId: ORG,
        currency: 'GBP',
        timezone: 'Europe/London',
        invoicePeriod: over.period ?? 'monthly',
        netDays: over.netDays ?? 30,
        startsOn: over.startsOn ?? '2026-10-01',
        endsOn: over.endsOn === undefined ? '2027-03-31' : over.endsOn,
        note: null,
        createdBy: ADMIN,
      },
      [
        {
          product: 'showcase',
          pricing: 'cpm',
          priceMinor: 900,
          dailyCapMinor: 5000,
          locationIds: [],
        },
        { product: 'spotlight', pricing: 'flat_monthly', priceMinor: 40_000, locationIds: [LOC_A] },
      ],
    ),
  );
  await store.transaction((manager) =>
    store.patchContract(manager, contract.id, {
      status: 'active',
      billingUserId: PAYER,
      acceptedBy: PAYER,
      acceptedAt: new Date('2026-09-25T10:00:00Z'),
    }),
  );
  const lines = (await store.linesOf([contract.id])).get(contract.id) ?? [];
  const showcase = lines.find((line) => line.product === 'showcase');
  const spotlight = lines.find((line) => line.product === 'spotlight');
  if (showcase === undefined || spotlight === undefined) throw new Error('lines missing');
  return { contract, showcase, spotlight };
}

async function enterpriseCampaign(lineId: string, status = 'active'): Promise<string> {
  const rows = (await dataSource.query(
    `INSERT INTO ad_campaigns (organization_id, contract_line_id, enterprise_product, kind, status,
        name, objective, subject_type, subject_id, placements, targeting, currency, timezone,
        headline, cta, review_status)
     VALUES ($1, $2, 'showcase', 'enterprise', $3, 'Brand', 'traffic', 'organization', $1,
        '{search}', '{}'::jsonb, 'GBP', 'Europe/London', 'Visit', 'view', 'approved')
     RETURNING id`,
    [ORG, lineId, status],
  )) as { id: string }[];
  return rows[0]?.id ?? '';
}

async function spend(campaignId: string, day: string, millis: number): Promise<void> {
  await dataSource.query(
    `INSERT INTO ad_daily_stats (campaign_id, day, placement, impressions, spend_millis)
     VALUES ($1, $2, 'search', 1, $3)`,
    [campaignId, day, millis],
  );
}

async function refusal(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
  } catch (error) {
    if (error instanceof QueryFailedError) {
      return String((error.driverError as { constraint?: string }).constraint ?? error.message);
    }
    throw error;
  }
  throw new Error('expected the database to refuse');
}

describe('the database states the contract’s rules', () => {
  it('refuses a placeholder line, a broken month and a metered line without a cap', async () => {
    const { contract } = await acceptedContract();
    expect(
      await refusal(() =>
        dataSource.query(
          `INSERT INTO ad_contract_lines (contract_id, product, pricing, price_minor, daily_cap_minor)
           VALUES ($1, 'video', 'cpm', 1, 1)`,
          [contract.id],
        ),
      ),
    ).toBe('ad_contract_lines_product_check');
    expect(
      await refusal(() =>
        dataSource.query(
          `INSERT INTO ad_contract_lines (contract_id, product, pricing, price_minor)
           VALUES ($1, 'enhanced_profile', 'cpc', 1)`,
          [contract.id],
        ),
      ),
    ).toBe('ad_contract_lines_cap_check');
    expect(
      await refusal(() =>
        dataSource.query(
          `INSERT INTO ad_contracts (organization_id, currency, timezone, invoice_period, net_days, starts_on)
           VALUES ($1, 'GBP', 'UTC', 'monthly', 0, '2026-10-02')`,
          [OTHER_ORG],
        ),
      ),
    ).toBe('ad_contracts_term_check');
  });

  it('keeps one open contract per organization', async () => {
    await acceptedContract();
    expect(
      await refusal(() =>
        dataSource.query(
          `INSERT INTO ad_contracts (organization_id, currency, timezone, invoice_period, net_days, starts_on)
           VALUES ($1, 'GBP', 'UTC', 'monthly', 0, '2026-12-01')`,
          [ORG],
        ),
      ),
    ).toBe('ad_contracts_open_key');
    expect(await store.openContractOf(ORG)).not.toBeNull();
    expect(await store.openContractOf(OTHER_ORG)).toBeNull();
  });

  it('an enterprise campaign is an organization’s, under a line; nobody else’s is', async () => {
    const { showcase } = await acceptedContract();
    expect(await enterpriseCampaign(showcase.id)).toMatch(/^[0-9a-f-]{36}$/u);
    // An organization buying in the self-serve auction.
    expect(
      await refusal(() =>
        dataSource.query(
          `INSERT INTO ad_campaigns (organization_id, kind, status, name, objective, subject_type,
              subject_id, placements, targeting, bid_model, bid_minor, daily_budget_minor, currency,
              timezone, headline, cta)
           VALUES ($1, 'auction', 'draft', 'x', 'traffic', 'business', $2, '{search}', '{}', 'cpc',
              10, 100, 'GBP', 'UTC', 'x', 'view')`,
          [ORG, LOC_A],
        ),
      ),
    ).toBe('ad_campaigns_enterprise_check');
    // Two owners at once.
    expect(
      await refusal(() =>
        dataSource.query(
          `INSERT INTO ad_campaigns (business_id, organization_id, contract_line_id, enterprise_product,
              kind, status, name, objective, subject_type, subject_id, placements, targeting,
              currency, timezone, headline, cta)
           VALUES ($1, $2, $3, 'showcase', 'enterprise', 'draft', 'x', 'traffic', 'business', $1,
              '{search}', '{}', 'GBP', 'UTC', 'x', 'view')`,
          [BUSINESS, ORG, showcase.id],
        ),
      ),
    ).toBe('ad_campaigns_owner_check');
    // A brand promoted by a Spotlight.
    expect(
      await refusal(() =>
        dataSource.query(
          `INSERT INTO ad_campaigns (organization_id, contract_line_id, enterprise_product, kind,
              status, name, objective, subject_type, subject_id, placements, targeting, currency,
              timezone, headline, cta)
           VALUES ($1, $2, 'spotlight', 'enterprise', 'draft', 'x', 'traffic', 'organization', $1,
              '{home_masonry}', '{}', 'GBP', 'UTC', 'x', 'view')`,
          [ORG, showcase.id],
        ),
      ),
    ).toBe('ad_campaigns_enterprise_check');
  });

  it('an invoice has exactly one owner, and an organization’s names its contract', async () => {
    expect(
      await refusal(() =>
        dataSource.query(
          `INSERT INTO ad_invoices (organization_id, currency, period_start, period_end, amount_minor, spend_millis)
           VALUES ($1, 'GBP', '2026-10-01', '2026-10-31', 1, 1000)`,
          [ORG],
        ),
      ),
    ).toBe('ad_invoices_owner_check');
  });
});

describe('the invoice run, under net terms', () => {
  it('bills a completed month’s spend and flat fee once, due net 30 in the contract’s zone', async () => {
    const { contract, showcase, spotlight } = await acceptedContract();
    const campaignId = await enterpriseCampaign(showcase.id);
    await spend(campaignId, '2026-10-05', 2_500_000);
    await spend(campaignId, '2026-11-03', 1_000_000);

    const at = new Date('2026-11-10T12:00:00Z');
    const raised = await run.raise(contract.id, at);
    expect(raised).toMatchObject({
      organizationId: ORG,
      contractId: contract.id,
      businessId: null,
      billingUserId: PAYER,
      periodStart: '2026-10-01',
      periodEnd: '2026-10-31',
      amountMinor: '42500',
      feesMinor: '40000',
      spendMillis: '2500000',
      status: 'pending',
    });
    // 31 October + 1 + 30 days = 1 December, midnight in London (GMT).
    expect(raised?.dueAt?.toISOString()).toBe('2026-12-01T00:00:00.000Z');
    const fees = (await dataSource.query(
      `SELECT contract_line_id, month, amount_minor::int AS amount FROM ad_contract_fees`,
    )) as { contract_line_id: string; month: string; amount: number }[];
    expect(fees).toEqual([{ contract_line_id: spotlight.id, month: '2026-10', amount: 40_000 }]);

    // Once: a second run owes nothing, and November's spend waits for November to end.
    expect(await run.raise(contract.id, at)).toBeNull();
    const unclaimed = (await dataSource.query(
      `SELECT day::text FROM ad_daily_stats WHERE invoice_id IS NULL`,
    )) as { day: string }[];
    expect(unclaimed).toEqual([{ day: '2026-11-03' }]);

    // Not charged before it is due; charged once it is.
    expect(await store.invoicesDue(at, 10)).toEqual([]);
    const due = await run.run(new Date('2026-12-01T00:00:01Z'));
    expect(due).toMatchObject({ charged: 1, failed: 0 });
    const [paid] = (await dataSource.query(`SELECT status FROM ad_invoices WHERE id = $1`, [
      raised?.id,
    ])) as { status: string }[];
    expect(paid?.status).toBe('paid');
  });

  it('invoices daily periods every completed day, due at once on net 0', async () => {
    const { contract, showcase } = await acceptedContract({ period: 'daily', netDays: 0 });
    const campaignId = await enterpriseCampaign(showcase.id);
    await spend(campaignId, '2026-11-09', 1_234_000);
    await spend(campaignId, '2026-11-10', 9_000_000);
    const raised = await run.raise(contract.id, new Date('2026-11-10T12:00:00Z'));
    // Yesterday's spend, not today's — and October's flat Spotlight fee, a month that has ended.
    expect(raised).toMatchObject({
      periodStart: '2026-10-01',
      periodEnd: '2026-11-09',
      spendMillis: '1234000',
      amountMinor: '41234',
      feesMinor: '40000',
    });
    expect(raised?.dueAt?.toISOString()).toBe('2026-11-10T00:00:00.000Z');
  });

  it('owes no flat fee for the month a contract ended in, nor any after', async () => {
    const { contract } = await acceptedContract();
    await dataSource.query(
      `UPDATE ad_contracts SET status = 'ended', ended_at = '2026-11-15T10:00:00Z' WHERE id = $1`,
      [contract.id],
    );
    const raised = await run.raise(contract.id, new Date('2027-01-20T12:00:00Z'));
    expect(raised?.feesMinor).toBe('40000');
    expect(raised?.periodEnd).toBe('2026-10-31');
    expect(await run.raise(contract.id, new Date('2027-01-20T12:00:00Z'))).toBeNull();
  });

  it('a declined charge makes the contract past due; paying the last failed invoice lifts it', async () => {
    const { contract, showcase } = await acceptedContract({ period: 'daily', netDays: 0 });
    const campaignId = await enterpriseCampaign(showcase.id);
    await spend(campaignId, '2026-11-09', 5_000_000);
    charges.push({ status: 'failed', transactionId: crypto.randomUUID(), code: 'card_declined' });
    const result = await run.run(new Date('2026-11-10T12:00:00Z'));
    expect(result).toMatchObject({ invoices: 1, failed: 1 });
    expect((await store.findContract(contract.id))?.billingStatus).toBe('past_due');

    const [failed] = await store.invoicesOfOrganization(ORG);
    await invoices.settled(failed?.id ?? '', 'succeeded', crypto.randomUUID());
    // A late success of an attempt other than the recorded one changes nothing…
    expect((await store.findContract(contract.id))?.billingStatus).toBe('past_due');
    // …the recorded one pays it.
    await invoices.settled(failed?.id ?? '', 'succeeded', failed?.transactionId ?? '');
    expect((await store.findContract(contract.id))?.billingStatus).toBe('active');
  });
});

describe('ending a contract', () => {
  it('completes what ran, cancels what never did, and leaves the spend to invoice', async () => {
    const { contract, showcase } = await acceptedContract();
    const running = await enterpriseCampaign(showcase.id, 'active');
    const draft = await enterpriseCampaign(showcase.id, 'draft');
    await spend(running, '2026-10-20', 3_000_000);
    const service = new AdContractService(
      store,
      ads,
      { changed: async () => undefined } as never,
      { record: async () => undefined } as never,
      { invalidate: () => undefined } as never,
      {} as never,
      {} as never,
    );
    await service.end(contract.id, 'renegotiating', ADMIN);
    const statuses = (await dataSource.query(
      `SELECT id, status FROM ad_campaigns ORDER BY status`,
    )) as { id: string; status: string }[];
    expect(statuses).toEqual([
      { id: draft, status: 'cancelled' },
      { id: running, status: 'completed' },
    ]);
    expect((await store.findContract(contract.id))?.status).toBe('ended');
    // The open-contract slot is free again, and the October spend is still owed.
    expect(await store.openContractOf(ORG)).toBeNull();
    const raised = await run.raise(contract.id, new Date('2026-11-02T12:00:00Z'));
    expect(raised?.spendMillis).toBe('3000000');
  });

  it('ends an active contract past its term on the daily run, and nothing else', async () => {
    const { contract } = await acceptedContract({ endsOn: '2026-10-31' });
    expect(await store.contractsPastTerm(new Date('2026-10-31T22:00:00Z'), 10)).toEqual([]);
    expect(await store.contractsPastTerm(new Date('2026-11-01T00:30:00Z'), 10)).toEqual([
      contract.id,
    ]);
  });
});

describe('AUTH-6', () => {
  it('erasure removes the billing member’s name and keeps the contract', async () => {
    const { contract } = await acceptedContract();
    const named = await store.transaction((manager) => store.forgetAccount(manager, PAYER));
    expect(named).toBe(1);
    const row = await store.findContract(contract.id);
    expect(row).toMatchObject({ billingUserId: null, acceptedBy: null, status: 'active' });
    expect(await store.contractsAcceptedBy(PAYER)).toEqual([]);
  });
});
