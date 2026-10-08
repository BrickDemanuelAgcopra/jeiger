/**
 * Accounts and money per white-label brand — TASK-107b's acceptance (`MON-4`;
 * ADR-170), against real PostgreSQL with every migration applied.
 *
 * Everything that decides it is real: the brand registry, domains, directory
 * and `BrandContextMiddleware` (driven the way Nest drives it — the handler is
 * whatever runs inside `next`); registration, login, refresh and
 * `IdentityService` over the real identity tables with real keys;
 * `JwtAuthGuard`; the ledger with its real fee resolver, `fee_schedule`, plan
 * lookup, billing store and `HomeBrandsProvider`; and the finance read model.
 * Redis is an in-memory stand-in and DNS is a table the test writes.
 *
 * What is proved:
 *
 * - **account isolation** — an account belongs to the brand it signed up on,
 *   for good (the database refuses a change); it signs in and refreshes only on
 *   that storefront (`other_brand`, after the password, never before); its
 *   access token is refused on every other storefront, including when a
 *   request merely names another brand in the header; with the switch off
 *   nothing is bound;
 * - **money isolation** — a brand's member pays the brand's prices (its
 *   operator's `fee_schedule` rows) wherever the charge is set off, a core
 *   member pays the core's even on a brand's request, a guest pays the
 *   storefront's, a refund stays its charge's brand, and sixty interleaved
 *   charges over three storefronts are each priced and attributed by their own;
 * - **attribution by brand** — `transactions.brand_id` is written once, the
 *   finance revenue split by `brand` adds up per storefront, and the
 *   operator's own read sees its brand's rows only.
 */

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { BRAND_HEADER, type DomainEventEnvelope } from '@jeiger/contracts';
import { UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { DataSource, type MigrationInterface } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { JwtAuthGuard } from '../../src/common/guards/jwt-auth.guard.js';
import { EnvService } from '../../src/env/env.service.js';
import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import type { RedisMultiKeyValue } from '../../src/infra/redis/redis.types.js';
import { AccountHomeBrand1789011600000 } from '../../src/migrations/1789011600000-AccountHomeBrand.js';
import { TransactionBrand1789011610000 } from '../../src/migrations/1789011610000-TransactionBrand.js';
import { TransactionRow } from '../../src/modules/commerce/entities/transaction.entity.js';
import { BrandRevenueProvider } from '../../src/modules/commerce/finance/brand-revenue.provider.js';
import { FinanceReadModelService } from '../../src/modules/commerce/finance/finance-read-model.service.js';
import type { LedgerService } from '../../src/modules/commerce/ledger/ledger.service.js';
import { LedgerStore } from '../../src/modules/commerce/ledger/ledger.store.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { ConfigStore } from '../../src/modules/config/config-store.service.js';
import { ConfigSetting } from '../../src/modules/config/entities/config-setting.entity.js';
import { EarlyAccessRegistry } from '../../src/modules/flags/early-access.registry.js';
import { FeatureFlag } from '../../src/modules/flags/entities/feature-flag.entity.js';
import { FlagsService } from '../../src/modules/flags/flags.service.js';
import { HomeBrandsProvider } from '../../src/modules/identity/account/home-brands.provider.js';
import { AuthResponseFactory } from '../../src/modules/identity/auth-response.factory.js';
import { AuthenticationService } from '../../src/modules/identity/authentication.service.js';
import { toHttpException } from '../../src/modules/identity/auth-error.mapper.js';
import { BlindIndex } from '../../src/modules/identity/crypto/blind-index.js';
import { KeyMaterial } from '../../src/modules/identity/crypto/key-material.js';
import { PasswordHasher } from '../../src/modules/identity/crypto/password-hasher.js';
import { PiiCipher } from '../../src/modules/identity/crypto/pii-cipher.js';
import { RequestFingerprint } from '../../src/modules/identity/crypto/request-fingerprint.js';
import { RefreshToken } from '../../src/modules/identity/entities/refresh-token.entity.js';
import { UserCredential } from '../../src/modules/identity/entities/user-credential.entity.js';
import { UserDevice } from '../../src/modules/identity/entities/user-device.entity.js';
import { UserSession } from '../../src/modules/identity/entities/user-session.entity.js';
import { User } from '../../src/modules/identity/entities/user.entity.js';
import { IdentityService } from '../../src/modules/identity/identity.service.js';
import {
  AccountNotUsableError,
  InvalidCredentialsError,
  RefreshRejectedError,
} from '../../src/modules/identity/identity.types.js';
import { RegistrationAvailability } from '../../src/modules/identity/registration-availability.service.js';
import { RegistrationService } from '../../src/modules/identity/registration.service.js';
import { buildRequestContext } from '../../src/modules/identity/request-context.js';
import { RevocationCache } from '../../src/modules/identity/session/revocation-cache.js';
import { SessionService } from '../../src/modules/identity/session/session.service.js';
import { AccessTokenService } from '../../src/modules/identity/tokens/access-token.service.js';
import { UserStore } from '../../src/modules/identity/user-store.service.js';
import { AffiliatesStore } from '../../src/modules/monetization/affiliates/affiliates.store.js';
import { BrandPartnersProvider } from '../../src/modules/monetization/affiliates/brand-partners.provider.js';
import {
  BrandContextMiddleware,
  type BrandAwareRequest,
} from '../../src/modules/monetization/brands/brand-context.middleware.js';
import { BrandDirectory } from '../../src/modules/monetization/brands/brand-directory.service.js';
import { BrandDomainsService } from '../../src/modules/monetization/brands/brand-domains.service.js';
import { BrandsService } from '../../src/modules/monetization/brands/brands.service.js';
import { BrandsStore } from '../../src/modules/monetization/brands/brands.store.js';
import type {
  BrandRow,
  BrandsRedis,
  DomainTxtResolver,
} from '../../src/modules/monetization/brands/brands.types.js';
import { FeeScheduleRowEntity } from '../../src/modules/monetization/entities/fee-schedule.entity.js';
import { FeeResolverService } from '../../src/modules/monetization/fees/fee-resolver.service.js';
import { FeeStore } from '../../src/modules/monetization/fees/fee.store.js';
import { FakeConfig } from '../modules/identity/support/fakes.js';
import { attributedLedger } from '../support/ledger-attribution.js';

const MIGRATIONS_DIR = join(import.meta.dirname, '../../src/migrations');

const ADMIN = 'a7b00000-0000-4000-8000-000000000001';
const ACME_CO = 'b7b00000-0000-4000-8000-000000000001';
const ZENITH_CO = 'b7b00000-0000-4000-8000-000000000002';
const PASSWORD = 'correct horse battery staple 107b';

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

/** Redis as the brand directory and the revocation markers use it. */
class KeyValue implements BrandsRedis {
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
} as never;

let dataSource: DataSource;
let flags: FlagsService;
let middleware: BrandContextMiddleware;
let registration: RegistrationService;
let authentication: AuthenticationService;
let sessions: SessionService;
let guard: JwtAuthGuard;
let ledger: LedgerService;
let fees: FeeResolverService;
let finance: FinanceReadModelService;
let revenue: BrandRevenueProvider;

let acme: BrandRow;
let zenith: BrandRow;
/** Acme's operator partner — whose `fee_schedule` rows are Acme's prices. */
let acmeOperator: string;

/** One request through the middleware, the way Nest runs one. */
async function request<T>(
  where: { readonly host?: string; readonly header?: string; readonly bearer?: string },
  handler: (incoming: BrandAwareRequest & { headers: Record<string, string> }) => Promise<T>,
): Promise<T> {
  const headers: Record<string, string> = {};
  if (where.header !== undefined) headers[BRAND_HEADER] = where.header;
  if (where.bearer !== undefined) headers['authorization'] = `Bearer ${where.bearer}`;
  const incoming: BrandAwareRequest & { headers: Record<string, string> } = {
    ...(where.host === undefined ? {} : { hostname: where.host }),
    headers,
  };
  let handled: Promise<T> | undefined;
  await middleware.use(incoming, {}, () => {
    handled = handler(incoming);
  });
  if (handled === undefined) throw new Error('the middleware never called next');
  return handled;
}

const ACME_HOST = 'date.acme.test';
const ZENITH_HOST = 'zenith.example';
const CORE_HOST = 'api.jeiger.test';

/** The identity context a controller builds from the request (`buildRequestContext`). */
const contextOf = (incoming: BrandAwareRequest & { headers: Record<string, string> }) =>
  buildRequestContext({ ip: '203.0.113.9', headers: incoming.headers, brand: incoming.brand });

let emailCounter = 0;
async function signUp(
  host: string,
): Promise<{ id: string; email: string; homeBrandId: string | null }> {
  emailCounter += 1;
  const email = `member${emailCounter}@brand-accounts.test`;
  const registered = await request({ host }, (incoming) =>
    registration.register({ email, password: PASSWORD }, contextOf(incoming)),
  );
  const rows: { home_brand_id: string | null }[] = await dataSource.query(
    `SELECT home_brand_id FROM users WHERE id = $1`,
    [registered.user.id],
  );
  return { id: registered.user.id, email, homeBrandId: rows[0]?.home_brand_id ?? null };
}

/** The refusal an identity call ended in, or `null` when it went through. */
async function refusal(work: Promise<unknown>): Promise<unknown> {
  try {
    await work;
    return null;
  } catch (error) {
    return error;
  }
}

class Closed {
  route(): void {}
}

/** `JwtAuthGuard` over the request the middleware produced, for a non-public route. */
async function guarded(where: {
  readonly host?: string;
  readonly header?: string;
  readonly bearer: string;
}): Promise<'admitted' | 'refused'> {
  return request(where, async (incoming) => {
    const context = {
      getHandler: () => Closed.prototype.route,
      getClass: () => Closed,
      switchToHttp: () => ({ getRequest: () => incoming }),
    } as unknown as ExecutionContext;
    try {
      await guard.canActivate(context);
      return 'admitted';
    } catch (error) {
      if (error instanceof UnauthorizedException) return 'refused';
      throw error;
    }
  });
}

/** A consumable sale of £100.00, the shape every money test records. */
const sale = (payerId: string | undefined) =>
  ({
    type: 'consumable',
    ...(payerId === undefined ? {} : { payerId }),
    amount: 10_000,
    taxAmount: 0,
    currency: 'GBP',
    region: 'GB',
    stream: 'consumables',
    surface: 'checkout',
    provider: 'stripe',
    status: 'succeeded',
  }) as never;

async function dbNow(): Promise<Date> {
  const rows: { now: Date }[] = await dataSource.query(`SELECT clock_timestamp() AS now`);
  return new Date((rows[0] as { now: Date }).now);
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

  /* ------------------------------------------------ flags, config, brands */
  const audit = new AuditService(dataSource);
  const cache = new MemoryCache();
  const config = new ConfigStore(dataSource.getRepository(ConfigSetting), dataSource, cache, audit);
  flags = new FlagsService(
    dataSource.getRepository(FeatureFlag),
    dataSource,
    cache,
    audit,
    noPublisher,
    new EarlyAccessRegistry(),
    config,
  );
  const brandsStore = new BrandsStore(dataSource);
  const directory = new BrandDirectory(brandsStore, new KeyValue());
  const brands = new BrandsService(
    brandsStore,
    directory,
    audit,
    flags,
    new BrandPartnersProvider(new AffiliatesStore(dataSource)),
  );
  const domains = new BrandDomainsService(brandsStore, brands, directory, audit, dns);
  middleware = new BrandContextMiddleware(flags, directory);
  await flags.set('white_label', { state: 'enabled', rolloutPct: 0, targeting: {} }, ADMIN);

  const partnerFor = async (businessId: string): Promise<string> => {
    const rows: { id: string }[] = await dataSource.query(
      `INSERT INTO partners (kind, name, country, business_id, state)
       VALUES ('brand', $1, 'GB', $2, 'active') RETURNING id`,
      [`Operator ${businessId.slice(-1)}`, businessId],
    );
    return (rows[0] as { id: string }).id;
  };
  const openBrand = async (slug: string, operator: string, host: string): Promise<BrandRow> => {
    const created = await brands.create(
      { slug, name: slug, operatorPartnerId: operator, defaultCountry: 'GB' },
      ADMIN,
    );
    await brands.transition(created.id, { action: 'activate', reason: null }, ADMIN);
    const row = await brands.row(created.id);
    const domain = await domains.add(row, host, ADMIN);
    txt.set(domain.challengeName, [[domain.challengeValue]]);
    await domains.verify(row, domain.id, ADMIN);
    return row;
  };
  acmeOperator = await partnerFor(ACME_CO);
  acme = await openBrand('acme', acmeOperator, ACME_HOST);
  zenith = await openBrand('zenith', await partnerFor(ZENITH_CO), ZENITH_HOST);

  /* ------------------------------------------------------------- identity */
  const keys = new KeyMaterial({
    get: (key: string) => process.env[key],
    optional: (key: string) => process.env[key],
    isProduction: false,
  } as unknown as EnvService);
  await keys.onModuleInit();
  const identityConfig = new FakeConfig();
  const cipher = new PiiCipher(keys);
  const users = new UserStore(dataSource.getRepository(User), cipher, new BlindIndex(keys));
  const hasher = new PasswordHasher(identityConfig as never);
  const revocations = new RevocationCache(new KeyValue() as never);
  sessions = new SessionService(
    dataSource.getRepository(UserSession),
    dataSource.getRepository(RefreshToken),
    dataSource.getRepository(UserDevice),
    dataSource,
    identityConfig as never,
    new RequestFingerprint(keys),
    revocations,
  );
  const accessTokens = new AccessTokenService(
    keys,
    {
      get: (key: string) => (key === 'JWT_ISSUER' ? 'https://api.jeiger.test' : 'jeiger'),
    } as unknown as EnvService,
    identityConfig as never,
  );
  const responses = new AuthResponseFactory(accessTokens, users);
  registration = new RegistrationService(
    dataSource,
    new RegistrationAvailability(identityConfig as never),
    users,
    hasher,
    sessions,
    responses,
    { send: async () => undefined } as never,
    { registered: async () => undefined } as never,
  );
  authentication = new AuthenticationService(
    dataSource.getRepository(UserCredential),
    users,
    hasher,
    sessions,
    responses,
    identityConfig as never,
    { sendSecurityAlert: async () => undefined } as never,
    { challengeFor: async () => null } as never,
    { record: async () => undefined } as never,
  );
  guard = new JwtAuthGuard(
    new Reflector(),
    new IdentityService(accessTokens, revocations, users, { rolesOf: async () => [] } as never),
  );

  /* ---------------------------------------------------------------- money */
  await dataSource.query(
    `INSERT INTO fee_schedule (stream, region, partner_id, effective_date, fee_type, value, currency)
     VALUES ('consumables', NULL, NULL, '2026-01-01', 'pct', 500, 'GBP'),
            ('consumables', NULL, $1, '2026-01-01', 'pct', 200, 'GBP')`,
    [acmeOperator],
  );
  fees = new FeeResolverService(
    new FeeStore(dataSource.getRepository(FeeScheduleRowEntity)),
    config,
  );
  ledger = attributedLedger(
    dataSource,
    new LedgerStore(dataSource.getRepository(TransactionRow), dataSource),
    fees,
    new HomeBrandsProvider(dataSource),
  );
  finance = new FinanceReadModelService(
    dataSource.getRepository(TransactionRow),
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  revenue = new BrandRevenueProvider(finance);
}, 300_000);

afterAll(async () => {
  if (dataSource.isInitialized) await dataSource.destroy();
});

/* ======================================================================== */

describe('an account’s home brand', () => {
  it('is the storefront it signed up on — a brand host, a brand header, or the core', async () => {
    expect((await signUp(ACME_HOST)).homeBrandId).toBe(acme.id);
    const byHeader = await request({ host: CORE_HOST, header: 'zenith' }, (incoming) =>
      registration.register(
        { email: 'header@brand-accounts.test', password: PASSWORD },
        contextOf(incoming),
      ),
    );
    const rows: { home_brand_id: string | null }[] = await dataSource.query(
      `SELECT home_brand_id FROM users WHERE id = $1`,
      [byHeader.user.id],
    );
    expect(rows[0]?.home_brand_id).toBe(zenith.id);
    expect((await signUp(CORE_HOST)).homeBrandId).toBeNull();
  });

  it('is the core for every sign-up while the switch is off, even on a brand host', async () => {
    await flags.set('white_label', { state: 'disabled', rolloutPct: 0, targeting: {} }, ADMIN);
    try {
      expect((await signUp(ACME_HOST)).homeBrandId).toBeNull();
    } finally {
      await flags.set('white_label', { state: 'enabled', rolloutPct: 0, targeting: {} }, ADMIN);
    }
  });

  it('never changes: the database refuses to move an account, or to give a core one a brand', async () => {
    const member = await signUp(ACME_HOST);
    const core = await signUp(CORE_HOST);
    await expect(
      dataSource.query(`UPDATE users SET home_brand_id = $2 WHERE id = $1`, [member.id, zenith.id]),
    ).rejects.toThrow(/fixed at sign-up/u);
    await expect(
      dataSource.query(`UPDATE users SET home_brand_id = NULL WHERE id = $1`, [member.id]),
    ).rejects.toThrow(/fixed at sign-up/u);
    await expect(
      dataSource.query(`UPDATE users SET home_brand_id = $2 WHERE id = $1`, [core.id, acme.id]),
    ).rejects.toThrow(/fixed at sign-up/u);
    // Everything else about the account still moves.
    await dataSource.query(`UPDATE users SET display_name = 'Renamed' WHERE id = $1`, [member.id]);
  });
});

describe('sessions are bound to their brand', () => {
  it('signs a member in on its own storefront only, and says why only after the password', async () => {
    const member = await signUp(ACME_HOST);
    const login = (host: string, password = PASSWORD) =>
      request({ host }, (incoming) =>
        authentication.login(member.email, password, contextOf(incoming)),
      );

    expect(await refusal(login(ACME_HOST))).toBeNull();
    for (const host of [ZENITH_HOST, CORE_HOST]) {
      // oxlint-disable-next-line no-await-in-loop -- one storefront at a time, so a failure names it
      const error = await refusal(login(host));
      expect(error).toBeInstanceOf(AccountNotUsableError);
      expect((error as AccountNotUsableError).reason).toBe('other_brand');
      expect(toHttpException(error)?.getStatus()).toBe(403);
      // A wrong password elsewhere is the ordinary refusal — nothing about where it belongs.
      // oxlint-disable-next-line no-await-in-loop -- as above
      expect(await refusal(login(host, 'not the password at all'))).toBeInstanceOf(
        InvalidCredentialsError,
      );
    }
  });

  it('refuses a core account on every brand, and opens no session doing it', async () => {
    const core = await signUp(CORE_HOST);
    const before: { n: string }[] = await dataSource.query(
      `SELECT count(*) AS n FROM user_sessions WHERE user_id = $1`,
      [core.id],
    );
    const error = await refusal(
      request({ host: ACME_HOST }, (incoming) =>
        authentication.login(core.email, PASSWORD, contextOf(incoming)),
      ),
    );
    expect((error as AccountNotUsableError).reason).toBe('other_brand');
    const after: { n: string }[] = await dataSource.query(
      `SELECT count(*) AS n FROM user_sessions WHERE user_id = $1`,
      [core.id],
    );
    expect(after[0]?.n).toBe(before[0]?.n);
  });

  it('refreshes only on its own storefront, without spending the token elsewhere', async () => {
    const member = await signUp(ACME_HOST);
    const session = await request({ host: ACME_HOST }, (incoming) =>
      authentication.login(member.email, PASSWORD, contextOf(incoming)),
    );
    const refreshToken = (session as { tokens: { refreshToken: string } }).tokens.refreshToken;

    const elsewhere = await refusal(
      request({ host: ZENITH_HOST }, (incoming) =>
        sessions.rotate(refreshToken, contextOf(incoming)),
      ),
    );
    expect(elsewhere).toBeInstanceOf(RefreshRejectedError);
    expect((elsewhere as RefreshRejectedError).reason).toBe('other_brand');
    expect((elsewhere as RefreshRejectedError).familyRevoked).toBe(false);
    expect(toHttpException(elsewhere)?.getStatus()).toBe(401);

    // Still good at home: not spent, not revoked.
    const rotated = await request({ host: ACME_HOST }, (incoming) =>
      sessions.rotate(refreshToken, contextOf(incoming)),
    );
    expect(rotated.userId).toBe(member.id);
  });

  it('admits an access token on its own storefront and refuses it everywhere else — a header cannot borrow a storefront', async () => {
    const member = await signUp(ACME_HOST);
    const core = await signUp(CORE_HOST);
    const tokenOf = async (email: string, host: string): Promise<string> => {
      const session = await request({ host }, (incoming) =>
        authentication.login(email, PASSWORD, contextOf(incoming)),
      );
      return (session as { tokens: { accessToken: string } }).tokens.accessToken;
    };
    const memberToken = await tokenOf(member.email, ACME_HOST);
    const coreToken = await tokenOf(core.email, CORE_HOST);

    expect(await guarded({ host: ACME_HOST, bearer: memberToken })).toBe('admitted');
    expect(await guarded({ host: CORE_HOST, header: 'acme', bearer: memberToken })).toBe(
      'admitted',
    );
    expect(await guarded({ host: ZENITH_HOST, bearer: memberToken })).toBe('refused');
    expect(await guarded({ host: CORE_HOST, bearer: memberToken })).toBe('refused');
    expect(await guarded({ host: CORE_HOST, header: 'zenith', bearer: memberToken })).toBe(
      'refused',
    );

    expect(await guarded({ host: CORE_HOST, bearer: coreToken })).toBe('admitted');
    // The header is a storefront, not a credential: it cannot show a signed-in
    // core member a brand's prices.
    expect(await guarded({ host: CORE_HOST, header: 'acme', bearer: coreToken })).toBe('refused');
    expect(await guarded({ host: ACME_HOST, bearer: coreToken })).toBe('refused');
  });

  it('binds nothing while the switch is off, so every account keeps working on the core', async () => {
    const member = await signUp(ACME_HOST);
    const session = await request({ host: ACME_HOST }, (incoming) =>
      authentication.login(member.email, PASSWORD, contextOf(incoming)),
    );
    const token = (session as { tokens: { accessToken: string } }).tokens.accessToken;
    await flags.set('white_label', { state: 'disabled', rolloutPct: 0, targeting: {} }, ADMIN);
    try {
      expect(await guarded({ host: CORE_HOST, bearer: token })).toBe('admitted');
      expect(
        await refusal(
          request({ host: CORE_HOST }, (incoming) =>
            authentication.login(member.email, PASSWORD, contextOf(incoming)),
          ),
        ),
      ).toBeNull();
    } finally {
      await flags.set('white_label', { state: 'enabled', rolloutPct: 0, targeting: {} }, ADMIN);
    }
  });
});

describe('money per brand', () => {
  it('charges a brand’s member its operator’s price, wherever the charge is set off', async () => {
    const member = await signUp(ACME_HOST);
    const onAcme = await request({ host: ACME_HOST }, () => ledger.recordPriced(sale(member.id)));
    expect(onAcme).toMatchObject({ brandId: acme.id, partnerId: acmeOperator, feeAmount: 200 });

    // A job, outside any request: the payer's home brand still decides.
    const inAJob = await ledger.recordPriced(sale(member.id));
    expect(inAJob).toMatchObject({ brandId: acme.id, feeAmount: 200 });

    // Somebody else's request on another storefront set it off (the loser of a
    // game a Zenith member started): still Acme's price, still Acme's money.
    const onZenith = await request({ host: ZENITH_HOST }, () =>
      ledger.recordPriced(sale(member.id)),
    );
    expect(onZenith).toMatchObject({ brandId: acme.id, feeAmount: 200 });
  });

  it('prices a fee a module resolves itself (a gift checkout) by the request’s storefront', async () => {
    // The direct `FEE_ENGINE` callers name no brand: inside a request the
    // ambient brand's operator prices them, outside one the core does.
    const resolve = () => fees.resolveFee({ stream: 'consumables', region: 'GB' }, 10_000, 'GBP');
    expect((await request({ host: ACME_HOST }, resolve)).feeAmount).toBe(200);
    expect((await request({ host: CORE_HOST, header: 'acme' }, resolve)).feeAmount).toBe(200);
    expect((await request({ host: ZENITH_HOST }, resolve)).feeAmount).toBe(500);
    expect((await request({ host: CORE_HOST }, resolve)).feeAmount).toBe(500);
    expect((await resolve()).feeAmount).toBe(500);
  });

  it('charges a core member the core’s price, even on a brand’s request', async () => {
    const core = await signUp(CORE_HOST);
    const onAcme = await request({ host: ACME_HOST }, () => ledger.recordPriced(sale(core.id)));
    expect(onAcme).toMatchObject({ brandId: null, partnerId: null, feeAmount: 500 });
  });

  it('charges a guest the storefront’s price, and the core outside a request', async () => {
    const onAcme = await request({ host: ACME_HOST }, () => ledger.recordPriced(sale(undefined)));
    expect(onAcme).toMatchObject({ brandId: acme.id, feeAmount: 200 });
    // Zenith has no row of its own, so its guests pay the core's rate, as Zenith's.
    const onZenith = await request({ host: ZENITH_HOST }, () =>
      ledger.recordPriced(sale(undefined)),
    );
    expect(onZenith).toMatchObject({ brandId: zenith.id, feeAmount: 500 });
    expect(await ledger.recordPriced(sale(undefined))).toMatchObject({
      brandId: null,
      feeAmount: 500,
    });
  });

  it('keeps a refund its charge’s brand, and the database keeps the brand written once', async () => {
    const member = await signUp(ACME_HOST);
    const charge = await ledger.recordPriced(sale(member.id));
    const refund = await request({ host: CORE_HOST }, () =>
      ledger.recordReversal({
        parentTransactionId: charge.id,
        type: 'refund',
        amount: 1_000,
        provider: 'stripe',
        status: 'succeeded',
        surface: 'admin',
      }),
    );
    expect(refund.brandId).toBe(acme.id);
    await expect(
      dataSource.query(`UPDATE transactions SET brand_id = NULL WHERE id = $1`, [charge.id]),
    ).rejects.toThrow(/append-only ledger/u);
    await expect(
      dataSource.query(`UPDATE transactions SET brand_id = $2 WHERE id = $1`, [
        refund.id,
        zenith.id,
      ]),
    ).rejects.toThrow(/append-only ledger/u);
  });

  it('prices and attributes sixty interleaved charges over three storefronts by their own', async () => {
    const where = [
      { host: ACME_HOST, brand: acme.id as string | null, fee: 200 },
      { host: ZENITH_HOST, brand: zenith.id as string | null, fee: 500 },
      { host: CORE_HOST, brand: null as string | null, fee: 500 },
    ];
    const results = await Promise.all(
      Array.from({ length: 60 }, async (_unused, index) => {
        const target = where[index % 3] as (typeof where)[number];
        const recorded = await request({ host: target.host }, async () => {
          // Yield between the request starting and the charge, so the three
          // storefronts' requests really are interleaved on one event loop.
          await new Promise((resolve) => setTimeout(resolve, (index * 7) % 13));
          return ledger.recordPriced(sale(undefined));
        });
        return { target, recorded };
      }),
    );
    for (const { target, recorded } of results) {
      expect(recorded.brandId).toBe(target.brand);
      expect(recorded.feeAmount).toBe(target.fee);
    }
  });
});

describe('attribution by brand', () => {
  it('splits the finance revenue by brand, and the operator sees its own brand only', async () => {
    const from = await dbNow();
    const member = await signUp(ACME_HOST);
    const core = await signUp(CORE_HOST);
    const acmeCharge = await ledger.recordPriced(sale(member.id));
    await ledger.recordPriced(sale(member.id));
    await request({ host: ZENITH_HOST }, () => ledger.recordPriced(sale(undefined)));
    await ledger.recordPriced(sale(core.id));
    await ledger.recordReversal({
      parentTransactionId: acmeCharge.id,
      type: 'refund',
      amount: 2_500,
      provider: 'stripe',
      status: 'succeeded',
      surface: 'admin',
    });
    const to = new Date((await dbNow()).getTime() + 1);

    const split = await finance.revenue('brand', { from, to });
    const bucket = (key: string) => split.find((entry) => entry.key === key);
    expect(bucket(acme.id)).toMatchObject({
      currency: 'GBP',
      gross: 20_000,
      net: 400,
      refunded: 2_500,
    });
    expect(bucket(zenith.id)).toMatchObject({ gross: 10_000, net: 500, refunded: 0 });
    expect(bucket('core')).toMatchObject({ gross: 10_000, net: 500 });
    expect(split.reduce((sum, entry) => sum + entry.gross, 0)).toBe(40_000);

    const own = await revenue.revenueOf(acme.id, { from, to });
    expect(own).toEqual([
      expect.objectContaining({
        key: 'consumables',
        currency: 'GBP',
        gross: 20_000,
        net: 400,
        refunded: 2_500,
        count: 3,
      }),
    ]);
    expect(await revenue.revenueOf(zenith.id, { from, to })).toEqual([
      expect.objectContaining({ key: 'consumables', gross: 10_000, count: 1 }),
    ]);
  });
});

describe('the migrations', () => {
  it('go down and up again', async () => {
    const runner = dataSource.createQueryRunner();
    try {
      await new TransactionBrand1789011610000().down(runner);
      await new AccountHomeBrand1789011600000().down(runner);
      const gone: { column_name: string }[] = await dataSource.query(
        `SELECT column_name FROM information_schema.columns
          WHERE (table_name = 'users' AND column_name = 'home_brand_id')
             OR (table_name = 'transactions' AND column_name = 'brand_id')`,
      );
      expect(gone).toEqual([]);
      await new AccountHomeBrand1789011600000().up(runner);
      await new TransactionBrand1789011610000().up(runner);
      const back: { column_name: string }[] = await dataSource.query(
        `SELECT column_name FROM information_schema.columns
          WHERE (table_name = 'users' AND column_name = 'home_brand_id')
             OR (table_name = 'transactions' AND column_name = 'brand_id')
          ORDER BY column_name`,
      );
      expect(back.map((row) => row.column_name)).toEqual(['brand_id', 'home_brand_id']);
    } finally {
      await runner.release();
    }
  });
});
