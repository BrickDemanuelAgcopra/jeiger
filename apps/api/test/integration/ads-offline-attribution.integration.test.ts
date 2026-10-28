/* oxlint-disable no-await-in-loop -- migrations run in order. */
/**
 * Offline attribution against PostgreSQL with **every migration applied**
 * (P101d · `ADS-3`; ADR-144): a unit converts once whichever source hears it
 * first, the advertiser's own id is idempotent, the CHECKs refuse a row the
 * rules forbid, a live number and a live (campaign, location) pair are each
 * one row, a redelivered call is one call, the report's SQL groups by the
 * campaign's day across both tables, and the sweep finds the numbers of
 * campaigns that have ended.
 */

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { DataSource, QueryFailedError, type MigrationInterface } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import {
  AttributionStore,
  type NewOfflineConversion,
} from '../../src/modules/ads/attribution/attribution.store.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 10,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const MIGRATIONS_DIR = join(import.meta.dirname, '../../src/migrations');
const ORG = '10d10d10-1111-4000-8000-000000000001';
const OTHER_ORG = '10d10d10-1111-4000-8000-000000000002';
const LOC_A = '10d10d10-1111-4000-8000-0000000000a1';
const LOC_B = '10d10d10-1111-4000-8000-0000000000a2';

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
let store: AttributionStore;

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
  store = new AttributionStore(dataSource);
}, 180_000);

afterAll(async () => {
  await dataSource?.destroy();
});

beforeEach(async () => {
  await dataSource.query(`ALTER TABLE ad_campaign_transitions DISABLE TRIGGER USER`);
  await dataSource.query(
    `TRUNCATE ad_tracked_calls, ad_tracking_numbers, ad_offline_conversions, ad_conversion_keys,
              ad_campaign_transitions, ad_campaigns, ad_contract_lines, ad_contracts CASCADE`,
  );
  await dataSource.query(`ALTER TABLE ad_campaign_transitions ENABLE TRIGGER USER`);
});

/** An organization's Showcase campaign under an accepted contract. */
async function enterpriseCampaign(status = 'active'): Promise<string> {
  const [contract] = (await dataSource.query(
    `INSERT INTO ad_contracts (organization_id, status, currency, timezone, invoice_period,
        net_days, starts_on, accepted_at)
     VALUES ($1, 'active', 'GBP', 'Europe/London', 'monthly', 30, '2026-11-01', now())
     ON CONFLICT DO NOTHING RETURNING id`,
    [ORG],
  )) as { id: string }[];
  const contractId =
    contract?.id ??
    (
      (await dataSource.query(`SELECT id FROM ad_contracts WHERE organization_id = $1`, [ORG])) as {
        id: string;
      }[]
    )[0]!.id;
  const [line] = (await dataSource.query(
    `INSERT INTO ad_contract_lines (contract_id, product, pricing, price_minor)
     VALUES ($1, 'showcase', 'flat_monthly', 100000)
     ON CONFLICT (contract_id, product) DO UPDATE SET price_minor = EXCLUDED.price_minor
     RETURNING id`,
    [contractId],
  )) as { id: string }[];
  const [campaign] = (await dataSource.query(
    `INSERT INTO ad_campaigns (organization_id, contract_line_id, enterprise_product, kind, status,
        name, objective, subject_type, subject_id, placements, targeting, currency, timezone,
        headline, cta, review_status)
     VALUES ($1, $2, 'showcase', 'enterprise', $3, 'Brand', 'traffic', 'organization', $1,
        '{search}', '{}'::jsonb, 'GBP', 'Europe/London', 'Visit', 'view', 'approved')
     RETURNING id`,
    [ORG, line!.id, status],
  )) as { id: string }[];
  return campaign!.id;
}

function conversion(
  campaignId: string,
  over: Partial<NewOfflineConversion> = {},
): NewOfflineConversion {
  return {
    campaignId,
    organizationId: ORG,
    impressionId: 'AbCdEfGhIjKlMnOpQrStUv',
    source: 'api',
    placement: 'search',
    campaignDay: '2026-11-10',
    locationId: LOC_A,
    externalId: 'order-1',
    occurredAt: new Date('2026-11-10T14:00:00Z'),
    ...over,
  };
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
  return 'accepted';
}

describe('ad_offline_conversions', () => {
  it('credits a unit once, whichever source hears it first', async () => {
    const campaignId = await enterpriseCampaign();
    expect(await store.insertConversion(conversion(campaignId))).toBe(true);
    // The same unit through the API again, under another id: still the one conversion.
    expect(await store.insertConversion(conversion(campaignId, { externalId: 'order-2' }))).toBe(
      false,
    );
    // …or as a store visit.
    expect(
      await store.insertConversion(
        conversion(campaignId, { source: 'store_visit', externalId: null }),
      ),
    ).toBe(false);
    const rows = (await dataSource.query(
      `SELECT count(*)::int AS n FROM ad_offline_conversions`,
    )) as {
      n: number;
    }[];
    expect(rows[0]?.n).toBe(1);
  });

  it('makes the advertiser’s id idempotent per organization, not across organizations', async () => {
    const campaignId = await enterpriseCampaign();
    expect(await store.insertConversion(conversion(campaignId))).toBe(true);
    expect(
      await store.insertConversion(
        conversion(campaignId, { impressionId: 'ZZZZZZZZZZZZZZZZZZZZZZ' }),
      ),
    ).toBe(false);
    expect(
      await store.insertConversion(
        conversion(campaignId, {
          impressionId: 'YYYYYYYYYYYYYYYYYYYYYY',
          organizationId: OTHER_ORG,
        }),
      ),
    ).toBe(true);
  });

  it('refuses an external id on a store visit or a counter code, none on a report, and an unknown source or placement', async () => {
    const campaignId = await enterpriseCampaign();
    const insert = (over: Record<string, unknown>) =>
      refusal(() =>
        dataSource.query(
          `INSERT INTO ad_offline_conversions (campaign_id, organization_id, impression_id, source,
              placement, campaign_day, external_id, occurred_at)
           VALUES ($1, $2, $3, $4, $5, '2026-11-10', $6, now())`,
          [
            campaignId,
            ORG,
            over['impressionId'] ?? 'u1',
            over['source'] ?? 'api',
            over['placement'] ?? 'search',
            over['externalId'] === undefined ? 'x' : over['externalId'],
          ],
        ),
      );
    expect(await insert({ source: 'store_visit' })).toBe('ad_offline_conversions_external_check');
    // P101p · a counter code carries no advertiser id either (q987).
    expect(await insert({ source: 'counter' })).toBe('ad_offline_conversions_external_check');
    expect(await insert({ impressionId: 'u2', source: 'counter', externalId: null })).toBe(
      'accepted',
    );
    expect(await insert({ externalId: null })).toBe('ad_offline_conversions_external_check');
    expect(await insert({ source: 'call', externalId: null })).toBe(
      'ad_offline_conversions_source_check',
    );
    expect(await insert({ placement: 'billboard' })).toBe('ad_offline_conversions_placement_check');
    expect(await insert({})).toBe('accepted');
  });
});

describe('tracking numbers and calls', () => {
  const number = (campaignId: string, over: Record<string, string> = {}) => ({
    organizationId: ORG,
    campaignId,
    businessId: LOC_A,
    number: '+442071230099',
    provider: 'telnyx',
    providerRef: 'PN1',
    ...over,
  });

  it('keeps one live number per E.164 and per campaign and location, and frees both on release', async () => {
    const campaignId = await enterpriseCampaign();
    const first = await store.insertNumber(number(campaignId));
    expect(first).not.toBeNull();
    expect(await store.insertNumber(number(campaignId, { businessId: LOC_B }))).toBeNull();
    expect(await store.insertNumber(number(campaignId, { number: '+442071230098' }))).toBeNull();
    expect(
      await refusal(() =>
        dataSource.query(
          `INSERT INTO ad_tracking_numbers (organization_id, campaign_id, business_id, number,
              provider, provider_ref) VALUES ($1, $2, $3, '020 7123', 'telnyx', 'x')`,
          [ORG, campaignId, LOC_B],
        ),
      ),
    ).toBe('ad_tracking_numbers_number_check');

    expect(await store.markReleased(first!.id)).toBe(true);
    expect(await store.markReleased(first!.id)).toBe(false);
    expect(await store.liveNumberByE164('+442071230099')).toBeNull();
    expect(await store.insertNumber(number(campaignId, { providerRef: 'PN2' }))).not.toBeNull();
    expect(await store.numbersOf({ campaignId })).toHaveLength(2);
    expect(await store.numbersOf({ campaignId, liveOnly: true })).toHaveLength(1);
    expect(await store.numbersOf({ organizationId: OTHER_ORG })).toEqual([]);
  });

  it('finds only the numbers of campaigns that have ended', async () => {
    const running = await enterpriseCampaign('active');
    const ended = await enterpriseCampaign('completed');
    const cancelled = await enterpriseCampaign('cancelled');
    await store.insertNumber(number(running));
    await store.insertNumber(number(ended, { number: '+442071230002', providerRef: 'PN-e' }));
    await store.insertNumber(number(cancelled, { number: '+442071230003', providerRef: 'PN-c' }));
    const found = await store.numbersOfEndedCampaigns(10);
    expect(found.map((row) => row.campaignId).toSorted()).toEqual([ended, cancelled].toSorted());
    expect(found[0]?.providerRef).toMatch(/^PN-/u);
  });

  it('keeps a number released here and not at the provider until the provider takes it (q1011)', async () => {
    const campaignId = await enterpriseCampaign();
    const refused = await store.insertNumber(number(campaignId));
    const live = await store.insertNumber(
      number(campaignId, { businessId: LOC_B, number: '+442071230004', providerRef: 'PN-l' }),
    );
    // Marking the provider's release before the local one is refused by the CHECK and the WHERE.
    await store.markProviderReleased(live!.id);
    expect(await store.numbersAwaitingProvider(10)).toEqual([]);

    expect(await store.markReleased(refused!.id)).toBe(true);
    expect((await store.numbersAwaitingProvider(10)).map((row) => row.id)).toEqual([refused!.id]);
    await store.markProviderReleased(refused!.id);
    expect(await store.numbersAwaitingProvider(10)).toEqual([]);
    await expect(
      dataSource.query(
        `UPDATE ad_tracking_numbers SET provider_released_at = now() WHERE id = $1`,
        [live!.id],
      ),
    ).rejects.toMatchObject({ constraint: 'ad_tracking_numbers_provider_release_check' });
  });

  it('counts a redelivered call once, and reports conversions and calls by the campaign’s day', async () => {
    const campaignId = await enterpriseCampaign();
    const tracked = await store.insertNumber(number(campaignId));
    const call = (callRef: string, day: string) =>
      store.insertCall({
        trackingNumberId: tracked!.id,
        campaignId,
        organizationId: ORG,
        businessId: LOC_A,
        provider: 'telnyx',
        callRef,
        campaignDay: day,
        startedAt: new Date(`${day}T12:00:00Z`),
      });
    expect(await call('CA1', '2026-11-10')).toBe(true);
    expect(await call('CA1', '2026-11-10')).toBe(false);
    expect(await call('CA2', '2026-11-11')).toBe(true);
    await store.setCallDuration('telnyx', 'CA1', 42);
    const durations = (await dataSource.query(
      `SELECT duration_seconds FROM ad_tracked_calls WHERE call_ref = 'CA1'`,
    )) as { duration_seconds: number }[];
    expect(durations[0]?.duration_seconds).toBe(42);

    await store.insertConversion(conversion(campaignId));
    await store.insertConversion(
      conversion(campaignId, {
        impressionId: 'BBBBBBBBBBBBBBBBBBBBBB',
        source: 'store_visit',
        externalId: null,
        campaignDay: '2026-11-12',
      }),
    );
    await store.insertConversion(
      conversion(campaignId, {
        impressionId: 'DDDDDDDDDDDDDDDDDDDDDD',
        source: 'counter',
        externalId: null,
        campaignDay: '2026-11-12',
      }),
    );
    await store.insertConversion(
      conversion(campaignId, {
        impressionId: 'CCCCCCCCCCCCCCCCCCCCCC',
        externalId: 'outside',
        campaignDay: '2026-11-20',
      }),
    );
    expect(await store.figuresBetween(campaignId, '2026-11-10', '2026-11-12')).toEqual([
      { day: '2026-11-10', apiConversions: 1, storeVisits: 0, counterRedemptions: 0, calls: 1 },
      { day: '2026-11-11', apiConversions: 0, storeVisits: 0, counterRedemptions: 0, calls: 1 },
      { day: '2026-11-12', apiConversions: 0, storeVisits: 1, counterRedemptions: 1, calls: 0 },
    ]);
  });
});

describe('ad_conversion_keys', () => {
  it('stores the sealed secret, counts active keys and revokes once, by its organization only', async () => {
    const key = await store.insertKey(ORG, Buffer.from('sealed'), 'acsec_abcd');
    await store.insertKey(ORG, Buffer.from('sealed-2'), 'acsec_efgh');
    expect(await store.activeKeyCount(ORG)).toBe(2);
    expect(await store.revokeKey(OTHER_ORG, key.id)).toBe(false);
    expect(await store.revokeKey(ORG, key.id)).toBe(true);
    expect(await store.revokeKey(ORG, key.id)).toBe(false);
    expect(await store.activeKeyCount(ORG)).toBe(1);
    expect((await store.findKey(key.id))?.secretEncrypted.toString()).toBe('sealed');
    await store.touchKey(key.id, new Date('2026-11-10T12:00:00Z'));
    expect((await store.findKey(key.id))?.lastUsedAt?.toISOString()).toBe(
      '2026-11-10T12:00:00.000Z',
    );
    expect((await store.keysOf(ORG)).map((row) => row.secretHint)).toEqual([
      'acsec_efgh',
      'acsec_abcd',
    ]);
  });
});
