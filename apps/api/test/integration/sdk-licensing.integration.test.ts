/* oxlint-disable no-await-in-loop -- migrations run in order, and calls are made one at a time so their count is the count asserted. */
/**
 * SDK licensing against PostgreSQL and Redis (TASK-107c · `MON-4`; ADR-172) —
 * the task's acceptance line, **SDK metering tests**.
 *
 * What only a real database, a real Redis and a real HTTP stack can show:
 *
 * - the four tables' CHECKs and keys, and the migration going down and up;
 * - a served engine call walking the whole metering path over HTTP — the
 *   guard, the handler, the interceptor's Redis counter, the flush
 *   (`GREATEST`, so a replay neither lowers nor doubles) and the hourly rollup
 *   per engine, closing a month that later counters cannot move;
 * - **every refusal unmetered**: bad input, no key, an API key, a revoked key,
 *   a licence suspended, not started or ended, a licensee suspended, an
 *   engine not licensed, an address not allowed, the switch off, the rate
 *   limit — none of them moves a counter;
 * - the per-minute limit shared by a licence's keys, and calls counted exactly
 *   under concurrency;
 * - the licensee's isolation (another business's licence is a 404), the key
 *   cap under its lock, and erasure detaching the actor.
 *
 * The schema is built from **every** migration in `src/migrations` (P89's rule).
 */

import { randomBytes, randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { VersioningType, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DEFAULT_DATING_WEIGHTS, type SdkEngine } from '@jeiger/contracts';
import { rpsCommitHash } from '@jeiger/contracts/crypto';
import { Redis } from 'ioredis';
import request from 'supertest';
import { DataSource, type MigrationInterface } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { hashBearerToken } from '../../src/common/bearer-token.js';
import { AllExceptionsFilter } from '../../src/common/filters/all-exceptions.filter.js';
import { createValidationPipe } from '../../src/common/pipes/validation.pipe.js';
import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { REDIS_TOKENS } from '../../src/infra/redis/redis.constants.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { ConfigStore } from '../../src/modules/config/config-store.service.js';
import { RolesGuard } from '../../src/modules/config/rbac/roles.guard.js';
import { FlagsService } from '../../src/modules/flags/flags.service.js';
import {
  SDK_LICENSEES,
  type SdkLicensee,
  type SdkLicenseesPort,
} from '../../src/modules/monetization/affiliates/sdk-licensees.port.js';
import { AdminSdkController } from '../../src/modules/monetization/sdk/admin-sdk.controller.js';
import { BusinessSdkController } from '../../src/modules/monetization/sdk/business-sdk.controller.js';
import { SdkEnginesService } from '../../src/modules/monetization/sdk/engines/sdk-engines.service.js';
import { SdkCallerResolver } from '../../src/modules/monetization/sdk/gateway/sdk-caller.resolver.js';
import {
  SdkKeyGuard,
  SdkMeterInterceptor,
} from '../../src/modules/monetization/sdk/gateway/sdk-key.guard.js';
import { SdkMeterService } from '../../src/modules/monetization/sdk/gateway/sdk-meter.service.js';
import { SdkRateLimiterService } from '../../src/modules/monetization/sdk/gateway/sdk-rate-limiter.service.js';
import { SdkDataRightsContributor } from '../../src/modules/monetization/sdk/sdk-data-rights.contributor.js';
import { SdkEnginesController } from '../../src/modules/monetization/sdk/sdk-engines.controller.js';
import { SdkKeysService } from '../../src/modules/monetization/sdk/sdk-keys.service.js';
import { SdkLicencesService } from '../../src/modules/monetization/sdk/sdk-licences.service.js';
import { SdkUsageService } from '../../src/modules/monetization/sdk/sdk-usage.service.js';
import { sdkRedisKeys } from '../../src/modules/monetization/sdk/sdk.constants.js';
import { SdkStore } from '../../src/modules/monetization/sdk/sdk.store.js';
import { SdkBillingStore } from '../../src/modules/monetization/sdk/billing/sdk-billing.store.js';
import { SdkInvoicesService } from '../../src/modules/monetization/sdk/billing/sdk-invoices.service.js';
import { SdkRejectedError } from '../../src/modules/monetization/sdk/sdk.types.js';
import type { DataRightsRegistry } from '../../src/infra/data-rights/data-rights.registry.js';
import type { DataRightsContributor } from '../../src/infra/data-rights/data-rights.types.js';
import { FakeConfigStore } from '../modules/entitlement/support/fakes.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 10,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const MIGRATIONS_DIR = join(import.meta.dirname, '../../src/migrations');
const ADMIN = randomUUID();
const DEVELOPER = randomUUID();
const DAY_MS = 86_400_000;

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

const dayOffset = (days: number): string =>
  new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 10);

/** The partner registry, as `SDK_LICENSEES` answers it — the one port the SDK asks. */
class FakeLicensees implements SdkLicenseesPort {
  readonly partners = new Map<string, SdkLicensee>();

  add(partner: Omit<SdkLicensee, 'partnerId' | 'name'>): SdkLicensee {
    const row = { partnerId: randomUUID(), name: 'Partner', ...partner };
    this.partners.set(row.partnerId, row);
    return row;
  }

  async partner(partnerId: string): Promise<SdkLicensee | null> {
    return this.partners.get(partnerId) ?? null;
  }

  async partnerOfBusiness(businessId: string): Promise<SdkLicensee | null> {
    return (
      [...this.partners.values()].find(
        (partner) => partner.businessId === businessId && partner.state !== 'terminated',
      ) ?? null
    );
  }
}

class FakeFlags {
  on = true;
  async isOn(): Promise<boolean> {
    return this.on;
  }
}

function reveal(pick: 'rock' | 'paper' | 'scissors'): {
  commit: string;
  pick: string;
  nonce: string;
} {
  const nonce = randomBytes(16).toString('hex');
  return { commit: rpsCommitHash(pick, nonce), pick, nonce };
}

const RPS_BODY = (): Record<string, unknown> => ({
  bestOf: 1,
  doubleNoPick: 'replay',
  cycles: [{ challenger: reveal('rock'), challengee: reveal('scissors') }],
});
const MATCHING_BODY = {
  seed: 'viewer-1',
  viewer: { interests: ['hiking'] },
  weights: DEFAULT_DATING_WEIGHTS,
  candidates: [
    {
      id: 'a',
      distanceKm: 3,
      updatedAt: '2026-10-01T00:00:00.000Z',
      interests: ['hiking'],
      verified: true,
      priority: false,
      likedYou: true,
    },
    {
      id: 'b',
      distanceKm: 30,
      updatedAt: '2026-09-01T00:00:00.000Z',
      interests: [],
      verified: false,
      priority: false,
      likedYou: false,
    },
  ],
};
const REVIEWS_BODY = { scaleMax: 5, minReviewsForDisplay: 2, ratings: [5, 4, 4, 3] };

/** The meter is fire-and-forget after the answer; give it its few milliseconds. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 150));
}

const ROUTE: Record<SdkEngine, string> = {
  rps: '/api/v1/public/engines/rps/matches',
  matching: '/api/v1/public/engines/matching/rankings',
  reviews: '/api/v1/public/engines/reviews/aggregates',
};
const BODY: Record<SdkEngine, () => object> = {
  rps: RPS_BODY,
  matching: () => MATCHING_BODY,
  reviews: () => REVIEWS_BODY,
};

describe('SDK licensing against PostgreSQL and Redis', () => {
  let dataSource: DataSource;
  let redis: Redis;
  let store: SdkStore;
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  let licences: SdkLicencesService;
  let keys: SdkKeysService;
  let usage: SdkUsageService;
  let meter: SdkMeterService;
  const flags = new FakeFlags();
  const config = new FakeConfigStore();
  const licensees = new FakeLicensees();
  const contributors: DataRightsContributor[] = [];

  const businessA = randomUUID();
  const businessB = randomUUID();
  let partnerA: SdkLicensee;
  let partnerB: SdkLicensee;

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
    store = new SdkStore(dataSource);

    partnerA = licensees.add({ kind: 'integration', state: 'active', businessId: businessA });
    partnerB = licensees.add({ kind: 'integration', state: 'active', businessId: businessB });

    const moduleRef = await Test.createTestingModule({
      controllers: [SdkEnginesController, AdminSdkController, BusinessSdkController],
      providers: [
        SdkLicencesService,
        SdkKeysService,
        SdkUsageService,
        SdkEnginesService,
        SdkCallerResolver,
        SdkRateLimiterService,
        SdkMeterService,
        SdkKeyGuard,
        SdkMeterInterceptor,
        { provide: SdkStore, useValue: store },
        // TASK-107d's billing routes share the dashboard's controller; `sdk-billing` tests them.
        { provide: SdkInvoicesService, useValue: {} },
        { provide: AuditService, useValue: new AuditService(dataSource) },
        { provide: FlagsService, useValue: flags },
        { provide: ConfigStore, useValue: config },
        { provide: SDK_LICENSEES, useValue: licensees },
        { provide: REDIS_TOKENS.cache, useValue: redis },
      ],
    })
      // The console's and the dashboard's permissions are `admin-routes.e2e.test.ts`'s and
      // the RBAC suites'; the engine routes carry no RolesGuard at all.
      .overrideGuard(RolesGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication();
    app.use((req: { user?: unknown }, _res: unknown, next: () => void) => {
      req.user = { id: DEVELOPER };
      next();
    });
    app.useGlobalPipes(createValidationPipe());
    app.useGlobalFilters(new AllExceptionsFilter());
    app.setGlobalPrefix('/api');
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    await app.init();
    server = app.getHttpServer() as Parameters<typeof request>[0];

    licences = moduleRef.get(SdkLicencesService);
    keys = moduleRef.get(SdkKeysService);
    usage = moduleRef.get(SdkUsageService);
    meter = moduleRef.get(SdkMeterService);

    const registry = {
      register: (contributor: DataRightsContributor) => contributors.push(contributor),
    } as unknown as DataRightsRegistry;
    new SdkDataRightsContributor(registry, store, new SdkBillingStore(dataSource)).onModuleInit();
  }, 300_000);

  afterAll(async () => {
    await app?.close();
    await redis?.quit();
    await dataSource?.destroy();
  });

  beforeEach(() => {
    flags.on = true;
    for (const partner of licensees.partners.values()) {
      licensees.partners.set(partner.partnerId, { ...partner, state: 'active' });
    }
  });

  /** An active licence of partner A, in force from yesterday, and one key. */
  async function licence(
    overrides: {
      engines?: SdkEngine[];
      rateLimitPerMinute?: number;
      startsOn?: string;
      endsOn?: string | null;
      partner?: SdkLicensee;
    } = {},
  ): Promise<{ id: string; secret: string; keyId: string }> {
    const created = await licences.create(
      {
        partnerId: (overrides.partner ?? partnerA).partnerId,
        name: 'Arcade',
        engines: overrides.engines ?? ['rps', 'matching', 'reviews'],
        rateLimitPerMinute: overrides.rateLimitPerMinute ?? 1_000,
        startsOn: overrides.startsOn ?? dayOffset(-1),
        endsOn: overrides.endsOn ?? null,
      },
      ADMIN,
    );
    await licences.transition(created.id, { action: 'activate', reason: null }, ADMIN);
    const minted = await keys.mint(created.id, { name: 'server', allowedCidrs: [] }, DEVELOPER);
    return { id: created.id, secret: minted.secret, keyId: minted.key.id };
  }

  async function call(engine: SdkEngine, secret: string, body?: object) {
    return request(server)
      .post(ROUTE[engine])
      .set('x-jeiger-api-key', secret)
      .send(body ?? BODY[engine]());
  }

  /** The Redis counters for a licence today, per engine. */
  async function counted(licenceId: string): Promise<Record<string, number>> {
    const raw = await redis.hgetall(
      sdkRedisKeys.meter(new Date().toISOString().slice(0, 10), licenceId),
    );
    return Object.fromEntries(Object.entries(raw).map(([engine, n]) => [engine, Number(n)]));
  }

  /* ---------------------------------------------------------------- schema */

  describe('the schema', () => {
    it('refuses an uncatalogued engine, a reversed term, a reason out of state and a bad usage row', async () => {
      const insert = (engines: string, startsOn: string, endsOn: string | null, state = 'draft') =>
        dataSource.query(
          // TASK-107d: an open licence carries its first activation (sdk_licences_activated_check).
          `INSERT INTO sdk_licences
             (partner_id, name, engines, rate_limit_per_minute, starts_on, ends_on, state, activated_at)
           VALUES ($1, 'x', $2::text[], 10, $3::date, $4::date, $5,
                   CASE WHEN $5 NOT IN ('draft', 'ended') THEN now() END)`,
          [partnerA.partnerId, engines, startsOn, endsOn, state],
        );
      await expect(insert('{rps,tarot}', '2026-01-01', null)).rejects.toThrow(
        /sdk_licences_engines_check/u,
      );
      await expect(insert('{}', '2026-01-01', null)).rejects.toThrow(/sdk_licences_engines_check/u);
      await expect(insert('{rps}', '2026-02-01', '2026-01-31')).rejects.toThrow(
        /sdk_licences_term_check/u,
      );
      await expect(insert('{rps}', '2026-01-01', null, 'suspended')).rejects.toThrow(
        /sdk_licences_reason_check/u,
      );
      await expect(insert('{rps}', '2026-01-01', null, 'lapsed')).rejects.toThrow(
        /sdk_licences_state_check/u,
      );

      const { id } = await licence();
      await expect(
        dataSource.query(
          `INSERT INTO sdk_usage_daily (licence_id, day, engine, calls) VALUES ($1, '2026-01-01', 'tarot', 1)`,
          [id],
        ),
      ).rejects.toThrow(/sdk_usage_daily_engine_check/u);
      await expect(
        dataSource.query(
          `INSERT INTO sdk_usage_monthly (licence_id, month, engine, calls, status, computed_at)
           VALUES ($1, '2026-01', 'rps', 1, 'closed', now())`,
          [id],
        ),
      ).rejects.toThrow(/sdk_usage_monthly_closed_check/u);
      await expect(
        dataSource.query(`UPDATE sdk_keys SET status = 'revoked' WHERE licence_id = $1`, [id]),
      ).rejects.toThrow(/sdk_keys_revoked_check/u);
    });

    it('goes down and up', async () => {
      const migrations = await allMigrations();
      const migration = migrations.find(
        (entry) => entry.constructor.name === 'SdkLicensing1789011800000',
      );
      // TASK-107d's billing references `sdk_licences`: down first, up last (the P106b rule).
      const billing = migrations.find(
        (entry) => entry.constructor.name === 'SdkBilling1789011900000',
      );
      expect(migration).toBeDefined();
      expect(billing).toBeDefined();
      const runner = dataSource.createQueryRunner();
      try {
        // Only this suite's rows exist, so the reset is this test's own.
        await billing!.down(runner);
        await migration!.down(runner);
        const [gone] = (await dataSource.query(`SELECT to_regclass('sdk_licences') AS t`)) as {
          t: string | null;
        }[];
        expect(gone?.t).toBeNull();
        await migration!.up(runner);
        await billing!.up(runner);
      } finally {
        await runner.release();
      }
    });
  });

  /* --------------------------------------------------------------- licences */

  describe('the licence manager', () => {
    it('issues only to a live business integration partner, behind the switch, audited', async () => {
      const affiliate = licensees.add({
        kind: 'affiliate',
        state: 'active',
        businessId: randomUUID(),
      });
      const nobody = licensees.add({ kind: 'integration', state: 'active', businessId: null });
      const input = {
        name: 'x',
        engines: ['rps'] as SdkEngine[],
        rateLimitPerMinute: 10,
        startsOn: dayOffset(0),
        endsOn: null,
      };
      for (const partnerId of [affiliate.partnerId, nobody.partnerId, randomUUID()]) {
        await expect(licences.create({ ...input, partnerId }, ADMIN)).rejects.toMatchObject({
          reason: 'not_licensee',
        });
      }
      flags.on = false;
      await expect(
        licences.create({ ...input, partnerId: partnerA.partnerId }, ADMIN),
      ).rejects.toMatchObject({ reason: 'switched_off' });
      flags.on = true;

      const created = await licences.create({ ...input, partnerId: partnerA.partnerId }, ADMIN);
      expect(created).toMatchObject({ state: 'draft', inForce: false, engines: ['rps'] });
      const [audit] = (await dataSource.query(
        `SELECT action, actor_id FROM admin_audit WHERE entity_id = $1`,
        [created.id],
      )) as { action: string; actor_id: string }[];
      expect(audit).toEqual({ action: 'sdk.licence.create', actor_id: ADMIN });
    });

    it('opens only while the licensee is active, and moves by the machine', async () => {
      const created = await licences.create(
        {
          partnerId: partnerA.partnerId,
          name: 'x',
          engines: ['reviews'],
          rateLimitPerMinute: 10,
          startsOn: dayOffset(0),
          endsOn: null,
        },
        ADMIN,
      );
      licensees.partners.set(partnerA.partnerId, { ...partnerA, state: 'suspended' });
      await expect(
        licences.transition(created.id, { action: 'activate', reason: null }, ADMIN),
      ).rejects.toMatchObject({ reason: 'licensee_not_active' });
      licensees.partners.set(partnerA.partnerId, partnerA);

      const opened = await licences.transition(
        created.id,
        { action: 'activate', reason: null },
        ADMIN,
      );
      expect(opened).toMatchObject({ state: 'active', inForce: true });
      await expect(
        licences.transition(created.id, { action: 'suspend', reason: null }, ADMIN),
      ).rejects.toMatchObject({ reason: 'reason_required' });
      await expect(
        licences.transition(created.id, { action: 'reinstate', reason: null }, ADMIN),
      ).rejects.toMatchObject({ reason: 'invalid_transition' });
      await licences.transition(created.id, { action: 'end', reason: 'contract over' }, ADMIN);
      await expect(
        licences.update(
          created.id,
          {
            name: 'y',
            engines: ['rps'],
            rateLimitPerMinute: 1,
            startsOn: dayOffset(0),
            endsOn: null,
          },
          ADMIN,
        ),
      ).rejects.toMatchObject({ reason: 'licence_ended' });
      await expect(
        keys.mint(created.id, { name: 'late', allowedCidrs: [] }, DEVELOPER),
      ).rejects.toMatchObject({ reason: 'licence_ended' });
    });

    it('shows a licence only to the business that holds it — another’s is a 404 like none', async () => {
      const held = await licence();
      const mine = await request(server).get(
        `/api/v1/businesses/${businessA}/sdk/licences/${held.id}`,
      );
      expect(mine.status).toBe(200);
      const list = await request(server).get(`/api/v1/businesses/${businessA}/sdk/licences`);
      expect((list.body as { items: { id: string }[] }).items.map((item) => item.id)).toContain(
        held.id,
      );

      for (const path of [
        `/api/v1/businesses/${businessB}/sdk/licences/${held.id}`,
        `/api/v1/businesses/${businessB}/sdk/licences/${held.id}/keys`,
        `/api/v1/businesses/${businessB}/sdk/licences/${held.id}/usage?month=2026-10`,
        `/api/v1/businesses/${businessB}/sdk/licences/${randomUUID()}`,
      ]) {
        const response = await request(server).get(path);
        expect(response.status, path).toBe(404);
      }
      const minted = await request(server)
        .post(`/api/v1/businesses/${businessB}/sdk/licences/${held.id}/keys`)
        .send({ name: 'theft', allowedCidrs: [] });
      expect(minted.status).toBe(404);
      const revoked = await request(server).delete(
        `/api/v1/businesses/${businessB}/sdk/licences/${held.id}/keys/${held.keyId}`,
      );
      expect(revoked.status).toBe(404);
      const others = await request(server).get(`/api/v1/businesses/${businessB}/sdk/licences`);
      expect(
        (others.body as { items: { id: string }[] }).items.map((item) => item.id),
      ).not.toContain(held.id);
    });

    it('mints over HTTP once, never shows the secret again, and caps live keys under the lock', async () => {
      const held = await licence();
      const minted = await request(server)
        .post(`/api/v1/businesses/${businessA}/sdk/licences/${held.id}/keys`)
        .send({ name: 'second', allowedCidrs: ['203.0.113.0/24'] });
      expect(minted.status).toBe(201);
      const secret = (minted.body as { secret: string }).secret;
      expect(secret).toMatch(/^jsk_[A-Za-z0-9_-]{43}$/u);
      const listed = await request(server).get(
        `/api/v1/businesses/${businessA}/sdk/licences/${held.id}/keys`,
      );
      expect(JSON.stringify(listed.body)).not.toContain(secret);
      const [stored] = (await dataSource.query(
        `SELECT key_hash, prefix FROM sdk_keys WHERE id = $1`,
        [(minted.body as { key: { id: string } }).key.id],
      )) as { key_hash: string; prefix: string }[];
      expect(stored).toEqual({ key_hash: hashBearerToken(secret), prefix: secret.slice(0, 12) });

      // The cap (5): two live already; eight racing mints leave exactly five.
      const results = await Promise.allSettled(
        Array.from({ length: 8 }, (_, index) =>
          keys.mint(held.id, { name: `race-${String(index)}`, allowedCidrs: [] }, DEVELOPER),
        ),
      );
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(3);
      for (const result of results) {
        if (result.status === 'rejected') {
          expect(result.reason).toBeInstanceOf(SdkRejectedError);
          expect((result.reason as SdkRejectedError).reason).toBe('too_many_keys');
        }
      }
      expect(await store.countLiveKeys(held.id, dataSource.manager)).toBe(5);
    });
  });

  /* ---------------------------------------------------------------- metering */

  describe('metering a served call', () => {
    it('counts each engine’s served call once, in Redis, then the daily and monthly rows', async () => {
      const held = await licence();
      const rps = await call('rps', held.secret);
      expect(rps.status).toBe(200);
      expect(rps.body).toMatchObject({ status: 'decided', winner: 'challenger' });
      const ranked = await call('matching', held.secret);
      expect(ranked.status).toBe(200);
      expect((ranked.body as { ranked: { id: string }[] }).ranked.map((entry) => entry.id)).toEqual(
        ['a', 'b'],
      );
      const aggregate = await call('reviews', held.secret);
      expect(aggregate.body).toEqual({
        rating: 4,
        reviewCount: 4,
        displayed: true,
        histogram: [0, 0, 1, 2, 1],
      });
      await call('reviews', held.secret);
      await settle();
      expect(await counted(held.id)).toEqual({ rps: 1, matching: 1, reviews: 2 });

      await meter.flush();
      const today = new Date().toISOString().slice(0, 10);
      const month = today.slice(0, 7);
      const report = await usage.report(held.id, month);
      expect(report.days.toSorted((a, b) => a.engine.localeCompare(b.engine))).toEqual([
        { day: today, engine: 'matching', calls: 1 },
        { day: today, engine: 'reviews', calls: 2 },
        { day: today, engine: 'rps', calls: 1 },
      ]);
      expect(report.months).toEqual([]);

      await usage.run();
      await usage.run(); // recomputed, never added to
      const months = (await usage.report(held.id, month)).months;
      expect(months.map(({ engine, calls, status }) => ({ engine, calls, status }))).toEqual([
        { engine: 'matching', calls: 1, status: 'open' },
        { engine: 'reviews', calls: 2, status: 'open' },
        { engine: 'rps', calls: 1, status: 'open' },
      ]);

      // And the licensee reads the same thing over HTTP.
      const read = await request(server).get(
        `/api/v1/businesses/${businessA}/sdk/licences/${held.id}/usage?month=${month}`,
      );
      expect(read.status).toBe(200);
      expect((read.body as { months: unknown[] }).months).toHaveLength(3);
    });

    it('meters none of the calls it refuses', async () => {
      // Four a minute: the guard takes a unit before the body is read, so the bad input and
      // the late cycle below each use one — a call attempted, never a call billed.
      const held = await licence({ engines: ['rps'], rateLimitPerMinute: 4 });
      if (Date.now() % 60_000 > 50_000) await new Promise((resolve) => setTimeout(resolve, 11_000));
      const apiKey = `jk_${randomBytes(32).toString('base64url')}`;
      const unknown = `jsk_${randomBytes(32).toString('base64url')}`;

      const refusals: [string, () => Promise<request.Response>, number, string][] = [
        [
          'bad input',
          () => call('rps', held.secret, { bestOf: 2, doubleNoPick: 'replay', cycles: [] }),
          400,
          'invalid',
        ],
        [
          'no key',
          () => request(server).post(ROUTE.rps).send(RPS_BODY()),
          401,
          'invalid_credential',
        ],
        ['an API key', () => call('rps', apiKey), 401, 'invalid_credential'],
        ['an unknown key', () => call('rps', unknown), 401, 'invalid_credential'],
        ['an engine not licensed', () => call('matching', held.secret), 403, 'engine_not_licensed'],
      ];
      for (const [what, send, status, reason] of refusals) {
        const response = await send();
        expect(response.status, what).toBe(status);
        const body = response.body as { code: string; details?: { reason?: string } };
        expect(body.details?.reason ?? body.code, what).toBe(reason);
      }

      // A cycle after the end is the engine's refusal: 400, unmetered.
      const late = await call('rps', held.secret, {
        bestOf: 1,
        doubleNoPick: 'replay',
        cycles: [
          { challenger: reveal('rock'), challengee: reveal('scissors') },
          { challenger: reveal('rock'), challengee: reveal('scissors') },
        ],
      });
      expect(late.status).toBe(400);

      // Two served, then the limit: the third is refused and not counted.
      expect((await call('rps', held.secret)).status).toBe(200);
      expect((await call('rps', held.secret)).status).toBe(200);
      const limited = await call('rps', held.secret);
      expect(limited.status).toBe(429);
      expect(limited.headers['retry-after']).toBeDefined();
      expect(limited.headers['ratelimit-remaining']).toBe('0');

      await settle();
      expect(await counted(held.id)).toEqual({ rps: 2 });
    });

    it('refuses, unmetered, a revoked key, a suspended, unstarted or lapsed licence, a suspended licensee, a closed address and the switch off', async () => {
      const held = await licence({ engines: ['reviews'] });
      expect((await call('reviews', held.secret)).status).toBe(200);

      // A suspended licence stops the very next call.
      await licences.transition(held.id, { action: 'suspend', reason: 'review' }, ADMIN);
      let refused = await call('reviews', held.secret);
      expect(refused.status).toBe(403);
      expect((refused.body as { details: { reason: string } }).details.reason).toBe(
        'licence_not_in_force',
      );
      await licences.transition(held.id, { action: 'reinstate', reason: null }, ADMIN);

      // A suspended licensee, once the minute's cache has gone.
      licensees.partners.set(partnerA.partnerId, { ...partnerA, state: 'suspended' });
      await redis.del(sdkRedisKeys.licensee(partnerA.partnerId));
      refused = await call('reviews', held.secret);
      expect((refused.body as { details: { reason: string } }).details.reason).toBe(
        'licensee_not_active',
      );
      licensees.partners.set(partnerA.partnerId, partnerA);
      await redis.del(sdkRedisKeys.licensee(partnerA.partnerId));

      // The switch off.
      flags.on = false;
      refused = await call('reviews', held.secret);
      expect(refused.status).toBe(403);
      expect((refused.body as { details: { reason: string } }).details.reason).toBe('flag');
      flags.on = true;

      // A term that has not started, then one that has lapsed — the same licence, edited.
      const terms = {
        name: 'Arcade',
        engines: ['reviews'] as SdkEngine[],
        rateLimitPerMinute: 1_000,
      };
      await licences.update(held.id, { ...terms, startsOn: dayOffset(1), endsOn: null }, ADMIN);
      expect((await call('reviews', held.secret)).status).toBe(403);
      await licences.update(
        held.id,
        { ...terms, startsOn: dayOffset(-10), endsOn: dayOffset(-1) },
        ADMIN,
      );
      expect((await call('reviews', held.secret)).status).toBe(403);
      await licences.update(
        held.id,
        { ...terms, startsOn: dayOffset(-10), endsOn: dayOffset(0) },
        ADMIN,
      );
      expect((await call('reviews', held.secret)).status).toBe(200);

      // An address outside the key's ranges; inside them it is served.
      const closed = await keys.mint(
        held.id,
        { name: 'office', allowedCidrs: ['10.0.0.0/8'] },
        DEVELOPER,
      );
      refused = await call('reviews', closed.secret);
      expect((refused.body as { details: { reason: string } }).details.reason).toBe(
        'address_not_allowed',
      );
      const local = await keys.mint(
        held.id,
        { name: 'local', allowedCidrs: ['127.0.0.0/8', '::1/128'] },
        DEVELOPER,
      );
      expect((await call('reviews', local.secret)).status).toBe(200);

      // A revoked key, on the next call.
      await keys.revoke(held.id, held.keyId, DEVELOPER, false);
      refused = await call('reviews', held.secret);
      expect(refused.status).toBe(401);
      await expect(keys.revoke(held.id, held.keyId, DEVELOPER, false)).rejects.toMatchObject({
        reason: 'already_revoked',
      });

      await settle();
      expect(await counted(held.id)).toEqual({ reviews: 3 });
    });

    it('shares the per-minute limit between a licence’s keys, and never between licences', async () => {
      const held = await licence({ engines: ['rps'], rateLimitPerMinute: 3 });
      const other = await licence({ engines: ['rps'], rateLimitPerMinute: 3 });
      const second = await keys.mint(held.id, { name: 'second', allowedCidrs: [] }, DEVELOPER);
      // Run the calls inside one window, or a boundary would reset it under us.
      if (Date.now() % 60_000 > 50_000) await new Promise((resolve) => setTimeout(resolve, 11_000));

      expect((await call('rps', held.secret)).status).toBe(200);
      expect((await call('rps', second.secret)).status).toBe(200);
      const third = await call('rps', held.secret);
      expect(third.status).toBe(200);
      expect(third.headers['ratelimit-limit']).toBe('3');
      expect(third.headers['ratelimit-remaining']).toBe('0');
      expect((await call('rps', second.secret)).status).toBe(429);
      expect((await call('rps', other.secret)).status).toBe(200);
      await settle();
      expect(await counted(held.id)).toEqual({ rps: 3 });
      expect(await counted(other.id)).toEqual({ rps: 1 });
    });

    it('counts concurrent calls exactly', async () => {
      const held = await licence({ engines: ['matching'] });
      const responses = await Promise.all(
        Array.from({ length: 30 }, () => call('matching', held.secret)),
      );
      expect(responses.every((response) => response.status === 200)).toBe(true);
      await settle();
      expect(await counted(held.id)).toEqual({ matching: 30 });
      await meter.flush();
      const today = new Date().toISOString().slice(0, 10);
      expect((await usage.report(held.id, today.slice(0, 7))).days).toEqual([
        { day: today, engine: 'matching', calls: 30 },
      ]);
    });
  });

  /* -------------------------------------------------------- flush and rollup */

  describe('the flush and the rollup', () => {
    it('copies with GREATEST: a replay never doubles, a stale copy never lowers', async () => {
      const held = await licence();
      await meter.record(held.id, 'rps');
      await meter.record(held.id, 'rps');
      await meter.flush();
      const today = new Date().toISOString().slice(0, 10);

      // The same pair flushed again (a redelivered job) — and an older, lower copy.
      await redis.sadd(sdkRedisKeys.meterDirty(), `${today}|${held.id}`);
      await meter.flush();
      await store.upsertDaily([{ licenceId: held.id, day: today, engine: 'rps', calls: 1 }]);
      expect((await usage.report(held.id, today.slice(0, 7))).days).toEqual([
        { day: today, engine: 'rps', calls: 2 },
      ]);
    });

    it('closes an ended month at the first run after it, and never writes it again', async () => {
      const held = await licence();
      await store.upsertDaily([
        { licenceId: held.id, day: '2026-08-30', engine: 'rps', calls: 7 },
        { licenceId: held.id, day: '2026-08-31', engine: 'rps', calls: 3 },
        { licenceId: held.id, day: '2026-08-31', engine: 'reviews', calls: 4 },
        { licenceId: held.id, day: '2026-09-01', engine: 'rps', calls: 9 },
      ]);

      // During August: open, recomputed.
      await usage.run(new Date('2026-08-31T12:00:00Z'));
      let august = await usage.report(held.id, '2026-08');
      expect(august.months.map(({ engine, calls, status }) => ({ engine, calls, status }))).toEqual(
        [
          { engine: 'reviews', calls: 4, status: 'open' },
          { engine: 'rps', calls: 10, status: 'open' },
        ],
      );

      // The first run in September closes August and opens September.
      await usage.run(new Date('2026-09-01T00:15:00Z'));
      august = await usage.report(held.id, '2026-08');
      expect(august.months.map(({ calls, status }) => ({ calls, status }))).toEqual([
        { calls: 4, status: 'closed' },
        { calls: 10, status: 'closed' },
      ]);
      const september = await usage.report(held.id, '2026-09');
      expect(september.months.map(({ engine, calls }) => ({ engine, calls }))).toEqual([
        { engine: 'rps', calls: 9 },
      ]);

      // The store's own freeze: a write over a closed row changes nothing, whoever asks.
      await store.transaction(async (manager) =>
        store.writeMonth(manager, {
          licenceId: held.id,
          month: '2026-08',
          engine: 'rps',
          calls: 999,
          status: 'open',
          computedAt: new Date(),
        }),
      );
      expect(
        (await usage.report(held.id, '2026-08')).months.map(({ engine, calls, status }) => ({
          engine,
          calls,
          status,
        })),
      ).toEqual([
        { engine: 'reviews', calls: 4, status: 'closed' },
        { engine: 'rps', calls: 10, status: 'closed' },
      ]);

      // A late counter for August stays in the daily table, unbilled; the month does not move.
      await store.upsertDaily([
        { licenceId: held.id, day: '2026-08-31', engine: 'matching', calls: 5 },
      ]);
      await store.upsertDaily([
        { licenceId: held.id, day: '2026-08-31', engine: 'rps', calls: 99 },
      ]);
      await usage.run(new Date('2026-09-01T01:15:00Z'));
      expect(
        (await usage.report(held.id, '2026-08')).months.map(({ engine, calls }) => ({
          engine,
          calls,
        })),
      ).toEqual([
        { engine: 'reviews', calls: 4 },
        { engine: 'rps', calls: 10 },
      ]);
    });
  });

  /* ------------------------------------------------------------ data rights */

  describe('erasure', () => {
    it('detaches the person who issued, minted or revoked, and keeps every row', async () => {
      const person = randomUUID();
      const created = await licences.create(
        {
          partnerId: partnerB.partnerId,
          name: 'B',
          engines: ['rps'],
          rateLimitPerMinute: 5,
          startsOn: dayOffset(0),
          endsOn: null,
        },
        person,
      );
      const minted = await keys.mint(created.id, { name: 'k', allowedCidrs: [] }, person);
      await keys.revoke(created.id, minted.key.id, person, false);

      const contributor = contributors.find((entry) => entry.name === 'sdk_licensing');
      const exported = await contributor!.exportFor(person);
      expect(exported).toMatchObject({
        licencesYouIssuedOrChanged: [{ id: created.id, issuedByYou: true }],
        keys: [{ id: minted.key.id, mintedByYou: true, revokedByYou: true }],
      });
      const outcome = await contributor!.erase(person);
      expect(outcome.retained).toEqual({
        sdk_actor_references: 4,
        // TASK-107d: nobody here paid or declared a bill.
        sdk_payer_references: 0,
        sdk_declarant_references: 0,
      });
      const [left] = (await dataSource.query(
        `SELECT
           (SELECT count(*) FROM sdk_licences WHERE created_by = $1 OR updated_by = $1) AS licences,
           (SELECT count(*) FROM sdk_keys WHERE created_by = $1 OR revoked_by = $1) AS keys,
           (SELECT count(*) FROM sdk_keys WHERE id = $2) AS kept`,
        [person, minted.key.id],
      )) as { licences: string; keys: string; kept: string }[];
      expect(left).toEqual({ licences: '0', keys: '0', kept: '1' });
    });
  });
});
