/**
 * `config` and `admin_audit` against a real PostgreSQL (P07 acceptance:
 * "migration test proves audit rows are immutable").
 *
 * Everything here needs a database and cannot be established any other way:
 *
 *  - the migration applies, seeds and reverts cleanly;
 *  - `admin_audit` refuses `UPDATE`, `DELETE` **and** `TRUNCATE`, the last of
 *    which is the one a row-level trigger would miss;
 *  - `(key, scope)` is a real constraint, so one setting cannot have two rows;
 *  - `ConfigStore` resolves through all four scopes against real rows and its
 *    upsert really is one statement.
 */

import { CONFIG_KEYS_WITHOUT_DEFAULT, configKey } from '@jeiger/contracts';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { configCacheKey } from '../../src/modules/config/config-cache.js';
import { ConfigStore } from '../../src/modules/config/config-store.service.js';
import { ConfigValueUnavailableError } from '../../src/modules/config/config-store.types.js';
import { ConfigSetting } from '../../src/modules/config/entities/config-setting.entity.js';
import { configDefaultRows } from '../../src/modules/config/seed/config-defaults.js';
import type { RedisMultiKeyValue } from '../../src/infra/redis/redis.types.js';

const PLAN_ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const ACTOR_ID = 'a2f1c9d4-0000-4000-8000-000000000001';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

/** An in-memory stand-in for Redis: the cache is not what this file is testing. */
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

async function tableNames(dataSource: DataSource): Promise<string[]> {
  const rows: { table_name: string }[] = await dataSource.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name",
  );
  return rows.map((row) => row.table_name);
}

describe('config and admin_audit', () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
  });

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeEach(async () => {
    // Each test starts from the migrated schema, freshly applied. Reverting and
    // re-applying rather than truncating is deliberate: `TRUNCATE admin_audit`
    // is one of the statements under test and the trigger refuses it.
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    const runner = dataSource.createQueryRunner();
    try {
      await new CreateConfigAndAdminAudit1789000000000().up(runner);
    } finally {
      await runner.release();
    }
  });

  describe('migration', () => {
    it('creates both tables', async () => {
      expect(await tableNames(dataSource)).toEqual(['admin_audit', 'config']);
    });

    it('seeds every catalogued default at global scope, and nothing else', async () => {
      const rows: { key: string; scope: string }[] = await dataSource.query(
        'SELECT key, scope FROM config ORDER BY key',
      );

      expect(rows).toHaveLength(configDefaultRows().length);
      expect(new Set(rows.map((row) => row.scope))).toEqual(new Set(['global']));
      for (const key of CONFIG_KEYS_WITHOUT_DEFAULT) {
        expect(
          rows.some((row) => row.key === key),
          `${key} must not be seeded`,
        ).toBe(false);
      }
    });

    it('stores each value as the JSON document the catalogue declares', async () => {
      const [row]: { value_json: unknown }[] = await dataSource.query(
        "SELECT value_json FROM config WHERE key = 'costshare.pct_steps' AND scope = 'global'",
      );
      expect(row?.value_json).toEqual(configKey('costshare.pct_steps')?.default);

      const [scalar]: { value_json: unknown }[] = await dataSource.query(
        "SELECT value_json FROM config WHERE key = 'rps.best_of' AND scope = 'global'",
      );
      // A scalar survives the `text[] → jsonb` seed path as a number, not "3".
      expect(scalar?.value_json).toBe(3);
    });

    it('reverts cleanly, function and all', async () => {
      const runner = dataSource.createQueryRunner();
      try {
        await new CreateConfigAndAdminAudit1789000000000().down(runner);
      } finally {
        await runner.release();
      }

      expect(await tableNames(dataSource)).toEqual([]);
      const functions: { count: string }[] = await dataSource.query(
        "SELECT count(*)::text AS count FROM pg_proc WHERE proname = 'admin_audit_append_only'",
      );
      expect(functions[0]?.count).toBe('0');
    });

    it('re-seeds nothing on a second run, and never overwrites a stored value', async () => {
      await dataSource.query(
        "UPDATE config SET value_json = '5'::jsonb WHERE key = 'rps.best_of' AND scope = 'global'",
      );

      const runner = dataSource.createQueryRunner();
      try {
        // `insertConfigDefaults` is what `pnpm db:seed` re-runs on every deploy.
        const { insertConfigDefaults } =
          await import('../../src/modules/config/seed/config-defaults.js');
        await insertConfigDefaults(runner);
      } finally {
        await runner.release();
      }

      const [row]: { value_json: unknown }[] = await dataSource.query(
        "SELECT value_json FROM config WHERE key = 'rps.best_of' AND scope = 'global'",
      );
      // A seeder that "restored defaults" here would silently revert a product
      // decision on every deploy.
      expect(row?.value_json).toBe(5);
    });
  });

  describe('config constraints', () => {
    it('allows one row per key per scope and refuses a second', async () => {
      await dataSource.query(
        "INSERT INTO config (key, scope, value_json) VALUES ('rps.best_of', 'region:US', '5'::jsonb)",
      );

      await expect(
        dataSource.query(
          "INSERT INTO config (key, scope, value_json) VALUES ('rps.best_of', 'region:US', '7'::jsonb)",
        ),
      ).rejects.toThrow(/duplicate key value|config_pkey/u);
    });

    it('lets the same key hold a different value at each scope', async () => {
      await dataSource.query(`
        INSERT INTO config (key, scope, value_json) VALUES
          ('rps.best_of', 'region:US', '5'::jsonb),
          ('rps.best_of', 'plan:${PLAN_ID}', '7'::jsonb),
          ('rps.best_of', 'brand:acme', '9'::jsonb)
      `);

      const rows: { count: string }[] = await dataSource.query(
        "SELECT count(*)::text AS count FROM config WHERE key = 'rps.best_of'",
      );
      expect(rows[0]?.count).toBe('4');
    });
  });

  describe('admin_audit is append-only', () => {
    beforeEach(async () => {
      await dataSource.query(`
        INSERT INTO admin_audit (actor_id, action, entity_type, entity_id, before_json, after_json)
        VALUES ('${ACTOR_ID}', 'config.set', 'config', 'rps.best_of@global', '3'::jsonb, '5'::jsonb)
      `);
    });

    it('accepts an insert', async () => {
      const rows: { count: string }[] = await dataSource.query(
        'SELECT count(*)::text AS count FROM admin_audit',
      );
      expect(rows[0]?.count).toBe('1');
    });

    it('refuses an UPDATE', async () => {
      await expect(
        dataSource.query("UPDATE admin_audit SET action = 'config.tampered'"),
      ).rejects.toThrow(/append-only/u);
    });

    it('refuses a DELETE', async () => {
      await expect(dataSource.query('DELETE FROM admin_audit')).rejects.toThrow(/append-only/u);
    });

    it('refuses a TRUNCATE', async () => {
      // The one a row-level trigger would miss entirely — and the one that
      // would empty the whole log in a single statement.
      await expect(dataSource.query('TRUNCATE admin_audit')).rejects.toThrow(/append-only/u);
    });

    it('leaves the row untouched after every attempt', async () => {
      await Promise.all(
        [
          "UPDATE admin_audit SET after_json = '9'::jsonb",
          'DELETE FROM admin_audit',
          'TRUNCATE admin_audit',
        ].map((statement) => expect(dataSource.query(statement)).rejects.toThrow()),
      );

      const rows: { action: string; after_json: unknown }[] = await dataSource.query(
        'SELECT action, after_json FROM admin_audit',
      );
      expect(rows).toEqual([{ action: 'config.set', after_json: 5 }]);
    });
  });

  /*
   * -------------------------------------------------------------------------
   * P31 · the Audit Logs console's read
   * -------------------------------------------------------------------------
   */

  describe('AuditService.page against real rows', () => {
    let store: ConfigStore;
    let audit: AuditService;

    beforeEach(() => {
      audit = new AuditService(dataSource);
      store = new ConfigStore(
        dataSource.getRepository(ConfigSetting),
        dataSource,
        new MemoryCache(),
        audit,
      );
    });

    it('returns the row a config edit wrote, with both sides of the diff', async () => {
      /*
       * P31's acceptance criterion — "edit config with audit diff visible" —
       * end to end through the two services that make it true: the write joins
       * the change's transaction, and the read gives the console the before and
       * the after it renders.
       */
      await store.set('rps.best_of', 'region:GB', 5, ACTOR_ID);
      await store.set('rps.best_of', 'region:GB', 7, ACTOR_ID);

      const page = await audit.page({ entityType: 'config', entityId: 'rps.best_of@region:GB' });

      expect(page.items).toHaveLength(2);
      // Newest first, so the console's top row is the change just made.
      expect(page.items[0]).toMatchObject({
        action: 'config.set',
        entityType: 'config',
        entityId: 'rps.best_of@region:GB',
        actorId: ACTOR_ID,
        before: 5,
        after: 7,
      });
      // And the first write, whose `before` is null because nothing was set.
      expect(page.items[1]).toMatchObject({ before: null, after: 5 });
      expect(page.nextCursor).toBeNull();
    });

    it('pages by keyset without skipping a row when the log grows underneath', async () => {
      /*
       * The reason this is keyset and not offset. Three rows are written, one
       * page of two is read, a fourth row arrives at the head, and the second
       * page still returns the third row — an offset of 2 would have returned
       * the second one again and lost the third.
       */
      // Odd values, because `rps.best_of` refuses an even one — "best_of must
      // be odd so a match cannot draw".
      await store.set('rps.best_of', 'region:GB', 1, ACTOR_ID);
      await store.set('rps.best_of', 'region:GB', 3, ACTOR_ID);
      await store.set('rps.best_of', 'region:GB', 5, ACTOR_ID);

      const first = await audit.page({ entityType: 'config', limit: 2 });
      expect(first.items.map((item) => item.after)).toEqual([5, 3]);
      expect(first.nextCursor).not.toBeNull();

      // A new row arrives at the head between the two reads.
      await store.set('rps.best_of', 'region:GB', 7, ACTOR_ID);

      const second = await audit.page({
        entityType: 'config',
        limit: 2,
        cursor: first.nextCursor ?? undefined,
      });
      expect(second.items.map((item) => item.after)).toEqual([1]);
    });

    it('filters by actor, which is the other index the table carries', async () => {
      const other = '99999999-9999-4999-8999-999999999999';
      await store.set('rps.best_of', 'region:GB', 5, ACTOR_ID);
      await store.set('rps.best_of', 'region:US', 7, other);

      const mine = await audit.page({ actorId: ACTOR_ID });
      expect(mine.items).toHaveLength(1);
      expect(mine.items[0]?.entityId).toBe('rps.best_of@region:GB');
    });

    it('reads back a row whose diff is an object, not a scalar', async () => {
      // A flag's targeting and a role grant land in the same two columns as a
      // config number, and the reader knows none of their shapes.
      await audit.record({
        actorId: ACTOR_ID,
        action: 'flag.update',
        entityType: 'feature_flag',
        entityId: 'masonry_home_v2',
        before: { state: 'disabled', targeting: {} },
        after: { state: 'rollout', targeting: { countries: ['GB'] } },
      });

      const page = await audit.page({ entityType: 'feature_flag' });

      expect(page.items[0]?.before).toEqual({ state: 'disabled', targeting: {} });
      expect(page.items[0]?.after).toEqual({
        state: 'rollout',
        targeting: { countries: ['GB'] },
      });
    });

    it('answers an empty page rather than failing when nothing matches', async () => {
      const page = await audit.page({ entityType: 'nothing_writes_this' });
      expect(page).toEqual({ items: [], nextCursor: null });
    });
  });

  describe('ConfigStore against real rows', () => {
    let store: ConfigStore;
    let cache: MemoryCache;

    beforeEach(() => {
      cache = new MemoryCache();
      store = new ConfigStore(
        dataSource.getRepository(ConfigSetting),
        dataSource,
        cache,
        new AuditService(dataSource),
      );
    });

    it('resolves brand over plan over region over global', async () => {
      await dataSource.query(`
        INSERT INTO config (key, scope, value_json) VALUES
          ('rps.best_of', 'region:US', '5'::jsonb),
          ('rps.best_of', 'plan:${PLAN_ID}', '7'::jsonb),
          ('rps.best_of', 'brand:acme', '9'::jsonb)
        ON CONFLICT (key, scope) DO UPDATE SET value_json = EXCLUDED.value_json
      `);

      expect(await store.get('rps.best_of', { region: 'US' })).toBe(5);
      expect(await store.get('rps.best_of', { region: 'US', planId: PLAN_ID })).toBe(7);
      expect(
        await store.get('rps.best_of', { region: 'US', planId: PLAN_ID, brandId: 'acme' }),
      ).toBe(9);
      // The seeded global row, which the migration put there.
      expect(await store.get('rps.best_of')).toBe(3);
    });

    it('writes the row and its audit entry in one transaction', async () => {
      await store.set('rps.best_of', 'region:GB', 5, ACTOR_ID);

      const rows: { value_json: unknown; updated_by: string }[] = await dataSource.query(
        "SELECT value_json, updated_by FROM config WHERE key = 'rps.best_of' AND scope = 'region:GB'",
      );
      expect(rows[0]).toEqual({ value_json: 5, updated_by: ACTOR_ID });

      const audits: {
        action: string;
        entity_id: string;
        before_json: unknown;
        after_json: unknown;
      }[] = await dataSource.query(
        'SELECT action, entity_id, before_json, after_json FROM admin_audit',
      );
      expect(audits).toEqual([
        {
          action: 'config.set',
          entity_id: 'rps.best_of@region:GB',
          before_json: null,
          after_json: 5,
        },
      ]);
    });

    it('upserts an existing row rather than failing on the primary key', async () => {
      await store.set('rps.best_of', 'region:GB', 5, ACTOR_ID);
      await store.set('rps.best_of', 'region:GB', 7, ACTOR_ID);

      const rows: { value_json: unknown }[] = await dataSource.query(
        "SELECT value_json FROM config WHERE key = 'rps.best_of' AND scope = 'region:GB'",
      );
      expect(rows).toEqual([{ value_json: 7 }]);
      // Both writes are in the log, with the second carrying the first's value
      // as its `before`.
      const audits: { before_json: unknown; after_json: unknown }[] = await dataSource.query(
        'SELECT before_json, after_json FROM admin_audit ORDER BY at, after_json',
      );
      expect(audits).toEqual([
        { before_json: null, after_json: 5 },
        { before_json: 5, after_json: 7 },
      ]);
    });

    it('invalidates only the scope it wrote', async () => {
      await store.get('rps.best_of', { region: 'GB' });
      expect(cache.store.has(configCacheKey('rps.best_of', 'global'))).toBe(true);

      await store.set('rps.best_of', 'region:GB', 5, ACTOR_ID);

      expect(cache.store.has(configCacheKey('rps.best_of', 'region:GB'))).toBe(false);
      expect(cache.store.has(configCacheKey('rps.best_of', 'global'))).toBe(true);
      expect(await store.get('rps.best_of', { region: 'GB' })).toBe(5);
    });

    it('removes an override and audits it, leaving the key readable', async () => {
      await store.set('gift.expiry_days', 'region:GB', 10, ACTOR_ID);
      expect(await store.get('gift.expiry_days', { region: 'GB' })).toBe(10);

      await expect(store.remove('gift.expiry_days', 'region:GB', ACTOR_ID)).resolves.toBe(true);

      expect(await store.get('gift.expiry_days', { region: 'GB' })).toBe(90);
      const audits: { action: string }[] = await dataSource.query(
        "SELECT action FROM admin_audit WHERE action = 'config.delete'",
      );
      expect(audits).toHaveLength(1);
    });

    it('refuses a key the documents give no value for until one is stored', async () => {
      await expect(store.get('match.extend_limit')).rejects.toBeInstanceOf(
        ConfigValueUnavailableError,
      );

      await store.set('match.extend_limit', 'global', 2, ACTOR_ID);
      expect(await store.get('match.extend_limit')).toBe(2);
    });
  });
});
