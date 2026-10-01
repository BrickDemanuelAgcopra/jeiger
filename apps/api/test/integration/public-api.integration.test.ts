/* oxlint-disable no-await-in-loop -- migrations run in order, and calls are made one at a time so their count is the count asserted. */
/**
 * The public API against PostgreSQL and Redis (P91 · `INT-1`, `MON-3`).
 *
 * What only a real database and a real Redis can show: the six tables' CHECKs,
 * the credential join the gateway reads in one query, a per-minute window in
 * Redis refusing the call after the tier's limit, and a served call walking the
 * whole metering path — Redis counter → flush (`GREATEST`, so a replay neither
 * lowers nor doubles) → monthly rollup priced by a real `fee_schedule`
 * `api_overage` row → a closed month that later counters cannot move.
 *
 * The schema is built from **every** migration in `src/migrations` (P89's rule:
 * a hand-listed subset drifts).
 */

import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { Redis } from 'ioredis';
import { DataSource, type MigrationInterface } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { mintPrefixedSecret } from '../../src/common/bearer-token.js';
import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import type { ServiceProvidersPort } from '../../src/modules/business/service-providers/service-providers.port.js';
import type { ConfigStore } from '../../src/modules/config/config-store.service.js';
import { FeeScheduleRowEntity } from '../../src/modules/monetization/entities/fee-schedule.entity.js';
import { FeeResolverService } from '../../src/modules/monetization/fees/fee-resolver.service.js';
import { FeeStore } from '../../src/modules/monetization/fees/fee.store.js';
import { ApiBillingStore } from '../../src/modules/monetization/public-api/billing/api-billing.store.js';
import { RateLimiterService } from '../../src/modules/monetization/public-api/gateway/rate-limiter.service.js';
import { PublicApiDataRightsContributor } from '../../src/modules/monetization/public-api/public-api-data-rights.contributor.js';
import { redisKeys } from '../../src/modules/monetization/public-api/public-api.constants.js';
import { PublicApiRejectedError } from '../../src/modules/monetization/public-api/public-api.errors.js';
import { PublicApiStore } from '../../src/modules/monetization/public-api/public-api.store.js';
import type { PublicApiRedis } from '../../src/modules/monetization/public-api/public-api.types.js';
import { MeterService } from '../../src/modules/monetization/public-api/usage/meter.service.js';
import { UsageRollupService } from '../../src/modules/monetization/public-api/usage/usage-rollup.service.js';
import type { DataRightsRegistry } from '../../src/infra/data-rights/data-rights.registry.js';
import type { DataRightsContributor } from '../../src/infra/data-rights/data-rights.types.js';
import { FakeConfigStore } from '../modules/entitlement/support/fakes.js';
import { businessOwner } from '../../src/modules/monetization/public-api/public-api.owner.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const MIGRATIONS_DIR = join(import.meta.dirname, '../../src/migrations');
const BUSINESS = randomUUID();
const ACTOR = randomUUID();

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

describe('the public API against PostgreSQL and Redis', () => {
  let dataSource: DataSource;
  let redis: Redis;
  let store: PublicApiStore;
  let planId: string;
  let applicationId: string;
  const key = mintPrefixedSecret('jk_');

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

    const plan = await store.transaction(async (manager) =>
      store.insertPlan(
        {
          slug: `base_${randomUUID().slice(0, 8)}`,
          name: 'Base',
          description: null,
          includedCallsPerMonth: 5,
          rateLimitPerMinute: 3,
          scopes: ['places:read'],
          fields: { places: ['name'] },
          priceMinor: 0,
          currency: 'USD',
        },
        ACTOR,
        manager,
      ),
    );
    planId = plan.id;
    const application = await store.transaction(async (manager) =>
      store.insertApplication(
        {
          owner: businessOwner(BUSINESS),
          apiPlanId: planId,
          name: 'CRM',
          description: null,
          apiVersion: '1',
          createdBy: ACTOR,
        },
        manager,
      ),
    );
    applicationId = application.id;
    await store.transaction(async (manager) =>
      store.insertKey(
        {
          applicationId,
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
  }, 240_000);

  afterAll(async () => {
    await redis.del(redisKeys.meterDirty());
    redis.disconnect();
    await dataSource.destroy();
  });

  it('reads a key with its application and tier in one join', async () => {
    const found = await store.keyByHash(key.hash);
    expect(found?.credential.prefix).toBe(key.token.slice(0, 11));
    expect(found?.application).toMatchObject({ id: applicationId, businessId: BUSINESS });
    expect(found?.plan).toMatchObject({
      id: planId,
      includedCallsPerMonth: 5,
      rateLimitPerMinute: 3,
      scopes: ['places:read'],
      fields: { places: ['name'] },
    });
    expect(await store.keyByHash(mintPrefixedSecret('jk_').hash)).toBeNull();
  });

  it('refuses the rows the rules forbid', async () => {
    // A revoked credential names when; an active one does not.
    await expect(
      dataSource.query(
        `INSERT INTO api_keys (application_id, name, key_hash, prefix, scopes, status)
         VALUES ($1, 'x', 'h1', 'p', '{places:read}', 'revoked')`,
        [applicationId],
      ),
    ).rejects.toThrow(/api_keys_revoked_check/u);
    // A credential with no scope is a credential for nothing.
    await expect(
      dataSource.query(
        `INSERT INTO api_keys (application_id, name, key_hash, prefix, scopes) VALUES ($1, 'x', 'h2', 'p', '{}')`,
        [applicationId],
      ),
    ).rejects.toThrow(/api_keys_scopes_check/u);
    // A suspension says why.
    await expect(
      dataSource.query(`UPDATE api_applications SET status = 'suspended' WHERE id = $1`, [
        applicationId,
      ]),
    ).rejects.toThrow(/api_applications_suspension_check/u);
    // A resource outside the catalogue cannot be metered.
    await expect(
      dataSource.query(
        `INSERT INTO api_usage_daily (application_id, day, resource, calls) VALUES ($1, '2026-09-01', 'users', 1)`,
        [applicationId],
      ),
    ).rejects.toThrow(/api_usage_daily_resource_check/u);
  });

  it('refuses the call after the tier’s per-minute limit, in Redis', async () => {
    const limiter = new RateLimiterService(redis as unknown as PublicApiRedis);
    const now = new Date();
    const scope = randomUUID();
    for (let call = 0; call < 3; call += 1) await limiter.take(scope, 3, now);
    const refused = await limiter.take(scope, 3, now).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(PublicApiRejectedError);
    expect((refused as PublicApiRejectedError).reason).toBe('rate_limited');
  });

  it('meters served calls into the daily table, and a replay neither lowers nor doubles them', async () => {
    const meter = new MeterService(
      redis as unknown as PublicApiRedis,
      store,
      new ApiBillingStore(dataSource),
    );
    const day = new Date('2026-09-10T12:00:00.000Z');
    for (let call = 0; call < 4; call += 1) await meter.record(applicationId, 'places', day);
    let more = true;
    while (more) more = (await meter.flush()).more;
    const read = async () =>
      (await store.dailyBetween(applicationId, '2026-09-01', '2026-10-01')).find(
        (row) => row.day === '2026-09-10' && row.resource === 'places',
      )?.calls;
    expect(await read()).toBe(4);

    // Replay the same count, and a stale lower one: the row keeps the higher.
    await store.upsertDaily([
      { applicationId, day: '2026-09-10', resource: 'places', calls: 4 },
      { applicationId, day: '2026-09-11', resource: 'places', calls: 3 },
    ]);
    await store.upsertDaily([{ applicationId, day: '2026-09-10', resource: 'places', calls: 2 }]);
    expect(await read()).toBe(4);
    await redis.del(redisKeys.meter('2026-09-10', applicationId));
  });

  it('rolls a month up, prices the overage through fee_schedule, and freezes it once ended', async () => {
    // 2,000 bps a call = 0.2 minor units a call (ADR-118 §9): the base is the call count.
    await dataSource.query(
      `INSERT INTO fee_schedule (stream, plan_id, effective_date, fee_type, value, currency)
       VALUES ('api_overage', $1, '2026-01-01', 'pct', 2000, 'USD')`,
      [planId],
    );
    const fees = new FeeResolverService(
      new FeeStore(dataSource.getRepository(FeeScheduleRowEntity)),
      new FakeConfigStore() as unknown as ConfigStore,
    );
    const providers = {
      describe: async () => new Map([[BUSINESS, { country: null }]]),
    } as unknown as ServiceProvidersPort;
    const rollup = new UsageRollupService(store, fees, providers);

    // September: 4 (the 10th) + 3 (the 11th) = 7 calls, 5 included, 2 over.
    await store.upsertDaily([{ applicationId, day: '2026-09-12', resource: 'places', calls: 13 }]);
    await rollup.run(new Date('2026-09-26T10:05:00.000Z'));
    const open = (await store.monthsOf(applicationId, 12)).find((row) => row.month === '2026-09');
    expect(open).toMatchObject({
      calls: 20,
      overageCalls: 15,
      // 15 calls × 2,000 bps = 3 minor units.
      overageAmountMinor: 3,
      currency: 'USD',
      status: 'open',
      closedAt: null,
    });
    expect(open?.feeScheduleId).not.toBeNull();

    // A second run recomputes the same figures rather than adding to them.
    await rollup.run(new Date('2026-09-26T11:05:00.000Z'));
    expect(
      (await store.monthsOf(applicationId, 12)).find((row) => row.month === '2026-09'),
    ).toMatchObject({ calls: 20, overageCalls: 15, overageAmountMinor: 3 });

    // The first run after the month ends closes it…
    await rollup.run(new Date('2026-10-01T00:05:00.000Z'));
    const closed = (await store.monthsOf(applicationId, 12)).find((row) => row.month === '2026-09');
    expect(closed?.status).toBe('closed');
    expect(closed?.closedAt).not.toBeNull();

    // …and a counter that arrives later never moves it.
    await store.upsertDaily([{ applicationId, day: '2026-09-30', resource: 'places', calls: 500 }]);
    await rollup.run(new Date('2026-10-01T01:05:00.000Z'));
    expect(
      (await store.monthsOf(applicationId, 12)).find((row) => row.month === '2026-09'),
    ).toMatchObject({ calls: 20, status: 'closed' });
  });

  it('detaches a person on erasure and keeps the business’s rows', async () => {
    const registered: DataRightsContributor[] = [];
    const registry = {
      register: (entry: DataRightsContributor) => registered.push(entry),
    } as unknown as DataRightsRegistry;
    new PublicApiDataRightsContributor(
      registry,
      store,
      new ApiBillingStore(dataSource),
    ).onModuleInit();
    const contributor = registered[0];
    const exported = (await contributor?.exportFor(ACTOR)) as { keys: unknown[] };
    expect(exported.keys).toHaveLength(1);

    const outcome = await contributor?.erase(ACTOR);
    expect(outcome?.removed).toEqual({});
    expect(outcome?.retained?.['public_api_actor_references']).toBeGreaterThanOrEqual(3);
    expect((await store.findApplication(applicationId))?.createdBy).toBeNull();
    // The key still works for the colleagues who run the integration.
    expect((await store.keyByHash(key.hash))?.credential.status).toBe('active');
    const after = (await contributor?.exportFor(ACTOR)) as { keys: unknown[] } | undefined;
    expect(after?.keys).toHaveLength(0);
  });
});
