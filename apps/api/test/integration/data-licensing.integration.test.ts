/**
 * Data licensing against a real PostgreSQL with **every** migration applied
 * (TASK-106d · `MON-3`).
 *
 * Real: the store, the five tables and their CHECKs, unique keys and triggers,
 * `admin_audit`, the source registry and **`content`'s review source** reading
 * the real `reviews` table — so a release is made from rows the way production
 * makes it.
 *
 * Faked: the flag, the configuration (every key at its catalogued default,
 * with overrides) and the business lookup.
 *
 * The acceptance: **k-anonymity suppression, no identifier column,
 * consent-withheld people absent.**
 */

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  AdminDataLicenceSchema,
  AdminDatasetSchema,
  configKey,
  DataLicenceSchema,
  DataLicensingConsentSchema,
  DataReleaseContentSchema,
  DataReleaseSchema,
  dataReleaseCsv,
  DatasetSchema,
  type ConfigKey,
  type DataLicenceOffer,
  type DatasetWrite,
} from '@jeiger/contracts';
import { DataSource, type MigrationInterface } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { DataRightsRegistry } from '../../src/infra/data-rights/data-rights.registry.js';
import type { DataRightsContributor } from '../../src/infra/data-rights/data-rights.types.js';
import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { DataLicensing1789011000000 } from '../../src/migrations/1789011000000-DataLicensing.js';
import { DataLicenceBilling1789011300000 } from '../../src/migrations/1789011300000-DataLicenceBilling.js';
import type { DataLicenceBillingPort } from '../../src/modules/commerce/data-licence-billing/data-licence-billing.port.js';
import type { BusinessService } from '../../src/modules/business/listing/business.service.js';
import {
  REVIEW_RATINGS_SOURCE,
  ReviewDatasetSource,
} from '../../src/modules/content/reviews/review-dataset.source.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { ConfigValueUnavailableError } from '../../src/modules/config/config-store.types.js';
import type { FlagsService } from '../../src/modules/flags/flags.service.js';
import { DataLicenceBillingStore } from '../../src/modules/monetization/data-licensing/billing/data-licence-billing.store.js';
import { DataLicenceInvoicesService } from '../../src/modules/monetization/data-licensing/billing/data-licence-invoices.service.js';
import { DataConsentService } from '../../src/modules/monetization/data-licensing/data-consent.service.js';
import { DataLicencesService } from '../../src/modules/monetization/data-licensing/data-licences.service.js';
import { DataLicensingDataRightsContributor } from '../../src/modules/monetization/data-licensing/data-licensing-data-rights.contributor.js';
import { DataLicensingStore } from '../../src/modules/monetization/data-licensing/data-licensing.store.js';
import { DataLicensingRejectedError } from '../../src/modules/monetization/data-licensing/data-licensing.types.js';
import { DataReleasesService } from '../../src/modules/monetization/data-licensing/data-releases.service.js';
import { DatasetSourceRegistry } from '../../src/modules/monetization/data-licensing/dataset-sources.registry.js';
import { DatasetsService } from '../../src/modules/monetization/data-licensing/datasets.service.js';

const MIGRATIONS_DIR = join(import.meta.dirname, '../../src/migrations');

const ADMIN = 'a6d00000-0000-4000-8000-000000000001';
const BILLING = 'a6d00000-0000-4000-8000-000000000002';
const ANALYST = 'a6d00000-0000-4000-8000-000000000003';
/** The licensee: a market-research firm with a listing. */
const FIRM = 'b6d00000-0000-4000-8000-000000000001';
/** Another business, which must see none of FIRM's licences. */
const OTHER = 'b6d00000-0000-4000-8000-000000000002';

/** People who write reviews: `person(1)`, `person(2)`, … */
const person = (n: number): string => `c6d00000-0000-4000-8000-${String(n).padStart(12, '0')}`;
/** Things reviewed. */
const thing = (n: number): string => `e6d00000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const NOW = new Date('2026-10-04T12:00:00.000Z');
const UUID_ANYWHERE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/u;

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 8,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

async function allMigrations(): Promise<MigrationInterface[]> {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => /^\d+-.+\.ts$/u.test(name))
    .toSorted();
  const migrations: MigrationInterface[] = [];
  for (const file of files) {
    // oxlint-disable-next-line no-await-in-loop -- in order, once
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

/** Every key at its catalogued default, with overrides; `k_min` has none until a test writes it. */
const overrides = new Map<string, unknown>();
const config = {
  async get(key: ConfigKey): Promise<unknown> {
    if (overrides.has(key)) return overrides.get(key);
    const fallback = configKey(key)?.default;
    if (fallback !== undefined) return fallback;
    throw new ConfigValueUnavailableError(key);
  },
};

let flagOn = true;
const flags = { isOn: async () => flagOn } as unknown as FlagsService;

const businesses = {
  async get(id: string) {
    if (id !== FIRM && id !== OTHER) throw new Error('No such business.');
    return { id, status: 'published' };
  },
} as unknown as BusinessService;

/**
 * TASK-106j: every licence's invoice is paid at once by a card that always
 * succeeds — invoicing itself is `data-licence-billing.integration.test.ts`'s.
 */
let chargeSequence = 0;
const billing: DataLicenceBillingPort = {
  hasSavedMethod: async () => true,
  chargeSaved: async () => ({
    status: 'succeeded',
    transactionId: `f6d00000-0000-4000-8000-${String((chargeSequence += 1)).padStart(12, '0')}`,
  }),
  checkout: async () => {
    throw new Error('not used here');
  },
  refund: async () => undefined,
  statusOf: async () => 'succeeded',
};

let dataSource: DataSource;
let invoices: DataLicenceInvoicesService;
let store: DataLicensingStore;
let registry: DatasetSourceRegistry;
let datasets: DatasetsService;
let licences: DataLicencesService;
let releases: DataReleasesService;
let consent: DataConsentService;

async function rejection(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (error instanceof DataLicensingRejectedError) return error.reason;
    throw error;
  }
  return 'accepted';
}

/** A published review by `author` of a `kind`, rated `rating`, in a UTC month. */
async function review(
  author: string,
  rating: number,
  month = '2026-09',
  kind = 'business',
  status = 'published',
  target = thing(Math.floor(Math.random() * 1_000_000)),
): Promise<void> {
  await dataSource.query(
    `INSERT INTO reviews (entity_type, entity_id, user_id, rating, status, created_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [kind, target, author, rating, status, `${month}-15T10:00:00Z`],
  );
}

const write = (overrides_: Partial<DatasetWrite> = {}): DatasetWrite => ({
  key: 'review-ratings',
  title: 'Review ratings by month',
  description: 'How many reviews of each rating were written each month.',
  source: REVIEW_RATINGS_SOURCE.key,
  dimensions: ['reviewed', 'month', 'rating'],
  measures: ['reviews'],
  k: 3,
  ...overrides_,
});

async function publishedDataset(overrides_: Partial<DatasetWrite> = {}): Promise<string> {
  const created = await datasets.create(write(overrides_), ADMIN);
  await datasets.transition(created.id, { action: 'publish' }, ADMIN);
  return created.id;
}

const offer = (overrides_: Partial<DataLicenceOffer> = {}): DataLicenceOffer => ({
  delivery: 'export',
  cadence: null,
  startsAt: '2026-09-01T00:00:00.000Z',
  endsAt: '2027-09-01T00:00:00.000Z',
  priceMinor: 250_000,
  currency: 'CAD',
  terms: 'Internal market research only. No resale, no re-identification.',
  ...overrides_,
});

/** A dataset, requested by FIRM, offered and accepted: an active licence. */
async function activeLicence(
  input: { offer?: Partial<DataLicenceOffer>; dataset?: Partial<DatasetWrite> } = {},
): Promise<{ datasetId: string; licenceId: string }> {
  const datasetId = await publishedDataset(input.dataset);
  const delivery = input.offer?.delivery ?? 'export';
  const requested = await licences.request(
    FIRM,
    {
      datasetId,
      purpose: 'Sizing the restaurant market by satisfaction.',
      delivery,
      cadence: input.offer?.cadence ?? null,
    },
    BILLING,
  );
  await licences.offer(requested.id, offer(input.offer), ADMIN);
  await licences.accept(FIRM, requested.id, BILLING, new Date('2026-09-02T00:00:00.000Z'));
  return { datasetId, licenceId: requested.id };
}

beforeAll(async () => {
  dataSource = new DataSource(dataSourceOptionsFrom(env));
  await dataSource.initialize();
  await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');
  const runner = dataSource.createQueryRunner();
  try {
    // oxlint-disable-next-line no-await-in-loop -- migrations run in order
    for (const migration of await allMigrations()) await migration.up(runner);
  } finally {
    await runner.release();
  }
}, 300_000);

afterAll(async () => {
  if (dataSource.isInitialized) await dataSource.destroy();
});

beforeEach(async () => {
  // Releases and downloads are append-only (no TRUNCATE), so each test takes
  // the migration down and up again.
  const runner = dataSource.createQueryRunner();
  try {
    await new DataLicenceBilling1789011300000().down(runner);
    await new DataLicensing1789011000000().down(runner);
    await new DataLicensing1789011000000().up(runner);
    await new DataLicenceBilling1789011300000().up(runner);
  } finally {
    await runner.release();
  }
  await dataSource.query(`DELETE FROM reviews`);
  flagOn = true;
  overrides.clear();
  overrides.set('data_licensing.k_min', 3);
  store = new DataLicensingStore(dataSource);
  registry = new DatasetSourceRegistry();
  new ReviewDatasetSource(dataSource, registry).onModuleInit();
  const audit = new AuditService(dataSource);
  licences = new DataLicencesService(store, audit, flags, businesses, billing);
  invoices = new DataLicenceInvoicesService(
    new DataLicenceBillingStore(dataSource),
    store,
    businesses,
    { can: async () => true } as never,
    billing,
  );
  releases = new DataReleasesService(store, registry, config as never, flags, licences, invoices);
  datasets = new DatasetsService(store, registry, releases, audit);
  consent = new DataConsentService(store, config as never);
});

describe('migration', () => {
  it('goes down and up again', async () => {
    const tables = async () =>
      (
        (await dataSource.query(
          `SELECT table_name FROM information_schema.tables
            WHERE table_name IN ('datasets', 'data_licensing_consents', 'data_licences',
              'data_releases', 'data_release_downloads')
            ORDER BY table_name`,
        )) as { table_name: string }[]
      ).map((row) => row.table_name);
    expect(await tables()).toHaveLength(5);
    const runner = dataSource.createQueryRunner();
    try {
      await new DataLicenceBilling1789011300000().down(runner);
      await new DataLicensing1789011000000().down(runner);
      expect(await tables()).toEqual([]);
      await new DataLicensing1789011000000().up(runner);
      await new DataLicenceBilling1789011300000().up(runner);
    } finally {
      await runner.release();
    }
    expect(await tables()).toHaveLength(5);
  });

  it('refuses an identifier column in a hand-written dataset row', async () => {
    for (const dimensions of [['user_id'], ['id'], ['month', 'author_id_hash']]) {
      // oxlint-disable-next-line no-await-in-loop -- one refusal at a time, each its own statement
      await expect(
        dataSource.query(
          `INSERT INTO datasets (key, title, description, source, dimensions, k)
           VALUES ('x-' || md5(random()::text), 't', 'd', 'content.reviews', $1::text[], 3)`,
          [dimensions],
        ),
      ).rejects.toThrow(/datasets_no_identifier_check/u);
    }
    await dataSource.query(
      `INSERT INTO datasets (key, title, description, source, dimensions, k)
       VALUES ('fine', 't', 'd', 'content.reviews', '{month,paid}', 3)`,
    );
  });
});

/** A source with nothing in it. */
const emptyPage = async () => ({ facts: [], next: null });

describe('the source registry', () => {
  it('refuses a source that declares an identifier, and keeps the ones it accepts', () => {
    const local = new DatasetSourceRegistry();
    expect(
      local.register({
        source: {
          ...REVIEW_RATINGS_SOURCE,
          key: 'content.leaky',
          columns: [
            ...REVIEW_RATINGS_SOURCE.columns,
            { name: 'user_id', role: 'dimension', description: 'who' },
          ],
        },
        page: emptyPage,
      }),
    ).toBe(false);
    expect(local.get('content.leaky')).toBeUndefined();
    expect(local.register({ source: REVIEW_RATINGS_SOURCE, page: emptyPage })).toBe(true);
    expect(local.sources().map((source) => source.key)).toEqual(['content.reviews']);
  });

  it('pages the real reviews table, published reviews only, by the keyset', async () => {
    await Promise.all([1, 2, 3, 4, 5].map(async (n) => review(person(n), 8)));
    await review(person(6), 2, '2026-09', 'business', 'removed');
    await review(person(7), 2, '2026-09', 'business', 'pending');
    const source = registry.get('content.reviews');
    if (source === undefined) throw new Error('not registered');
    const first = await source.page(null, 3);
    expect(first.facts).toHaveLength(3);
    expect(first.next).not.toBeNull();
    const second = await source.page(first.next, 3);
    expect(second.facts).toHaveLength(2);
    expect(second.next).toBeNull();
    const authors = [...first.facts, ...second.facts].map((fact) => fact.subjectId).toSorted();
    expect(authors).toEqual([1, 2, 3, 4, 5].map(person));
    expect(first.facts[0]).toEqual({
      subjectId: expect.any(String),
      dims: { reviewed: 'business', month: '2026-09', rating: '8' },
      measures: { reviews: 1 },
    });
  });
});

describe('the catalogue', () => {
  it('defines a dataset over a registered source, audited, and refuses what does not fit', async () => {
    const created = await datasets.create(write(), ADMIN);
    expect(AdminDatasetSchema.parse(created)).toMatchObject({
      status: 'draft',
      columns: [
        { name: 'reviewed', role: 'dimension' },
        { name: 'month', role: 'dimension' },
        { name: 'rating', role: 'dimension' },
        { name: 'subjects', role: 'subjects' },
        { name: 'reviews', role: 'measure' },
      ],
    });
    expect(await rejection(datasets.create(write(), ADMIN))).toBe('duplicate_key');
    expect(await rejection(datasets.create(write({ key: 'b', source: 'nope.x' }), ADMIN))).toBe(
      'source_unavailable',
    );
    expect(
      await rejection(datasets.create(write({ key: 'c-key', dimensions: ['reviews'] }), ADMIN)),
    ).toBe('invalid');
    const audit = (await dataSource.query(
      `SELECT action FROM admin_audit WHERE entity_type = 'dataset' AND entity_id = $1 ORDER BY at`,
      [created.id],
    )) as { action: string }[];
    expect(audit.map((row) => row.action)).toEqual(['dataset.create']);
  });

  it('edits only a draft, publishes it into the catalogue and retires it out', async () => {
    const created = await datasets.create(write(), ADMIN);
    await datasets.update(created.id, write({ title: 'Ratings' }), ADMIN);
    await datasets.transition(created.id, { action: 'publish' }, ADMIN);
    expect(await rejection(datasets.update(created.id, write(), ADMIN))).toBe('not_published');
    const catalogue = await datasets.catalogue({ after: null, limit: 10 });
    expect(catalogue.items.map((item) => DatasetSchema.parse(item).title)).toEqual(['Ratings']);
    await datasets.transition(created.id, { action: 'retire' }, ADMIN);
    expect((await datasets.catalogue({ after: null, limit: 10 })).items).toEqual([]);
    expect(await rejection(datasets.published(created.id))).toBe('not_found');
    expect(await rejection(datasets.transition(created.id, { action: 'publish' }, ADMIN))).toBe(
      'invalid_transition',
    );
  });
});

describe('the anonymisation (acceptance)', () => {
  /**
   * Three cells in September:
   * - business · 8: people 1–4 (person 1 wrote three of them) → 4 people, 6 reviews;
   * - business · 2: people 5–6 → 2 people, below k = 3;
   * - event · 9: people 7–9 → 3 people, exactly k.
   */
  async function seed(): Promise<void> {
    await review(person(1), 8);
    await review(person(1), 8);
    await review(person(1), 8);
    await Promise.all([
      ...[2, 3, 4].map(async (n) => review(person(n), 8)),
      ...[5, 6].map(async (n) => review(person(n), 2)),
      ...[7, 8, 9].map(async (n) => review(person(n), 9, '2026-09', 'event')),
    ]);
  }

  const everybodyConsents = async (): Promise<void> => {
    await Promise.all([1, 2, 3, 4, 5, 6, 7, 8, 9].map(async (n) => consent.set(person(n), true)));
  };

  it('withholds every cell below k and counts a person once per cell (k-anonymity suppression)', async () => {
    await seed();
    await everybodyConsents();
    const id = await publishedDataset();
    const preview = await datasets.preview(id);
    expect(preview).toEqual({ k: 3, basis: 'opt_in', rowCount: 2, suppressedCells: 1 });

    const { licenceId } = await activeLicence({ dataset: { key: 'second' } });
    const release = await releases.deliver(FIRM, licenceId, ANALYST, NOW);
    const content = await releases.content(FIRM, licenceId, release.id, ANALYST, 'json');
    expect(DataReleaseContentSchema.parse(content).rows).toEqual([
      ['business', '2026-09', '8', 4, 6],
      ['event', '2026-09', '9', 3, 3],
    ]);
    expect(content.release).toMatchObject({ k: 3, rowCount: 2, suppressedCells: 1 });
    for (const row of content.rows) expect(row[3]).toBeGreaterThanOrEqual(3);
  });

  it('never lets a dataset’s k fall below the configured floor, and releases nothing without one', async () => {
    await seed();
    await everybodyConsents();
    const id = await publishedDataset({ k: 2 });
    expect(await datasets.preview(id)).toMatchObject({ k: 3, rowCount: 2, suppressedCells: 1 });
    overrides.set('data_licensing.k_min', 4);
    expect(await datasets.preview(id)).toMatchObject({ k: 4, rowCount: 1, suppressedCells: 2 });
    overrides.delete('data_licensing.k_min');
    expect(await rejection(datasets.preview(id))).toBe('not_configured');
  });

  it('releases no identifier column and no identifier anywhere (no identifier column)', async () => {
    await seed();
    await everybodyConsents();
    const { licenceId } = await activeLicence();
    const release = await releases.deliver(FIRM, licenceId, ANALYST, NOW);
    const [stored] = (await dataSource.query(
      `SELECT columns_json::text AS columns, rows_json::text AS rows FROM data_releases`,
    )) as { columns: string; rows: string }[];
    if (stored === undefined) throw new Error('no release');
    const columns = JSON.parse(stored.columns) as { name: string }[];
    expect(columns.map((column) => column.name)).toEqual([
      'reviewed',
      'month',
      'rating',
      'subjects',
      'reviews',
    ]);
    for (const column of columns) expect(column.name).not.toMatch(/(^|_)id($|_)/u);
    // Not an author, not a review, not a thing reviewed — no uuid at all.
    expect(stored.rows).not.toMatch(UUID_ANYWHERE);
    expect(stored.columns).not.toMatch(UUID_ANYWHERE);
    const content = await releases.content(FIRM, licenceId, release.id, ANALYST, 'csv');
    const csv = dataReleaseCsv(content);
    expect(csv.split('\r\n')[0]).toBe('reviewed,month,rating,subjects,reviews');
    expect(csv).not.toMatch(UUID_ANYWHERE);
  });

  it('counts nobody who never said yes under opt_in, and nobody who said no under either basis (consent-withheld people absent)', async () => {
    await seed();
    const id = await publishedDataset();
    // Nobody has answered: under the shipped basis there is nobody to count.
    expect(await datasets.preview(id)).toMatchObject({
      basis: 'opt_in',
      rowCount: 0,
      suppressedCells: 0,
    });

    await everybodyConsents();
    // Person 4 says no: business · 8 keeps people 1–3, still 3 — but its reviews drop to 5.
    await consent.set(person(4), false);
    // Person 9 says no: event · 9 falls to 2 people and is withheld whole.
    await consent.set(person(9), false);
    const { licenceId } = await activeLicence({ dataset: { key: 'second' } });
    const release = await releases.deliver(FIRM, licenceId, ANALYST, NOW);
    const content = await releases.content(FIRM, licenceId, release.id, ANALYST, 'json');
    expect(content.rows).toEqual([['business', '2026-09', '8', 3, 5]]);
    expect(content.release.suppressedCells).toBe(2);

    // Under opt_out, silence counts and a no still does not.
    overrides.set('data_licensing.consent_basis', 'opt_out');
    await dataSource.query(`DELETE FROM data_licensing_consents WHERE granted`);
    expect(await datasets.preview(id)).toMatchObject({
      basis: 'opt_out',
      rowCount: 1,
      suppressedCells: 2,
    });
    await consent.set(person(4), true);
    await consent.set(person(9), true);
    expect(await datasets.preview(id)).toMatchObject({ rowCount: 2, suppressedCells: 1 });
  });

  it('reads past one page of facts without losing anybody', async () => {
    // 1 001 reviews by 1 001 people in one cell: the source answers in pages of 1 000.
    await dataSource.query(
      `INSERT INTO reviews (entity_type, entity_id, user_id, rating, status, created_at)
       SELECT 'product', gen_random_uuid(), gen_random_uuid(), 5, 'published', '2026-08-03T00:00:00Z'
         FROM generate_series(1, 1001)`,
    );
    overrides.set('data_licensing.consent_basis', 'opt_out');
    const { licenceId } = await activeLicence();
    const release = await releases.deliver(FIRM, licenceId, ANALYST, NOW);
    const content = await releases.content(FIRM, licenceId, release.id, ANALYST, 'json');
    expect(content.rows).toEqual([['product', '2026-08', '5', 1001, 1001]]);
  });
});

describe('licences', () => {
  it('runs request → offer → accept, audits the staff acts and freezes the agreed terms', async () => {
    const datasetId = await publishedDataset();
    const requested = await licences.request(
      FIRM,
      { datasetId, purpose: 'Sizing the restaurant market.', delivery: 'export', cadence: null },
      BILLING,
    );
    expect(DataLicenceSchema.parse(requested)).toMatchObject({
      status: 'requested',
      inForce: false,
    });
    expect(
      await rejection(
        licences.request(
          FIRM,
          { datasetId, purpose: 'A second, parallel request.', delivery: 'export', cadence: null },
          BILLING,
        ),
      ),
    ).toBe('already_licensed');
    // Another business may ask for the same dataset.
    await licences.request(
      OTHER,
      { datasetId, purpose: 'Our own market study.', delivery: 'export', cadence: null },
      BILLING,
    );

    await licences.offer(requested.id, offer({ priceMinor: 100_000 }), ADMIN);
    // A second offer replaces the terms on the table.
    const offered = await licences.offer(requested.id, offer(), ADMIN);
    expect(AdminDataLicenceSchema.parse(offered)).toMatchObject({
      status: 'offered',
      priceMinor: 250_000,
      offeredBy: ADMIN,
    });
    const accepted = await licences.accept(FIRM, requested.id, BILLING);
    expect(accepted).toMatchObject({ status: 'active', inForce: true });
    expect(await rejection(licences.offer(requested.id, offer(), ADMIN))).toBe(
      'invalid_transition',
    );

    await expect(
      dataSource.query(`UPDATE data_licences SET price_minor = 1 WHERE id = $1`, [requested.id]),
    ).rejects.toThrow(/agreed terms never change/u);
    const audit = (await dataSource.query(
      `SELECT action FROM admin_audit WHERE entity_type = 'data_licence' AND entity_id = $1
        ORDER BY at`,
      [requested.id],
    )) as { action: string }[];
    expect(audit.map((row) => row.action)).toEqual(['data_licence.offer', 'data_licence.offer']);
  });

  it('keeps each business to its own licences: another’s is the same 404 as none', async () => {
    const { licenceId } = await activeLicence();
    expect(await rejection(licences.getForBusiness(OTHER, licenceId))).toBe('not_found');
    expect(await rejection(licences.accept(OTHER, licenceId, BILLING))).toBe('not_found');
    expect(await rejection(releases.deliver(OTHER, licenceId, ANALYST, NOW))).toBe('not_found');
    expect((await licences.listForBusiness(OTHER, { after: null, limit: 10 })).items).toEqual([]);
  });

  it('refuses the acts that begin something while switched off, and never withdrawing', async () => {
    const datasetId = await publishedDataset();
    const requested = await licences.request(
      FIRM,
      { datasetId, purpose: 'Sizing the restaurant market.', delivery: 'export', cadence: null },
      BILLING,
    );
    await licences.offer(requested.id, offer(), ADMIN);
    flagOn = false;
    expect(await rejection(licences.accept(FIRM, requested.id, BILLING))).toBe('switched_off');
    expect(
      await rejection(
        licences.request(
          OTHER,
          { datasetId, purpose: 'Our own market study.', delivery: 'export', cadence: null },
          BILLING,
        ),
      ),
    ).toBe('switched_off');
    expect(await licences.withdraw(FIRM, requested.id, BILLING)).toMatchObject({
      status: 'withdrawn',
    });
  });

  it('declines with a note, terminates an active one, and refuses an unpublished dataset', async () => {
    const draft = await datasets.create(write({ key: 'draft-one' }), ADMIN);
    expect(
      await rejection(
        licences.request(
          FIRM,
          {
            datasetId: draft.id,
            purpose: 'Sizing the restaurant market.',
            delivery: 'export',
            cadence: null,
          },
          BILLING,
        ),
      ),
    ).toBe('not_published');

    const datasetId = await publishedDataset();
    const requested = await licences.request(
      FIRM,
      { datasetId, purpose: 'Sizing the restaurant market.', delivery: 'export', cadence: null },
      BILLING,
    );
    expect(await licences.decline(requested.id, 'Purpose too broad.', ADMIN)).toMatchObject({
      status: 'declined',
      decisionNote: 'Purpose too broad.',
      decidedBy: ADMIN,
    });

    const { licenceId } = await activeLicence({ dataset: { key: 'second' } });
    expect(await licences.terminate(licenceId, 'Breach of terms.', ADMIN)).toMatchObject({
      status: 'terminated',
      inForce: false,
    });
    expect(await rejection(releases.deliver(FIRM, licenceId, ANALYST, NOW))).toBe('not_in_force');
  });

  it('expires a licence on the next read, at the end of its term, and never accepts a lapsed offer', async () => {
    const { licenceId } = await activeLicence({
      offer: { endsAt: '2026-10-01T00:00:00.000Z' },
    });
    expect(await rejection(releases.deliver(FIRM, licenceId, ANALYST, NOW))).toBe('not_in_force');
    expect(await licences.getForBusiness(FIRM, licenceId)).toMatchObject({
      status: 'expired',
      endedAt: '2026-10-01T00:00:00.000Z',
    });

    const datasetId = await publishedDataset({ key: 'third' });
    const requested = await licences.request(
      FIRM,
      { datasetId, purpose: 'Sizing the restaurant market.', delivery: 'export', cadence: null },
      BILLING,
    );
    await licences.offer(requested.id, offer({ endsAt: '2026-10-01T00:00:00.000Z' }), ADMIN);
    expect(await rejection(licences.accept(FIRM, requested.id, BILLING, NOW))).toBe(
      'invalid_transition',
    );
  });
});

describe('delivery', () => {
  it('makes an export once, however often and however concurrently it is asked for', async () => {
    overrides.set('data_licensing.consent_basis', 'opt_out');
    await Promise.all([1, 2, 3].map(async (n) => review(person(n), 7)));
    const { licenceId } = await activeLicence();
    // Paid for first (TASK-106j): a racing ask would otherwise meet the charge in flight.
    await invoices.run(NOW);
    const made = await Promise.all(
      Array.from({ length: 5 }, async () => releases.deliver(FIRM, licenceId, ANALYST, NOW)),
    );
    expect(new Set(made.map((release) => release.id)).size).toBe(1);
    expect(DataReleaseSchema.parse(made[0])).toMatchObject({ period: 'export', rowCount: 1 });
    // A later ask answers the same table, even after the data changed.
    await review(person(4), 7);
    const later = await releases.deliver(
      FIRM,
      licenceId,
      ANALYST,
      new Date('2027-01-01T00:00:00.000Z'),
    );
    expect(later.id).toBe(made[0]?.id);
    expect(
      (await dataSource.query(`SELECT count(*)::int AS n FROM data_releases`)) as { n: number }[],
    ).toEqual([{ n: 1 }]);
  });

  it('makes a feed’s release once per period and refuses outside its dates', async () => {
    overrides.set('data_licensing.consent_basis', 'opt_out');
    const { licenceId } = await activeLicence({
      offer: {
        delivery: 'feed',
        cadence: 'monthly',
        startsAt: '2026-09-15T00:00:00.000Z',
        endsAt: '2026-12-01T00:00:00.000Z',
      },
    });
    expect(
      await rejection(releases.deliver(FIRM, licenceId, ANALYST, new Date('2026-09-14T23:59:59Z'))),
    ).toBe('not_in_force');
    const september = await releases.deliver(
      FIRM,
      licenceId,
      ANALYST,
      new Date('2026-09-20T00:00:00Z'),
    );
    const again = await releases.deliver(
      FIRM,
      licenceId,
      ANALYST,
      new Date('2026-09-30T23:00:00Z'),
    );
    const october = await releases.deliver(FIRM, licenceId, ANALYST, NOW);
    expect([september.period, again.period, october.period]).toEqual([
      '2026-09',
      '2026-09',
      '2026-10',
    ]);
    expect(again.id).toBe(september.id);
    expect(october.id).not.toBe(september.id);
    const listed = await releases.listForBusiness(FIRM, licenceId, { after: null, limit: 10 });
    expect(listed.items.map((item) => item.period)).toHaveLength(2);
  });

  it('records every read of a release, keeps releases append-only, and lets erasure only forget the reader', async () => {
    overrides.set('data_licensing.consent_basis', 'opt_out');
    const { licenceId } = await activeLicence();
    const release = await releases.deliver(FIRM, licenceId, ANALYST, NOW);
    await releases.content(FIRM, licenceId, release.id, ANALYST, 'json');
    await releases.content(FIRM, licenceId, release.id, BILLING, 'csv');
    flagOn = false;
    // Switched off: no new release, but what was delivered can still be read.
    await releases.content(FIRM, licenceId, release.id, ANALYST, 'json');
    const audit = await releases.downloads(licenceId, { after: null, limit: 10 });
    // Newest first, by when it was read.
    expect(audit.items.map((item) => [item.userId, item.format])).toEqual([
      [ANALYST, 'json'],
      [BILLING, 'csv'],
      [ANALYST, 'json'],
    ]);
    const firstPage = await releases.downloads(licenceId, { after: null, limit: 2 });
    const secondPage = await releases.downloads(licenceId, {
      after: firstPage.nextAfter,
      limit: 2,
    });
    expect([...firstPage.items, ...secondPage.items].map((item) => item.id)).toEqual(
      audit.items.map((item) => item.id),
    );
    expect(secondPage.nextAfter).toBeNull();

    await expect(dataSource.query(`UPDATE data_releases SET k = 99`)).rejects.toThrow(
      /append-only/u,
    );
    await expect(dataSource.query(`DELETE FROM data_releases`)).rejects.toThrow(/append-only/u);
    await expect(
      dataSource.query(`UPDATE data_release_downloads SET format = 'csv'`),
    ).rejects.toThrow(/append-only/u);
    await expect(dataSource.query(`DELETE FROM data_release_downloads`)).rejects.toThrow(
      /append-only/u,
    );
    await dataSource.query(`UPDATE data_release_downloads SET user_id = NULL WHERE user_id = $1`, [
      BILLING,
    ]);

    flagOn = true;
    const elsewhere = await activeLicence({ dataset: { key: 'second' } });
    expect(
      await rejection(releases.content(FIRM, elsewhere.licenceId, release.id, ANALYST, 'json')),
    ).toBe('not_found');
  });
});

describe('consent and data rights', () => {
  it('answers the basis and whether a release would count me', async () => {
    expect(DataLicensingConsentSchema.parse(await consent.of(person(1)))).toEqual({
      granted: null,
      decidedAt: null,
      basis: 'opt_in',
      included: false,
    });
    expect(await consent.set(person(1), true)).toMatchObject({ granted: true, included: true });
    expect(await consent.set(person(1), false)).toMatchObject({ granted: false, included: false });
    overrides.set('data_licensing.consent_basis', 'opt_out');
    expect(await consent.of(person(2))).toMatchObject({ granted: null, included: true });
  });

  it('exports and erases an account’s answer, downloads and licence acts', async () => {
    let contributor: DataRightsContributor | undefined;
    const rightsRegistry = {
      register(entry: DataRightsContributor) {
        contributor = entry;
      },
    } as unknown as DataRightsRegistry;
    new DataLicensingDataRightsContributor(
      rightsRegistry,
      store,
      new DataLicenceBillingStore(dataSource),
    ).onModuleInit();
    if (contributor === undefined) throw new Error('not registered');

    overrides.set('data_licensing.consent_basis', 'opt_out');
    await consent.set(BILLING, true);
    const { licenceId } = await activeLicence();
    const release = await releases.deliver(FIRM, licenceId, BILLING, NOW);
    await releases.content(FIRM, licenceId, release.id, BILLING, 'json');

    expect(await contributor.exportFor(BILLING)).toMatchObject({
      dataLicensingConsent: { granted: true },
      dataReleasesDownloaded: [{ releaseId: release.id, format: 'json' }],
      dataLicencesActedOn: [{ licenceId, businessId: FIRM, status: 'active' }],
    });
    expect(await contributor.erase(BILLING)).toEqual({
      removed: { data_licensing_consents: 1 },
      retained: {
        'data_release_downloads.user_id': 1,
        'data_licences.*_by': 1,
        'datasets.created_by': 0,
        // TASK-106j: the acceptor paid the export's one invoice.
        'data_licences.payer_user_id': 1,
        'data_licence_invoices.payer_user_id': 1,
      },
    });
    expect(await licences.get(licenceId)).toMatchObject({
      status: 'active',
      requestedBy: null,
      acceptedBy: null,
      offeredBy: ADMIN,
    });
    expect(await contributor.exportFor(BILLING)).toEqual({
      dataLicensingConsent: null,
      dataLicenceInvoicesCharged: [],
      dataReleasesDownloaded: [],
      dataLicencesActedOn: [],
    });
    expect(await contributor.erase(ADMIN)).toMatchObject({
      retained: { 'datasets.created_by': 1 },
    });
  });
});
