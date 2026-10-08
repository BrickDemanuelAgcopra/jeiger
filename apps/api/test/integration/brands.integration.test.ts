/**
 * White-label brands and **tenant isolation** — TASK-107a's acceptance (`MON-4`;
 * ADR-011), against real PostgreSQL with every migration applied.
 *
 * Everything that decides isolation is real: the registry and domain services,
 * the directory, `BrandContextMiddleware` (driven the way Nest drives it — the
 * handler is whatever runs inside `next`), the ambient brand scope,
 * `ConfigStore` and `FlagsService` over their real tables, `admin_audit`, and
 * the partner registry's `BRAND_PARTNERS` provider. Redis is an in-memory
 * stand-in (no suite here is about Redis), and DNS is a table the test writes.
 *
 * What is proved:
 *
 * - **host isolation** — a request resolves to a brand only by a verified
 *   domain of an active brand, or by a header naming an active brand; a header
 *   disagreeing with the host, or naming nothing open, is refused; the switch
 *   off resolves nothing; an unreadable directory is 503, never the core;
 * - **config isolation** — a brand's rows answer its own requests and nobody
 *   else's, interleaved requests never see each other's brand, and work outside
 *   a request is the core;
 * - **flag isolation** — a brand-only flag and a brand's switched-off features
 *   hold for that brand alone, through `isOn`, `evaluateAll` and
 *   `allowsFeature` (the `can()` step);
 * - **operator isolation** — a business reaches only the brands its own
 *   `brand` partner operates (another's is `not_found`, like none), writes only
 *   the theme keys, and its writes land in its brand's scope alone;
 * - the database's own rules (slug frozen, retired frozen, hostnames unique and
 *   well-formed), the audit trail, and the migration's `down`.
 */

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  BRAND_HEADER,
  BrandDomainSchema,
  BrandPresentationSchema,
  BrandSchema,
  type DomainEventEnvelope,
} from '@jeiger/contracts';
import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { DataSource, type MigrationInterface } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { currentBrand } from '../../src/common/brand-scope.js';
import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import type { EventBusPublisher } from '../../src/infra/event-bus/event-bus.publisher.js';
import type { RedisMultiKeyValue } from '../../src/infra/redis/redis.types.js';
import { WhiteLabelBrands1789011500000 } from '../../src/migrations/1789011500000-WhiteLabelBrands.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { ConfigStore } from '../../src/modules/config/config-store.service.js';
import { ConfigSetting } from '../../src/modules/config/entities/config-setting.entity.js';
import { EarlyAccessRegistry } from '../../src/modules/flags/early-access.registry.js';
import { FeatureFlag } from '../../src/modules/flags/entities/feature-flag.entity.js';
import { FlagsService } from '../../src/modules/flags/flags.service.js';
import { AffiliatesStore } from '../../src/modules/monetization/affiliates/affiliates.store.js';
import { BrandPartnersProvider } from '../../src/modules/monetization/affiliates/brand-partners.provider.js';
import {
  BrandContextMiddleware,
  type BrandAwareRequest,
} from '../../src/modules/monetization/brands/brand-context.middleware.js';
import {
  BRAND_DIRECTORY_CACHE_KEY,
  BrandDirectory,
} from '../../src/modules/monetization/brands/brand-directory.service.js';
import { BrandDomainsService } from '../../src/modules/monetization/brands/brand-domains.service.js';
import { BrandSettingsService } from '../../src/modules/monetization/brands/brand-settings.service.js';
import { BrandsService } from '../../src/modules/monetization/brands/brands.service.js';
import { BrandsStore } from '../../src/modules/monetization/brands/brands.store.js';
import {
  BrandRejectedError,
  type BrandRow,
  type BrandsRedis,
  type DomainTxtResolver,
} from '../../src/modules/monetization/brands/brands.types.js';

const MIGRATIONS_DIR = join(import.meta.dirname, '../../src/migrations');

const ADMIN = 'a7a00000-0000-4000-8000-000000000001';
const OPERATOR = 'a7a00000-0000-4000-8000-000000000002';
/** Acme's operator business. */
const ACME_CO = 'b7a00000-0000-4000-8000-000000000001';
/** Zenith's operator business. */
const ZENITH_CO = 'b7a00000-0000-4000-8000-000000000002';
/** A business that is an affiliate partner, not a brand's. */
const AFFILIATE_CO = 'b7a00000-0000-4000-8000-000000000003';
/** A business that is no partner at all. */
const STRANGER_CO = 'b7a00000-0000-4000-8000-000000000004';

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

/** Redis as the config and flag caches use it. */
class MemoryCache implements RedisMultiKeyValue {
  readonly store = new Map<string, string>();
  async mget(...keys: string[]): Promise<(string | null)[]> {
    return keys.map((key) => this.store.get(key) ?? null);
  }
  async set(key: string, value: string): Promise<'OK'> {
    this.store.set(key, value);
    return 'OK';
  }
  async del(...keys: string[]): Promise<number> {
    let removed = 0;
    for (const key of keys) if (this.store.delete(key)) removed += 1;
    return removed;
  }
}

/** Redis as the brand directory uses it. */
class DirectoryRedis implements BrandsRedis {
  readonly values = new Map<string, string>();
  async get(key: string): Promise<string | null> {
    return this.values.get(key) ?? null;
  }
  async set(key: string, value: string): Promise<'OK'> {
    this.values.set(key, value);
    return 'OK';
  }
  async del(key: string): Promise<number> {
    return this.values.delete(key) ? 1 : 0;
  }
}

/** DNS as a table: name → TXT records. A missing name answers `ENOTFOUND`. */
const txt = new Map<string, string[][]>();
const dns: DomainTxtResolver = {
  async resolveTxt(name: string): Promise<string[][]> {
    const records = txt.get(name);
    if (records === undefined) {
      throw Object.assign(new Error(`queryTxt ENOTFOUND ${name}`), { code: 'ENOTFOUND' });
    }
    return records;
  },
};

const noPublisher = {
  publish: async (input: { topic: string }) => ({
    envelope: input as unknown as DomainEventEnvelope,
    streamId: '1-0',
  }),
} as unknown as EventBusPublisher;

let dataSource: DataSource;
let config: ConfigStore;
let flags: FlagsService;
let directoryRedis: DirectoryRedis;
let directory: BrandDirectory;
let brands: BrandsService;
let domains: BrandDomainsService;
let settings: BrandSettingsService;
let middleware: BrandContextMiddleware;

/** Partner ids by business. */
const partnerOf: Record<string, string> = {};

async function partner(
  kind: 'affiliate' | 'brand' | 'integration',
  businessId: string,
  state = 'active',
): Promise<string> {
  const rows: { id: string }[] = await dataSource.query(
    `INSERT INTO partners (kind, name, country, business_id, state)
     VALUES ($1, $2, 'GB', $3, $4) RETURNING id`,
    [kind, `Partner of ${businessId.slice(-4)}`, businessId, state],
  );
  const id = (rows[0] as { id: string }).id;
  partnerOf[businessId] = id;
  return id;
}

async function switchOn(key: 'white_label' | 'calls' | 'rps_challenge', targeting = {}) {
  await flags.set(key, { state: 'enabled', rolloutPct: 0, targeting }, ADMIN);
}

async function openBrand(slug: string, operatorBusiness: string): Promise<BrandRow> {
  const created = await brands.create(
    {
      slug,
      name: `${slug[0]?.toUpperCase() ?? ''}${slug.slice(1)}`,
      operatorPartnerId: partnerOf[operatorBusiness] ?? '',
      defaultCountry: 'GB',
    },
    ADMIN,
  );
  await brands.transition(created.id, { action: 'activate', reason: null }, ADMIN);
  return brands.row(created.id);
}

async function verifiedDomain(brand: BrandRow, hostname: string): Promise<string> {
  const domain = await domains.add(brand, hostname, OPERATOR);
  txt.set(domain.challengeName, [[domain.challengeValue]]);
  await domains.verify(brand, domain.id, OPERATOR);
  return domain.id;
}

/**
 * One request through the middleware, the way Nest runs one: the handler is
 * whatever `next` starts, so `probe` runs inside the brand scope the
 * middleware opened — or does not run, when the middleware refuses.
 */
async function request<T>(
  where: { readonly host?: string; readonly header?: string },
  probe: () => Promise<T>,
): Promise<{ readonly brand: string | null; readonly value: T }> {
  const incoming: BrandAwareRequest = {
    ...(where.host === undefined ? {} : { hostname: where.host }),
    headers: where.header === undefined ? {} : { [BRAND_HEADER]: where.header },
  };
  let handled: Promise<T> | undefined;
  await middleware.use(incoming, {}, () => {
    handled = probe();
  });
  if (handled === undefined) throw new Error('the middleware never called next');
  return { brand: incoming.brand?.slug ?? null, value: await handled };
}

const siteName = (): Promise<string> => config.get('site.name');

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function rejection(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (error instanceof BrandRejectedError) return error.reason;
    throw error;
  }
  throw new Error('expected a refusal');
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
  const runner = dataSource.createQueryRunner();
  try {
    await new WhiteLabelBrands1789011500000().down(runner);
    await new WhiteLabelBrands1789011500000().up(runner);
  } finally {
    await runner.release();
  }
  // Partners have no append-only rows here; the brands that referenced them are gone.
  await dataSource.query(`DELETE FROM partners`);
  await dataSource.query(`DELETE FROM config WHERE scope <> 'global'`);
  // One test changes the core's name; every test starts from the seeded default.
  await dataSource.query(
    `UPDATE config SET value_json = '"JEIGER"'::jsonb WHERE key = 'site.name' AND scope = 'global'`,
  );
  await dataSource.query(`DELETE FROM feature_flags`);
  txt.clear();

  const audit = new AuditService(dataSource);
  const cache = new MemoryCache();
  config = new ConfigStore(dataSource.getRepository(ConfigSetting), dataSource, cache, audit);
  flags = new FlagsService(
    dataSource.getRepository(FeatureFlag),
    dataSource,
    cache,
    audit,
    noPublisher,
    new EarlyAccessRegistry(),
    config,
  );
  const store = new BrandsStore(dataSource);
  directoryRedis = new DirectoryRedis();
  directory = new BrandDirectory(store, directoryRedis);
  const brandPartners = new BrandPartnersProvider(new AffiliatesStore(dataSource));
  brands = new BrandsService(store, directory, audit, flags, brandPartners);
  domains = new BrandDomainsService(store, brands, directory, audit, dns);
  settings = new BrandSettingsService(config);
  middleware = new BrandContextMiddleware(flags, directory);

  await partner('brand', ACME_CO);
  await partner('brand', ZENITH_CO);
  await partner('affiliate', AFFILIATE_CO);
  await switchOn('white_label');
});

/* ======================================================================== */

describe('the migration', () => {
  it('goes down and up again', async () => {
    const runner = dataSource.createQueryRunner();
    try {
      await new WhiteLabelBrands1789011500000().down(runner);
      const gone: unknown[] = await dataSource.query(`SELECT to_regclass('brands') AS t`);
      expect(gone).toEqual([{ t: null }]);
      await new WhiteLabelBrands1789011500000().up(runner);
    } finally {
      await runner.release();
    }
  });

  it('freezes a slug, freezes a retired brand, and asks a reason to take one down', async () => {
    const acme = await openBrand('acme', ACME_CO);
    await expect(
      dataSource.query(`UPDATE brands SET slug = 'acme2' WHERE id = $1`, [acme.id]),
    ).rejects.toThrow(/never changes/u);
    await expect(
      dataSource.query(`UPDATE brands SET state = 'suspended' WHERE id = $1`, [acme.id]),
    ).rejects.toThrow(/brands_down_has_reason/u);
    await brands.transition(acme.id, { action: 'retire', reason: 'Wound up.' }, ADMIN);
    await expect(
      dataSource.query(`UPDATE brands SET name = 'Back' WHERE id = $1`, [acme.id]),
    ).rejects.toThrow(/retired brand never changes/u);
  });

  it('refuses a malformed slug or hostname, a second claim, and a verified name with no instant', async () => {
    await expect(
      dataSource.query(
        `INSERT INTO brands (slug, name, operator_partner_id, default_country)
         VALUES ('Acme', 'A', $1, 'GB')`,
        [partnerOf[ACME_CO]],
      ),
    ).rejects.toThrow(/brands_slug_shape/u);
    const acme = await openBrand('acme', ACME_CO);
    for (const bad of ['Date.acme.com', 'localhost', '10.0.0.1', 'a..b', 'x.com.']) {
      // oxlint-disable-next-line no-await-in-loop -- one refusal at a time
      await expect(
        dataSource.query(
          `INSERT INTO brand_domains (brand_id, hostname, token) VALUES ($1, $2, $3)`,
          [acme.id, bad, 'a'.repeat(32)],
        ),
        bad,
      ).rejects.toThrow(/brand_domains_hostname_shape/u);
    }
    await expect(
      dataSource.query(
        `INSERT INTO brand_domains (brand_id, hostname, token, state) VALUES ($1, 'a.example', $2, 'verified')`,
        [acme.id, 'a'.repeat(32)],
      ),
    ).rejects.toThrow(/brand_domains_verified_has_instant/u);
  });
});

/* ======================================================================== */

describe('the registry', () => {
  it('registers a draft only for a live brand partner, under a slug never used before', async () => {
    expect(
      await rejection(
        brands.create(
          {
            slug: 'aff',
            name: 'Aff',
            operatorPartnerId: partnerOf[AFFILIATE_CO] ?? '',
            defaultCountry: 'GB',
          },
          ADMIN,
        ),
      ),
    ).toBe('not_brand_partner');

    const acme = await brands.create(
      {
        slug: 'acme',
        name: 'Acme',
        operatorPartnerId: partnerOf[ACME_CO] ?? '',
        defaultCountry: 'GB',
      },
      ADMIN,
    );
    expect(BrandSchema.parse(acme).state).toBe('draft');
    await brands.transition(acme.id, { action: 'retire', reason: 'Never launched.' }, ADMIN);
    expect(
      await rejection(
        brands.create(
          {
            slug: 'acme',
            name: 'Acme 2',
            operatorPartnerId: partnerOf[ZENITH_CO] ?? '',
            defaultCountry: 'GB',
          },
          ADMIN,
        ),
      ),
    ).toBe('slug_taken');
  });

  it('opens a brand only while its partner is active, and audits every move', async () => {
    const draft = await brands.create(
      {
        slug: 'acme',
        name: 'Acme',
        operatorPartnerId: partnerOf[ACME_CO] ?? '',
        defaultCountry: 'GB',
      },
      ADMIN,
    );
    await dataSource.query(
      `UPDATE partners SET state = 'suspended', state_reason = 'x' WHERE id = $1`,
      [partnerOf[ACME_CO]],
    );
    expect(
      await rejection(brands.transition(draft.id, { action: 'activate', reason: null }, ADMIN)),
    ).toBe('partner_not_active');
    await dataSource.query(
      `UPDATE partners SET state = 'active', state_reason = NULL WHERE id = $1`,
      [partnerOf[ACME_CO]],
    );
    await brands.transition(draft.id, { action: 'activate', reason: null }, ADMIN);
    expect(
      await rejection(brands.transition(draft.id, { action: 'suspend', reason: null }, ADMIN)),
    ).toBe('reason_required');
    expect(
      await rejection(brands.transition(draft.id, { action: 'activate', reason: null }, ADMIN)),
    ).toBe('invalid_transition');

    const audits: { action: string }[] = await dataSource.query(
      `SELECT action FROM admin_audit WHERE entity_type = 'brand' AND entity_id = $1`,
      [draft.id],
    );
    // The refused moves wrote nothing.
    expect(audits.map((row) => row.action).toSorted()).toEqual([
      'brand.create',
      'brand.transition',
    ]);
  });

  it('adds nothing while the switch is off, and keeps what exists readable', async () => {
    const acme = await openBrand('acme', ACME_CO);
    await flags.set('white_label', { state: 'disabled', rolloutPct: 0, targeting: {} }, ADMIN);
    expect(
      await rejection(
        brands.create(
          {
            slug: 'zenith',
            name: 'Z',
            operatorPartnerId: partnerOf[ZENITH_CO] ?? '',
            defaultCountry: 'GB',
          },
          ADMIN,
        ),
      ),
    ).toBe('switched_off');
    expect(await rejection(domains.add(acme, 'date.acme.com', OPERATOR))).toBe('switched_off');
    expect((await brands.get(acme.id)).state).toBe('active');
    expect((await settings.settings(acme)).items).toHaveLength(4);
  });
});

/* ======================================================================== */

describe('domains', () => {
  it('verifies a name only when its TXT challenge is published, and only that token', async () => {
    const acme = await openBrand('acme', ACME_CO);
    const domain = BrandDomainSchema.parse(await domains.add(acme, 'date.acme.com', OPERATOR));
    expect(domain.state).toBe('pending');
    expect(domain.challengeName).toBe('_jeiger-verify.date.acme.com');

    expect(await rejection(domains.verify(acme, domain.id, OPERATOR))).toBe('not_verified');
    txt.set(domain.challengeName, [['jeiger-verify=somebody-elses-token-000000']]);
    expect(await rejection(domains.verify(acme, domain.id, OPERATOR))).toBe('not_verified');
    txt.set(domain.challengeName, [['v=spf1 -all'], [domain.challengeValue]]);
    const verified = await domains.verify(acme, domain.id, OPERATOR);
    expect(verified.state).toBe('verified');
    expect(verified.verifiedAt).not.toBeNull();
  });

  it('gives a hostname to one brand at a time, and frees it when removed', async () => {
    const acme = await openBrand('acme', ACME_CO);
    const zenith = await openBrand('zenith', ZENITH_CO);
    const claimed = await domains.add(acme, 'date.shared.com', OPERATOR);
    expect(await rejection(domains.add(zenith, 'date.shared.com', OPERATOR))).toBe(
      'hostname_taken',
    );
    await domains.remove(acme, claimed.id, OPERATOR);
    expect((await domains.add(zenith, 'date.shared.com', OPERATOR)).brandId).toBe(zenith.id);
  });

  it('treats another brand’s domain as no domain', async () => {
    const acme = await openBrand('acme', ACME_CO);
    const zenith = await openBrand('zenith', ZENITH_CO);
    const theirs = await domains.add(zenith, 'go.zenith.com', OPERATOR);
    txt.set(theirs.challengeName, [[theirs.challengeValue]]);
    expect(await rejection(domains.verify(acme, theirs.id, OPERATOR))).toBe('not_found');
    expect(await rejection(domains.remove(acme, theirs.id, OPERATOR))).toBe('not_found');
    expect((await domains.list(acme)).items).toEqual([]);
  });
});

/* ======================================================================== */

describe('tenant isolation: which brand a request is for', () => {
  it('resolves a verified domain of an active brand, and nothing else', async () => {
    const acme = await openBrand('acme', ACME_CO);
    await verifiedDomain(acme, 'date.acme.com');
    await domains.add(acme, 'pending.acme.com', OPERATOR);

    expect((await request({ host: 'date.acme.com' }, siteName)).brand).toBe('acme');
    expect((await request({ host: 'DATE.ACME.COM' }, siteName)).brand).toBe('acme');
    expect((await request({ host: 'pending.acme.com' }, siteName)).brand).toBeNull();
    expect((await request({ host: 'api.jeiger.app' }, siteName)).brand).toBeNull();
    expect((await request({}, siteName)).brand).toBeNull();
  });

  it('stops resolving a brand the moment it is taken down, and never a retired one', async () => {
    const acme = await openBrand('acme', ACME_CO);
    await verifiedDomain(acme, 'date.acme.com');
    expect((await request({ host: 'date.acme.com' }, siteName)).brand).toBe('acme');
    expect(directoryRedis.values.has(BRAND_DIRECTORY_CACHE_KEY)).toBe(true);

    await brands.transition(acme.id, { action: 'suspend', reason: 'Unpaid.' }, ADMIN);
    expect(directoryRedis.values.has(BRAND_DIRECTORY_CACHE_KEY)).toBe(false);
    expect((await request({ host: 'date.acme.com' }, siteName)).brand).toBeNull();
    await expect(request({ header: 'acme' }, siteName)).rejects.toBeInstanceOf(BadRequestException);

    await brands.transition(acme.id, { action: 'reinstate', reason: null }, ADMIN);
    expect((await request({ host: 'date.acme.com' }, siteName)).brand).toBe('acme');
    await brands.transition(acme.id, { action: 'retire', reason: 'Closed.' }, ADMIN);
    expect((await request({ host: 'date.acme.com' }, siteName)).brand).toBeNull();
  });

  it('lets the header name an open brand off a brand host, and refuses one naming nothing open', async () => {
    await openBrand('acme', ACME_CO);
    expect((await request({ host: 'api.jeiger.app', header: 'acme' }, siteName)).brand).toBe(
      'acme',
    );
    const unknown = request({ header: 'ghost' }, siteName);
    await expect(unknown).rejects.toBeInstanceOf(BadRequestException);
    await expect(unknown).rejects.toMatchObject({ response: { reason: 'unknown_brand' } });
  });

  it('refuses a header that names another brand than the host’s, so no host can be borrowed', async () => {
    const acme = await openBrand('acme', ACME_CO);
    await openBrand('zenith', ZENITH_CO);
    await verifiedDomain(acme, 'date.acme.com');
    const borrowed = request({ host: 'date.acme.com', header: 'zenith' }, siteName);
    await expect(borrowed).rejects.toMatchObject({ response: { reason: 'brand_mismatch' } });
    expect((await request({ host: 'date.acme.com', header: 'acme' }, siteName)).brand).toBe('acme');
  });

  it('resolves nothing at all while the switch is off, a header included', async () => {
    const acme = await openBrand('acme', ACME_CO);
    await verifiedDomain(acme, 'date.acme.com');
    await flags.set('white_label', { state: 'disabled', rolloutPct: 0, targeting: {} }, ADMIN);
    expect((await request({ host: 'date.acme.com' }, siteName)).brand).toBeNull();
    expect((await request({ header: 'ghost' }, siteName)).brand).toBeNull();
  });

  it('answers 503 rather than the core when the directory cannot be read', async () => {
    const broken = new BrandDirectory(
      {
        directory: async () => Promise.reject(new Error('database down')),
      } as unknown as BrandsStore,
      new DirectoryRedis(),
    );
    const failing = new BrandContextMiddleware(flags, broken);
    let ran = false;
    await expect(
      failing.use({ hostname: 'date.acme.com', headers: {} }, {}, () => {
        ran = true;
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(ran).toBe(false);
  });
});

/* ======================================================================== */

describe('tenant isolation: settings', () => {
  it('answers a brand’s rows on its own requests and nobody else’s', async () => {
    const acme = await openBrand('acme', ACME_CO);
    await openBrand('zenith', ZENITH_CO);
    await settings.set(acme, 'site.name', 'Acme Dating', OPERATOR);
    await config.set('rps.best_of', 'brand:acme', 5, ADMIN);

    const probe = async () => ({
      name: await config.get('site.name'),
      bestOf: await config.get('rps.best_of'),
    });
    expect((await request({ header: 'acme' }, probe)).value).toEqual({
      name: 'Acme Dating',
      bestOf: 5,
    });
    const core = (await request({}, probe)).value;
    expect(core.name).toBe('JEIGER');
    expect(core.bestOf).not.toBe(5);
    expect((await request({ header: 'zenith' }, probe)).value).toEqual(core);

    // A change to the core reaches every brand that has not overridden it.
    await config.set('site.name', 'global', 'JEIGER Core', ADMIN);
    expect((await request({ header: 'zenith' }, siteName)).value).toBe('JEIGER Core');
    expect((await request({ header: 'acme' }, siteName)).value).toBe('Acme Dating');
  });

  it('never lets interleaved requests see each other’s brand', async () => {
    const acme = await openBrand('acme', ACME_CO);
    const zenith = await openBrand('zenith', ZENITH_CO);
    await settings.set(acme, 'site.name', 'Acme Dating', OPERATOR);
    await settings.set(zenith, 'site.name', 'Zenith', OPERATOR);
    const expected: Record<string, string> = {
      acme: 'Acme Dating',
      zenith: 'Zenith',
      core: 'JEIGER',
    };

    const asks = Array.from({ length: 60 }, (_, index) => {
      const who = (['acme', 'zenith', 'core'] as const)[index % 3] ?? 'core';
      return request(who === 'core' ? {} : { header: who }, async () => {
        await sleep((index * 7) % 5);
        const name = await config.get('site.name');
        await sleep((index * 3) % 4);
        return { who, name, ambient: currentBrand() ?? 'core' };
      });
    });
    const answers = await Promise.all(asks);
    for (const { value } of answers) {
      expect(value.ambient).toBe(value.who);
      expect(value.name).toBe(expected[value.who]);
    }
  });

  it('is the core outside any request', async () => {
    const acme = await openBrand('acme', ACME_CO);
    await settings.set(acme, 'site.name', 'Acme Dating', OPERATOR);
    await request({ header: 'acme' }, siteName);
    expect(currentBrand()).toBeUndefined();
    expect(await config.get('site.name')).toBe('JEIGER');
    // A job acting for a brand names it.
    expect(await config.get('site.name', { brandId: 'acme' })).toBe('Acme Dating');
  });

  it('draws each storefront with its own theme (`GET /brand`)', async () => {
    const acme = await openBrand('acme', ACME_CO);
    await settings.set(acme, 'site.brand_colors', { brand: '#ff5a1f' }, OPERATOR);
    const directorySnapshot = await directory.snapshot();
    const branded = BrandPresentationSchema.parse(
      await settings.presentation(directorySnapshot.brand('acme')),
    );
    expect(branded).toEqual({
      brand: { slug: 'acme', name: 'Acme' },
      siteName: 'JEIGER',
      logoUrl: null,
      faviconUrl: null,
      colors: { brand: '#ff5a1f' },
    });
    const core = BrandPresentationSchema.parse(await settings.presentation(null));
    expect(core.brand).toBeNull();
    expect(core.colors).toEqual({});
  });
});

/* ======================================================================== */

describe('tenant isolation: features', () => {
  it('opens a brand-only feature on that brand alone', async () => {
    await openBrand('acme', ACME_CO);
    await openBrand('zenith', ZENITH_CO);
    await switchOn('calls', { brands: ['acme'] });
    const calls = () => flags.isOn('calls');
    expect((await request({ header: 'acme' }, calls)).value).toBe(true);
    expect((await request({ header: 'zenith' }, calls)).value).toBe(false);
    expect((await request({}, calls)).value).toBe(false);
  });

  it('switches a feature off for the brand that asks, and nobody else', async () => {
    const acme = await openBrand('acme', ACME_CO);
    await openBrand('zenith', ZENITH_CO);
    await switchOn('calls');
    await switchOn('rps_challenge');
    await settings.setFeatureSet(acme, ['calls', 'rps_challenge'], OPERATOR);

    const probe = async () => ({
      calls: await flags.isOn('calls'),
      all: (await flags.evaluateAll())['calls'],
      rps: await flags.allowsFeature('rps.challenge'),
    });
    expect((await request({ header: 'acme' }, probe)).value).toEqual({
      calls: false,
      all: false,
      rps: false,
    });
    expect((await request({ header: 'zenith' }, probe)).value).toEqual({
      calls: true,
      all: true,
      rps: true,
    });
    expect((await request({}, probe)).value).toEqual({ calls: true, all: true, rps: true });
    expect(await settings.featureSet(acme)).toEqual({
      brandId: acme.id,
      disabled: ['calls', 'rps_challenge'],
    });
  });

  it('cannot switch on what JEIGER has off', async () => {
    const acme = await openBrand('acme', ACME_CO);
    await settings.setFeatureSet(acme, [], OPERATOR);
    expect((await request({ header: 'acme' }, () => flags.isOn('calls'))).value).toBe(false);
  });
});

/* ======================================================================== */

describe('tenant isolation: operators', () => {
  it('reaches only the brands the business’s own brand partner operates', async () => {
    const acme = await openBrand('acme', ACME_CO);
    const zenith = await openBrand('zenith', ZENITH_CO);

    expect((await brands.operatedBy(ACME_CO, acme.id)).slug).toBe('acme');
    expect(await rejection(brands.operatedBy(ACME_CO, zenith.id))).toBe('not_found');
    expect(await rejection(brands.operatedBy(ZENITH_CO, acme.id))).toBe('not_found');
    expect(await rejection(brands.operatedBy(AFFILIATE_CO, acme.id))).toBe('not_found');
    expect(await rejection(brands.operatedBy(STRANGER_CO, acme.id))).toBe('not_found');
    expect(
      await rejection(brands.operatedBy(ACME_CO, 'c7a00000-0000-4000-8000-00000000dead')),
    ).toBe('not_found');

    const page = { after: null, limit: 10 };
    expect((await brands.operatedList(ACME_CO, page)).items.map((b) => b.slug)).toEqual(['acme']);
    expect((await brands.operatedList(AFFILIATE_CO, page)).items).toEqual([]);
    expect((await brands.operatedList(STRANGER_CO, page)).items).toEqual([]);
  });

  it('writes the theme only, into its own brand’s scope only', async () => {
    const acme = await brands.operatedBy(ACME_CO, (await openBrand('acme', ACME_CO)).id);
    await openBrand('zenith', ZENITH_CO);

    expect(await rejection(settings.set(acme, 'rps.best_of', 1, OPERATOR))).toBe(
      'not_operator_setting',
    );
    expect(await rejection(settings.set(acme, 'brand.disabled_features', [], OPERATOR))).toBe(
      'not_operator_setting',
    );
    const invalid = settings.set(acme, 'site.brand_colors', { brand: 'orange' }, OPERATOR);
    await expect(invalid).rejects.toMatchObject({ reason: 'invalid' });
    await expect(invalid).rejects.toHaveProperty('fieldErrors.0.message');

    const after = await settings.set(acme, 'site.name', 'Acme Dating', OPERATOR);
    expect(after.items.find((item) => item.key === 'site.name')).toEqual({
      key: 'site.name',
      overridden: true,
      value: 'Acme Dating',
    });
    const rows: { scope: string }[] = await dataSource.query(
      `SELECT scope FROM config WHERE key = 'site.name' ORDER BY scope`,
    );
    expect(rows.map((row) => row.scope)).toEqual(['brand:acme', 'global']);

    const reset = await settings.reset(acme, 'site.name', OPERATOR);
    expect(reset.items.find((item) => item.key === 'site.name')).toEqual({
      key: 'site.name',
      overridden: false,
      value: 'JEIGER',
    });
  });

  it('changes nothing about a retired brand', async () => {
    const acme = await openBrand('acme', ACME_CO);
    await brands.transition(acme.id, { action: 'retire', reason: 'Closed.' }, ADMIN);
    const retired = await brands.row(acme.id);
    expect(await rejection(settings.set(retired, 'site.name', 'Back', OPERATOR))).toBe(
      'invalid_transition',
    );
    expect(await rejection(settings.setFeatureSet(retired, ['calls'], OPERATOR))).toBe(
      'invalid_transition',
    );
    expect(await rejection(domains.add(retired, 'x.acme.com', OPERATOR))).toBe(
      'invalid_transition',
    );
  });
});
