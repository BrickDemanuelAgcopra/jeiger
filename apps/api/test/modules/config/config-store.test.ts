/**
 * `ConfigStore` — scope resolution, the cache, and what happens when either
 * misbehaves (P07 acceptance: "unit tests for scope resolution + cache
 * invalidation").
 *
 * Built on the narrow ports rather than on containers: the rules under test are
 * "brand beats plan beats region beats global", "a write drops exactly one
 * entry" and "a bad row does not take down the request", none of which is a
 * statement about PostgreSQL or Redis. The statements that *are* about them —
 * that the migration applies, that the audit trigger fires — are in
 * `test/integration/config.integration.test.ts`.
 */

import { CONFIG_KEYS_WITHOUT_DEFAULT } from '@jeiger/contracts';
import { Logger } from '@nestjs/common';
import type { Repository } from 'typeorm';
import type { DataSource, EntityManager } from 'typeorm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { runInBrand } from '../../../src/common/brand-scope.js';
import type { RedisMultiKeyValue } from '../../../src/infra/redis/redis.types.js';
import type { AuditService } from '../../../src/modules/config/audit.service.js';
import { configCacheKey } from '../../../src/modules/config/config-cache.js';
import { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import { ConfigValueUnavailableError } from '../../../src/modules/config/config-store.types.js';
import type { ConfigSetting } from '../../../src/modules/config/entities/config-setting.entity.js';
import { FakeCache, FakeSettingsRepository, settingRow } from './support/fakes.js';

const PLAN_ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

interface Harness {
  store: ConfigStore;
  cache: FakeCache;
  settings: FakeSettingsRepository;
  queries: { sql: string; parameters: unknown[] }[];
  audits: Parameters<AuditService['record']>[0][];
  deleted: { key: string; scope: string }[];
}

/**
 * Wires the real `ConfigStore` to fakes.
 *
 * The transaction callback is invoked with a manager that records rather than
 * executes, so `set`/`remove` are exercised end to end — including the fact
 * that the audit row is written *inside* the same transaction, which is the
 * property `AuditService`'s signature exists to allow.
 */
function harness(): Harness {
  const cache = new FakeCache();
  const settings = new FakeSettingsRepository();
  const queries: Harness['queries'] = [];
  const audits: Harness['audits'] = [];
  const deleted: Harness['deleted'] = [];
  let inTransaction = false;

  const manager = {
    query: async (sql: string, parameters: unknown[]) => {
      queries.push({ sql, parameters });
      return [];
    },
    findOne: async (_entity: unknown, options: { where: { key: string; scope: string } }) =>
      (await settings.find({ where: options.where }))[0] ?? null,
    delete: async (_entity: unknown, criteria: { key: string; scope: string }) => {
      deleted.push(criteria);
      settings.rows = settings.rows.filter(
        (row) => !(row.key === criteria.key && row.scope === criteria.scope),
      );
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
    record: async (record: Parameters<AuditService['record']>[0], passed?: EntityManager) => {
      // The assertion that matters: a change and its audit row share one
      // transaction. Recorded here rather than asserted in every test.
      expect(inTransaction, 'audit was written outside the mutation transaction').toBe(true);
      expect(passed, 'audit was not given the transaction manager').toBe(manager);
      audits.push(record);
    },
  } as unknown as AuditService;

  const store = new ConfigStore(
    settings as unknown as Repository<ConfigSetting>,
    dataSource,
    cache as RedisMultiKeyValue,
    audit,
  );

  return { store, cache, settings, queries, audits, deleted };
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('ConfigStore.get — scope resolution', () => {
  it.each([
    { present: ['global', 'region:US', `plan:${PLAN_ID}`, 'brand:acme'], expected: 9 },
    { present: ['global', 'region:US', `plan:${PLAN_ID}`], expected: 7 },
    { present: ['global', 'region:US'], expected: 5 },
    { present: ['global'], expected: 3 },
    { present: [], expected: 3 },
  ])(
    'prefers brand over plan over region over global (rows: $present)',
    async ({ present, expected }) => {
      // A fresh harness per case rather than deleting rows from one: with rows
      // deleted underneath it a warm cache would keep answering from the
      // removed scope, which is correct behaviour and would make the assertion
      // about the cache instead of about precedence.
      const values: Record<string, number> = {
        global: 3,
        'region:US': 5,
        [`plan:${PLAN_ID}`]: 7,
        'brand:acme': 9,
      };
      const { store, settings } = harness();
      settings.rows = present.map((scope) => settingRow('rps.best_of', scope, values[scope]));

      const value = await store.get('rps.best_of', {
        brandId: 'acme',
        planId: PLAN_ID,
        region: 'US',
      });
      // The last case has no rows at all: 3 is the PDD §21 catalogued default.
      expect(value).toBe(expected);
    },
  );

  it('reads as the request’s ambient brand when the caller names none (TASK-107a)', async () => {
    const { store, settings } = harness();
    settings.rows = [
      settingRow('rps.best_of', 'global', 3),
      settingRow('rps.best_of', 'brand:acme', 9),
    ];

    expect(await runInBrand('acme', () => store.get('rps.best_of'))).toBe(9);
    expect(await runInBrand('zenith', () => store.get('rps.best_of'))).toBe(3);
    expect(await store.get('rps.best_of')).toBe(3);
    // A brand the caller names wins over the ambient one.
    expect(await runInBrand('zenith', () => store.get('rps.best_of', { brandId: 'acme' }))).toBe(9);
  });

  it('ignores a more specific row the caller has no context for', async () => {
    // A row for `region:GB` must not leak into a request from `US` — the whole
    // point of resolving by the caller's own chain.
    const { store, settings } = harness();
    settings.rows = [
      settingRow('event.max_participants', 'global', 50),
      settingRow('event.max_participants', 'region:GB', 12),
    ];

    expect(await store.get('event.max_participants', { region: 'US' })).toBe(50);
    expect(await store.get('event.max_participants')).toBe(50);
    expect(await store.get('event.max_participants', { region: 'GB' })).toBe(12);
  });

  it('falls back to the catalogued default when no row exists', async () => {
    const { store } = harness();
    // PDD §21: nothing has to be seeded for a documented rule to be readable.
    expect(await store.get('event.invite_expiry_hours')).toBe(72);
    expect(await store.get('costshare.pct_steps')).toEqual([
      10, 20, 30, 40, 50, 60, 70, 80, 90, 100,
    ]);
  });

  it('throws for a key the documents give no default for', async () => {
    const { store } = harness();
    // The `CONFIG_KEYS_WITHOUT_DEFAULT` contract: an unanswered product
    // question must not resolve to a plausible-looking number.
    expect(CONFIG_KEYS_WITHOUT_DEFAULT).toContain('match.extend_limit');
    await expect(store.get('match.extend_limit')).rejects.toBeInstanceOf(
      ConfigValueUnavailableError,
    );
  });

  it('serves such a key once an administrator has set it', async () => {
    const { store, settings } = harness();
    settings.rows = [settingRow('match.extend_limit', 'global', 2)];
    expect(await store.get('match.extend_limit')).toBe(2);
  });

  it('skips a stored row that no longer satisfies its schema', async () => {
    // A row written before a schema tightened must degrade that one setting,
    // not fail the request that reads it.
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { store, settings } = harness();
    settings.rows = [
      settingRow('rps.best_of', 'region:US', 4), // even: cannot resolve a match
      settingRow('rps.best_of', 'global', 5),
    ];

    expect(await store.get('rps.best_of', { region: 'US' })).toBe(5);
    expect(error).toHaveBeenCalledOnce();
    expect(error.mock.calls[0]?.[0]).toContain('rps.best_of@region:US');
  });

  it('falls through to the default when every stored row is invalid', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { store, settings } = harness();
    settings.rows = [settingRow('rps.best_of', 'global', 'three')];

    expect(await store.get('rps.best_of')).toBe(3);
  });
});

describe('ConfigStore.get — cache', () => {
  it('reads the whole scope chain in one MGET', async () => {
    const { store, cache } = harness();
    await store.get('rps.best_of', { brandId: 'acme', planId: PLAN_ID, region: 'US' });

    expect(cache.countOf('mget')).toBe(1);
    expect(cache.calls[0]?.keys).toEqual([
      configCacheKey('rps.best_of', 'brand:acme'),
      configCacheKey('rps.best_of', `plan:${PLAN_ID}`),
      configCacheKey('rps.best_of', 'region:US'),
      configCacheKey('rps.best_of', 'global'),
    ]);
  });

  it('caches absence, so a key with no overrides queries once', async () => {
    const { store, settings } = harness();

    await store.get('rps.cycle_minutes', { region: 'US' });
    expect(settings.findCalls).toBe(1);

    await store.get('rps.cycle_minutes', { region: 'US' });
    await store.get('rps.cycle_minutes', { region: 'US' });
    // Without tombstones this would be three queries for three rows that do
    // not exist, on every read, forever.
    expect(settings.findCalls).toBe(1);
  });

  it('serves a second read entirely from cache', async () => {
    const { store, settings } = harness();
    settings.rows = [settingRow('gift.expiry_days', 'global', 45)];

    expect(await store.get('gift.expiry_days')).toBe(45);
    expect(await store.get('gift.expiry_days')).toBe(45);
    expect(settings.findCalls).toBe(1);
  });

  it('answers from PostgreSQL when Redis is down', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { store, cache, settings } = harness();
    cache.failing = true;
    settings.rows = [settingRow('gift.expiry_days', 'global', 45)];

    // Losing the cache costs latency, not availability: config is on the
    // request path and PostgreSQL alone can answer correctly.
    expect(await store.get('gift.expiry_days')).toBe(45);
    expect(warn).toHaveBeenCalled();
  });
});

describe('ConfigStore.set — invalidation and audit', () => {
  it('drops exactly the entry it wrote, and no other', async () => {
    const { store, cache, settings } = harness();
    settings.rows = [settingRow('rps.best_of', 'global', 3)];

    // Warm both scopes.
    await store.get('rps.best_of', { region: 'US' });
    expect(cache.store.has(configCacheKey('rps.best_of', 'region:US'))).toBe(true);
    expect(cache.store.has(configCacheKey('rps.best_of', 'global'))).toBe(true);

    await store.set('rps.best_of', 'region:US', 5, null);

    // A write to `region:US` cannot change what `global` resolves to, so
    // dropping more than one entry would be throwing away valid cache.
    expect(cache.store.has(configCacheKey('rps.best_of', 'region:US'))).toBe(false);
    expect(cache.store.has(configCacheKey('rps.best_of', 'global'))).toBe(true);
    expect(cache.calls.at(-1)).toEqual({
      op: 'del',
      keys: [configCacheKey('rps.best_of', 'region:US')],
    });
  });

  it('makes the new value visible on the next read', async () => {
    const { store, settings } = harness();
    settings.rows = [settingRow('gift.expiry_days', 'global', 45)];
    expect(await store.get('gift.expiry_days')).toBe(45);

    await store.set('gift.expiry_days', 'global', 60, null);
    // The fake repository is the "database"; the real upsert is exercised in
    // the integration test. What matters here is that the stale entry is gone.
    settings.rows = [settingRow('gift.expiry_days', 'global', 60)];

    expect(await store.get('gift.expiry_days')).toBe(60);
  });

  it('upserts in one statement rather than reading then writing', async () => {
    const { store, queries } = harness();
    await store.set('rps.best_of', 'global', 5, null);

    expect(queries).toHaveLength(1);
    expect(queries[0]?.sql).toContain('ON CONFLICT (key, scope)');
    // Parameterised, never interpolated (CLAUDE.md, Absolute prohibitions).
    expect(queries[0]?.parameters).toEqual(['rps.best_of', 'global', '5', null]);
  });

  it('rejects a value the key’s schema does not accept, and writes nothing', async () => {
    const { store, queries, audits } = harness();

    await expect(store.set('rps.best_of', 'global', 4, null)).rejects.toThrow(
      /not valid for its schema/u,
    );
    await expect(store.set('rps.render_mode', 'global', 'vr', null)).rejects.toThrow();

    expect(queries).toHaveLength(0);
    expect(audits).toHaveLength(0);
  });

  it('audits the change with both sides of the diff', async () => {
    const { store, settings, audits } = harness();
    settings.rows = [settingRow('rps.best_of', 'global', 3)];

    await store.set('rps.best_of', 'global', 5, 'a2f1c9d4-0000-4000-8000-000000000001');

    expect(audits).toEqual([
      {
        actorId: 'a2f1c9d4-0000-4000-8000-000000000001',
        action: 'config.set',
        entityType: 'config',
        entityId: 'rps.best_of@global',
        before: 3,
        after: 5,
      },
    ]);
  });

  it('records a create as before: null', async () => {
    const { store, audits } = harness();
    await store.set('rps.best_of', 'region:US', 5, null);
    expect(audits[0]?.before).toBeNull();
    expect(audits[0]?.after).toBe(5);
  });

  it('commits the row even if invalidation fails, and says so', async () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { store, cache, queries } = harness();
    await store.get('rps.best_of');
    cache.failing = true;

    await expect(store.set('rps.best_of', 'global', 5, null)).resolves.toBeDefined();

    // Rolling back a committed audit row over a failed cache delete would be
    // the worse trade; the TTL heals the entry.
    expect(queries).toHaveLength(1);
    expect(error).toHaveBeenCalled();
  });
});

describe('ConfigStore.remove', () => {
  it('removes the row, audits it and invalidates that one entry', async () => {
    const { store, cache, settings, audits, deleted } = harness();
    settings.rows = [settingRow('rps.best_of', 'region:US', 5)];
    await store.get('rps.best_of', { region: 'US' });

    await expect(store.remove('rps.best_of', 'region:US', null)).resolves.toBe(true);

    expect(deleted).toEqual([{ key: 'rps.best_of', scope: 'region:US' }]);
    expect(cache.store.has(configCacheKey('rps.best_of', 'region:US'))).toBe(false);
    expect(audits).toEqual([
      {
        actorId: null,
        action: 'config.delete',
        entityType: 'config',
        entityId: 'rps.best_of@region:US',
        before: 5,
        after: null,
      },
    ]);
  });

  it('leaves the key readable from the next scope down', async () => {
    const { store, settings } = harness();
    settings.rows = [
      settingRow('gift.expiry_days', 'global', 45),
      settingRow('gift.expiry_days', 'region:US', 10),
    ];
    expect(await store.get('gift.expiry_days', { region: 'US' })).toBe(10);

    await store.remove('gift.expiry_days', 'region:US', null);

    expect(await store.get('gift.expiry_days', { region: 'US' })).toBe(45);
  });

  it('reports a missing row rather than a silent success', async () => {
    const { store, audits } = harness();
    await expect(store.remove('rps.best_of', 'region:US', null)).resolves.toBe(false);
    expect(audits).toHaveLength(0);
  });
});
