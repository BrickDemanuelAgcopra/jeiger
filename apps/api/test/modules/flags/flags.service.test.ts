/**
 * `FlagsService` — the cache, the write path, and what happens when the
 * infrastructure under it misbehaves.
 *
 * Built on the narrow ports rather than containers: the rules under test are
 * "absence is cached", "a write drops exactly one entry and announces itself",
 * "the audit row shares the mutation's transaction" and "every failure resolves
 * the flag off". None of those is a statement about Redis or PostgreSQL; the
 * ones that are — that the migration applies, that the CHECK constraints hold,
 * that `admin_audit` refuses an update — live in
 * `test/integration/flags.integration.test.ts`.
 */

import { FLAG_KEYS } from '@jeiger/contracts';
import { Logger } from '@nestjs/common';
import type { DataSource, EntityManager, Repository } from 'typeorm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { runInBrand } from '../../../src/common/brand-scope.js';
import type { EventBusPublisher } from '../../../src/infra/event-bus/event-bus.publisher.js';
import type { RedisMultiKeyValue } from '../../../src/infra/redis/redis.types.js';
import type { AuditService } from '../../../src/modules/config/audit.service.js';
import type { FeatureFlag } from '../../../src/modules/flags/entities/feature-flag.entity.js';
import { EarlyAccessRegistry } from '../../../src/modules/flags/early-access.registry.js';
import { flagCacheKey } from '../../../src/modules/flags/flag-cache.js';
import { FlagsService } from '../../../src/modules/flags/flags.service.js';
import { FlagNotCataloguedError } from '../../../src/modules/flags/flags.types.js';
import { FakeCache, FakeFlagsRepository, FakePublisher, flagRow } from './support/fakes.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';

/** TASK-107a · no brand switches anything off here; the brands suite proves the rule. */
const NO_BRAND_FEATURES = { get: async () => [] } as unknown as ConfigStore;

const USER = 'c0ffee00-0000-4000-8000-000000000001';
const ADMIN = 'a2f1c9d4-0000-4000-8000-000000000001';

interface Harness {
  service: FlagsService;
  cache: FakeCache;
  flags: FakeFlagsRepository;
  publisher: FakePublisher;
  queries: { sql: string; parameters: unknown[] }[];
  audits: Parameters<AuditService['record']>[0][];
  deleted: { key: string }[];
  earlyAccess: EarlyAccessRegistry;
}

/**
 * Wires the real `FlagsService` to fakes.
 *
 * The transaction callback is invoked with a manager that records rather than
 * executes, so `set`/`remove` run end to end — including the assertion that the
 * audit row is written *inside* the same transaction, which is the property
 * `AuditService.record`'s signature exists to allow.
 */
function harness(brandFeatures: ConfigStore = NO_BRAND_FEATURES): Harness {
  const cache = new FakeCache();
  const flags = new FakeFlagsRepository();
  const publisher = new FakePublisher();
  const queries: Harness['queries'] = [];
  const audits: Harness['audits'] = [];
  const deleted: Harness['deleted'] = [];
  const earlyAccess = new EarlyAccessRegistry();
  let inTransaction = false;

  const manager = {
    query: async (sql: string, parameters: unknown[]) => {
      queries.push({ sql, parameters });
      return [];
    },
    findOne: async (_entity: unknown, options: { where: { key: string } }) =>
      await flags.findOne(options),
    delete: async (_entity: unknown, criteria: { key: string }) => {
      deleted.push(criteria);
      flags.rows = flags.rows.filter((row) => row.key !== criteria.key);
      return { affected: 1 };
    },
  } as unknown as EntityManager;

  const dataSource = {
    transaction: async <T>(runInTransaction: (manager: EntityManager) => Promise<T>) => {
      inTransaction = true;
      try {
        return await runInTransaction(manager);
      } finally {
        inTransaction = false;
      }
    },
  } as unknown as DataSource;

  const audit = {
    record: async (entry: Parameters<AuditService['record']>[0], passed?: EntityManager) => {
      expect(inTransaction, 'audit was written outside the mutation transaction').toBe(true);
      expect(passed, 'audit was not given the transaction manager').toBe(manager);
      audits.push(entry);
    },
  } as unknown as AuditService;

  const service = new FlagsService(
    flags as unknown as Repository<FeatureFlag>,
    dataSource,
    cache as RedisMultiKeyValue,
    audit,
    publisher as unknown as EventBusPublisher,
    earlyAccess,
    brandFeatures,
  );

  return { service, cache, flags, publisher, queries, audits, deleted, earlyAccess };
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('isOn', () => {
  it('resolves a stored flag', async () => {
    const { service, flags } = harness();
    flags.rows = [flagRow('date_events', 'enabled')];

    expect(await service.isOn('date_events')).toBe(true);
  });

  it('resolves a flag with no row to its shipped default: off', async () => {
    // The direction that matters. A flag added by a deploy that has not been
    // seeded yet must hide its feature, not release it.
    const { service } = harness();
    expect(await service.isOn('date_events')).toBe(false);
  });

  it('passes the flag key to the rollout hash', async () => {
    // Two flags at the same percentage must not select the same users; the
    // service is what supplies the key that makes them independent.
    const { service, flags } = harness();
    flags.rows = FLAG_KEYS.map((definition) => flagRow(definition.key, 'rollout', 50));

    const results = await Promise.all(
      FLAG_KEYS.map(async (definition) => service.isOn(definition.key, { userId: USER })),
    );
    expect(new Set(results).size).toBe(2);
  });
});

const targeted = () => [flagRow('date_events', 'enabled', 0, { earlyAccess: true })];

describe('early access (TASK-092g)', () => {
  it('is on for a caller whose plan grants early_access, off otherwise', async () => {
    const { service, flags, earlyAccess } = harness();
    flags.rows = targeted();
    earlyAccess.register(async (context) => context.userId === USER);

    expect(await service.isOn('date_events', { userId: USER })).toBe(true);
    expect(await service.isOn('date_events', { userId: ADMIN })).toBe(false);
  });

  it('is off for a signed-out caller, with no resolver, or when the resolver throws', async () => {
    const { service, flags, earlyAccess } = harness();
    flags.rows = targeted();
    expect(await service.isOn('date_events', { userId: USER })).toBe(false);

    const resolver = vi.fn(async () => true);
    earlyAccess.register(resolver);
    expect(await service.isOn('date_events', {})).toBe(false);
    expect(resolver).not.toHaveBeenCalled();

    earlyAccess.register(async () => {
      throw new Error('entitlements unreachable');
    });
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    expect(await service.isOn('date_events', { userId: USER })).toBe(false);
  });

  it('never asks the resolver for a flag whose targeting does not name the dimension', async () => {
    const { service, flags, earlyAccess } = harness();
    flags.rows = FLAG_KEYS.map((definition) => flagRow(definition.key, 'enabled'));
    const resolver = vi.fn(async () => true);
    earlyAccess.register(resolver);

    await service.evaluateAll({ userId: USER });
    await service.isOn('date_events', { userId: USER });
    expect(resolver).not.toHaveBeenCalled();
  });

  it('asks once per evaluateAll however many flags name it', async () => {
    const { service, flags, earlyAccess } = harness();
    flags.rows = [
      flagRow('date_events', 'enabled', 0, { earlyAccess: true }),
      flagRow('ads', 'enabled', 0, { earlyAccess: true }),
    ];
    const resolver = vi.fn(async () => true);
    earlyAccess.register(resolver);

    const resolved = await service.evaluateAll({ userId: USER });
    expect(resolved['date_events']).toBe(true);
    expect(resolved['ads']).toBe(true);
    expect(resolver).toHaveBeenCalledTimes(1);
  });
});

/** A brand feature set that switches these flags off. */
function switchedOff(keys: string[]): ConfigStore {
  return { get: vi.fn(async () => keys) } as unknown as ConfigStore;
}

describe('a brand’s storefront (TASK-107a)', () => {
  it('turns off what the brand switched off, for that brand only', async () => {
    const config = switchedOff(['date_events']);
    const { service, flags } = harness(config);
    flags.rows = [flagRow('date_events', 'enabled'), flagRow('rps_challenge', 'enabled')];

    expect(await service.isOn('date_events', { brandId: 'acme' })).toBe(false);
    expect(await service.isOn('rps_challenge', { brandId: 'acme' })).toBe(true);
    expect((await service.evaluateAll({ brandId: 'acme' }))['date_events']).toBe(false);
    expect(await service.allowsFeature('event.create.date', { brandId: 'acme' })).toBe(false);
    expect(config.get).toHaveBeenCalledWith('brand.disabled_features', { brandId: 'acme' });
  });

  it('asks nothing for the core', async () => {
    const config = switchedOff(['date_events']);
    const { service, flags } = harness(config);
    flags.rows = [flagRow('date_events', 'enabled')];
    expect(await service.isOn('date_events')).toBe(true);
    expect(config.get).not.toHaveBeenCalled();
  });

  it('takes the ambient brand when the caller names none', async () => {
    const { service, flags } = harness(switchedOff(['date_events']));
    flags.rows = [flagRow('date_events', 'enabled')];
    expect(await runInBrand('acme', () => service.isOn('date_events'))).toBe(false);
    expect(await service.isOn('date_events')).toBe(true);
  });

  it('turns every flag off when the brand’s feature set cannot be read', async () => {
    const broken = {
      get: vi.fn(async () => Promise.reject(new Error('database down'))),
    } as unknown as ConfigStore;
    const { service, flags } = harness(broken);
    flags.rows = [flagRow('date_events', 'enabled')];
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    expect(await service.isOn('date_events', { brandId: 'acme' })).toBe(false);
    expect(Object.values(await service.evaluateAll({ brandId: 'acme' }))).not.toContain(true);
  });
});

describe('evaluateAll', () => {
  it('answers for every catalogued flag, including unseeded ones', async () => {
    const { service, flags } = harness();
    flags.rows = [flagRow('date_events', 'enabled')];

    const resolved = await service.evaluateAll();
    expect(Object.keys(resolved).toSorted()).toEqual(
      FLAG_KEYS.map((definition) => definition.key).toSorted(),
    );
    expect(resolved['date_events']).toBe(true);
    expect(resolved['gift_this']).toBe(false);
  });

  it('reads the cache once, not once per flag', async () => {
    const { service, cache } = harness();
    await service.evaluateAll();

    expect(cache.countOf('mget')).toBe(1);
  });

  it('caches absence, so a second pass does not query again', async () => {
    const { service, flags } = harness();
    await service.evaluateAll();
    const afterFirst = flags.findCalls;

    await service.evaluateAll();
    expect(flags.findCalls).toBe(afterFirst);
  });
});

describe('allowsFeature', () => {
  it('is true when no flag gates the capability', async () => {
    // Most feature keys are governed by a plan alone, and `can()` must not
    // invent a flag for them — nor pay a Redis round-trip to find that out.
    const { service, cache } = harness();

    expect(await service.allowsFeature('badges')).toBe(true);
    expect(cache.countOf('mget')).toBe(0);
  });

  it('is false while the gating flag is off', async () => {
    const { service } = harness();
    expect(await service.allowsFeature('event.create.date')).toBe(false);
  });

  it('is true once the gating flag is on', async () => {
    const { service, flags } = harness();
    flags.rows = [flagRow('date_events', 'enabled')];

    expect(await service.allowsFeature('event.create.date')).toBe(true);
  });
});

describe('caching', () => {
  it('serves a second read from the cache', async () => {
    const { service, flags } = harness();
    flags.rows = [flagRow('date_events', 'enabled')];

    await service.isOn('date_events');
    const afterFirst = flags.findCalls;
    await service.isOn('date_events');

    expect(flags.findCalls).toBe(afterFirst);
  });

  it('falls back to PostgreSQL when Redis cannot be read', async () => {
    const { service, cache, flags } = harness();
    flags.rows = [flagRow('date_events', 'enabled')];
    cache.failing = true;

    // Losing the cache costs latency, not availability: a flag check runs on
    // every gated action and PostgreSQL alone answers it correctly.
    expect(await service.isOn('date_events')).toBe(true);
  });

  it('logs rather than throws when the cache cannot be written', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { service, cache } = harness();
    cache.failing = true;

    await service.isOn('date_events');
    expect(warn).toHaveBeenCalled();
  });

  it('treats a row whose state no longer parses as unset, and says so', async () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { service, flags } = harness();
    flags.rows = [{ ...flagRow('date_events', 'enabled'), state: 'on' as never }];

    // Off, not a 500: one bad row must not take down every gated endpoint.
    expect(await service.isOn('date_events')).toBe(false);
    expect(error).toHaveBeenCalledOnce();
  });
});

describe('set', () => {
  it('upserts in one statement and audits inside the transaction', async () => {
    const { service, queries, audits } = harness();

    await service.set(
      'masonry_home_v2',
      { state: 'rollout', rolloutPct: 10, targeting: { countries: ['US'] } },
      ADMIN,
    );

    expect(queries).toHaveLength(1);
    expect(queries[0]?.sql).toContain('ON CONFLICT (key)');
    expect(audits).toEqual([
      {
        actorId: ADMIN,
        action: 'flag.set',
        entityType: 'feature_flag',
        entityId: 'masonry_home_v2',
        before: null,
        after: { state: 'rollout', rolloutPct: 10, targeting: { countries: ['US'] } },
      },
    ]);
  });

  it('reports the previous record so the console can show a diff', async () => {
    const { service, flags } = harness();
    flags.rows = [flagRow('masonry_home_v2', 'rollout', 10)];

    const { before } = await service.set(
      'masonry_home_v2',
      { state: 'rollout', rolloutPct: 25, targeting: {} },
      ADMIN,
    );
    expect(before).toEqual({ state: 'rollout', rolloutPct: 10, targeting: {} });
  });

  it('drops exactly the one cache entry that changed', async () => {
    const { service, cache } = harness();
    await service.evaluateAll();

    await service.set('date_events', { state: 'enabled', rolloutPct: 0, targeting: {} }, ADMIN);

    const dels = cache.calls.filter((call) => call.op === 'del');
    expect(dels).toEqual([{ op: 'del', keys: [flagCacheKey('date_events')] }]);
  });

  it('announces flag.updated after the write', async () => {
    const { service, publisher } = harness();

    await service.set(
      'masonry_home_v2',
      { state: 'rollout', rolloutPct: 10, targeting: {} },
      ADMIN,
    );

    expect(publisher.published).toEqual([
      {
        name: 'flag.updated',
        actor: { type: 'admin', id: ADMIN },
        subject: { type: 'feature_flag', id: 'masonry_home_v2' },
        payload: { key: 'masonry_home_v2', state: 'rollout', rolloutPct: 10 },
      },
    ]);
  });

  it('never puts a targeting rule on the stream', async () => {
    // A stream is read by deployables that must not learn who a flag targets
    // any more than an HTTP client may.
    const { service, publisher } = harness();
    await service.set(
      'bee_pilot',
      { state: 'beta', rolloutPct: 0, targeting: { cohort: [USER] } },
      ADMIN,
    );

    expect(JSON.stringify(publisher.published)).not.toContain(USER);
  });

  it('does not fail the write when the stream is unreachable', async () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { service, publisher, audits } = harness();
    publisher.failing = true;

    await expect(
      service.set('date_events', { state: 'enabled', rolloutPct: 0, targeting: {} }, ADMIN),
    ).resolves.toBeDefined();
    // The row is committed and the cache is already invalidated, so api-core is
    // correct; a failed publish costs a stale cache tag elsewhere.
    expect(audits).toHaveLength(1);
    expect(error).toHaveBeenCalled();
  });

  it('refuses an uncatalogued key', async () => {
    const { service, queries } = harness();

    await expect(
      service.set(
        'ai_photo_feedback.US',
        { state: 'enabled', rolloutPct: 0, targeting: {} },
        ADMIN,
      ),
    ).rejects.toBeInstanceOf(FlagNotCataloguedError);
    expect(queries).toHaveLength(0);
  });

  it('refuses a value its schema rejects', async () => {
    const { service, queries } = harness();

    await expect(
      service.set('date_events', { state: 'enabled', rolloutPct: 250, targeting: {} }, ADMIN),
    ).rejects.toThrow();
    expect(queries).toHaveLength(0);
  });
});

describe('remove', () => {
  it('deletes the row, audits it and announces the default', async () => {
    const { service, flags, audits, deleted, publisher } = harness();
    flags.rows = [flagRow('date_events', 'enabled')];

    expect(await service.remove('date_events', ADMIN)).toBe(true);
    expect(deleted).toEqual([{ key: 'date_events' }]);
    expect(audits[0]).toMatchObject({
      action: 'flag.delete',
      entityId: 'date_events',
      before: { state: 'enabled', rolloutPct: 0, targeting: {} },
      after: null,
    });
    // The flag is not gone, it is back to off — and everything downstream needs
    // to hear that as much as it needs to hear a flip.
    expect(publisher.published[0]?.payload).toEqual({
      key: 'date_events',
      state: 'disabled',
      rolloutPct: 0,
    });
  });

  it('leaves the flag readable, at its default', async () => {
    const { service, flags } = harness();
    flags.rows = [flagRow('date_events', 'enabled')];

    await service.remove('date_events', ADMIN);
    expect(await service.isOn('date_events')).toBe(false);
  });

  it('reports a missing row rather than a silent success', async () => {
    const { service, audits, publisher } = harness();

    expect(await service.remove('date_events', ADMIN)).toBe(false);
    expect(audits).toHaveLength(0);
    expect(publisher.published).toHaveLength(0);
  });
});

describe('admin reads', () => {
  it('returns every stored row', async () => {
    const { service, flags } = harness();
    flags.rows = [flagRow('date_events', 'enabled'), flagRow('gift_this', 'beta')];

    const rows = await service.allRows();
    expect([...rows.keys()].toSorted()).toEqual(['date_events', 'gift_this']);
    expect(rows.get('date_events')).toMatchObject({ state: 'enabled', updatedBy: null });
  });

  it('returns undefined for a flag with no row', async () => {
    const { service } = harness();
    expect(await service.rowFor('date_events')).toBeUndefined();
  });
});
