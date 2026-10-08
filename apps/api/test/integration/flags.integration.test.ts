/**
 * `feature_flags` and the `experiments` stub against a real PostgreSQL.
 *
 * Everything here needs a database and cannot be established any other way:
 *
 *  - the migration applies, seeds twenty disabled flags and reverts cleanly;
 *  - the CHECK constraints really refuse an unknown state and an out-of-range
 *    percentage, so the enum and the range hold for a `psql` session and a
 *    restored dump, not only for code that remembers the DTO;
 *  - `FlagsService` resolves and writes against real rows, and its upsert really
 *    is one statement;
 *  - an admin flag write lands in `admin_audit` — the append-only table one
 *    migration earlier — and cannot then be edited;
 *  - `experiments` exists with its foreign key, ready for P105.
 *
 * The migration under test depends on `config`'s, because the audit assertions
 * need `admin_audit`; both are applied per test, as in
 * `config.integration.test.ts`.
 */

import { FLAG_KEYS } from '@jeiger/contracts';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import type { PublishDomainEvent } from '../../src/infra/event-bus/event-bus.publisher.js';
import { EventBusPublisher } from '../../src/infra/event-bus/event-bus.publisher.js';
import type { RedisMultiKeyValue } from '../../src/infra/redis/redis.types.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreateFeatureFlagsAndExperiments1789000100000 } from '../../src/migrations/1789000100000-CreateFeatureFlagsAndExperiments.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { EarlyAccessRegistry } from '../../src/modules/flags/early-access.registry.js';
import { FeatureFlag } from '../../src/modules/flags/entities/feature-flag.entity.js';
import { flagCacheKey } from '../../src/modules/flags/flag-cache.js';
import { FlagsService } from '../../src/modules/flags/flags.service.js';
import { flagDefaultRows } from '../../src/modules/flags/seed/flag-defaults.js';
import type { ConfigStore } from '../../src/modules/config/config-store.service.js';

/** TASK-107a · no brand switches anything off here; the brands suite proves the rule. */
const NO_BRAND_FEATURES = { get: async () => [] } as unknown as ConfigStore;

const ADMIN = 'a2f1c9d4-0000-4000-8000-000000000001';
const USER = 'c0ffee00-0000-4000-8000-000000000001';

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

/** Records publishes: the stream itself is `event-bus.integration.test.ts`'s subject. */
class RecordingPublisher {
  readonly published: PublishDomainEvent[] = [];

  async publish(input: PublishDomainEvent): Promise<{ envelope: unknown; streamId: string }> {
    this.published.push(input);
    return { envelope: input, streamId: '1-0' };
  }
}

async function tableNames(dataSource: DataSource): Promise<string[]> {
  const rows: { table_name: string }[] = await dataSource.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name",
  );
  return rows.map((row) => row.table_name);
}

describe('feature_flags and experiments', () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
  });

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeEach(async () => {
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    const runner = dataSource.createQueryRunner();
    try {
      // `config`'s migration first: this one's audit assertions need
      // `admin_audit`, and the two land in that order in production too.
      await new CreateConfigAndAdminAudit1789000000000().up(runner);
      await new CreateFeatureFlagsAndExperiments1789000100000().up(runner);
    } finally {
      await runner.release();
    }
  });

  describe('migration', () => {
    it('creates both tables alongside the config ones', async () => {
      expect(await tableNames(dataSource)).toEqual([
        'admin_audit',
        'config',
        'experiments',
        'feature_flags',
      ]);
    });

    it('seeds every catalogued flag, all of them off (acceptance)', async () => {
      const rows: { key: string; state: string; rollout_pct: number; targeting_json: unknown }[] =
        await dataSource.query(
          // `COLLATE "C"`: the database's locale sorts `pro_networks` after
          // `profile_recommendations`, JavaScript's code-unit sort before it.
          'SELECT key, state, rollout_pct, targeting_json FROM feature_flags ORDER BY key COLLATE "C"',
        );

      expect(rows).toHaveLength(flagDefaultRows().length);
      expect(rows.map((row) => row.key)).toEqual(
        FLAG_KEYS.map((definition) => definition.key).toSorted(),
      );
      // PDD §19 step 1 in one assertion: nothing ships on.
      expect(new Set(rows.map((row) => row.state))).toEqual(new Set(['disabled']));
      expect(new Set(rows.map((row) => row.rollout_pct))).toEqual(new Set([0]));
      expect(new Set(rows.map((row) => JSON.stringify(row.targeting_json)))).toEqual(
        new Set(['{}']),
      );
    });

    it('stores targeting as a jsonb object, not a string', async () => {
      // The `text[] → jsonb` seed path has to survive: a rule stored as `"{}"`
      // would parse as a string and fail every read.
      const [row]: { targeting_json: unknown }[] = await dataSource.query(
        "SELECT targeting_json FROM feature_flags WHERE key = 'date_events'",
      );
      expect(row?.targeting_json).toEqual({});
    });

    it('reverts cleanly', async () => {
      const runner = dataSource.createQueryRunner();
      try {
        await new CreateFeatureFlagsAndExperiments1789000100000().down(runner);
      } finally {
        await runner.release();
      }

      expect(await tableNames(dataSource)).toEqual(['admin_audit', 'config']);
    });

    it('re-seeds nothing on a second run, and never reverts a released flag', async () => {
      await dataSource.query(
        "UPDATE feature_flags SET state = 'enabled' WHERE key = 'masonry_home_v2'",
      );

      const runner = dataSource.createQueryRunner();
      try {
        // What `pnpm db:seed` re-runs on every deploy.
        const { insertFlagDefaults } =
          await import('../../src/modules/flags/seed/flag-defaults.js');
        await insertFlagDefaults(runner);
      } finally {
        await runner.release();
      }

      const [row]: { state: string }[] = await dataSource.query(
        "SELECT state FROM feature_flags WHERE key = 'masonry_home_v2'",
      );
      // A seeder that "restored defaults" here would switch a released feature
      // back off on the next rolling update, silently.
      expect(row?.state).toBe('enabled');
    });
  });

  describe('constraints', () => {
    it('refuses a state outside the four', async () => {
      await expect(
        dataSource.query("UPDATE feature_flags SET state = 'on' WHERE key = 'date_events'"),
      ).rejects.toThrow(/feature_flags_state_check/u);
    });

    it('refuses a percentage outside 0–100', async () => {
      await expect(
        dataSource.query("UPDATE feature_flags SET rollout_pct = 101 WHERE key = 'date_events'"),
      ).rejects.toThrow(/feature_flags_rollout_pct_check/u);
      await expect(
        dataSource.query("UPDATE feature_flags SET rollout_pct = -1 WHERE key = 'date_events'"),
      ).rejects.toThrow(/feature_flags_rollout_pct_check/u);
    });

    it('allows one row per key and refuses a second', async () => {
      await expect(
        dataSource.query(
          "INSERT INTO feature_flags (key, state) VALUES ('date_events', 'enabled')",
        ),
      ).rejects.toThrow(/duplicate key value|feature_flags_pkey/u);
    });
  });

  describe('experiments stub (P105)', () => {
    it('accepts a row scoped to a flag', async () => {
      await dataSource.query(
        `INSERT INTO experiments (key, flag_key, definition_json)
         VALUES ('bee_pilot_v1', 'bee_pilot', '{"variants":["a","b"]}'::jsonb)`,
      );

      const rows: { key: string; state: string }[] = await dataSource.query(
        'SELECT key, state FROM experiments',
      );
      expect(rows).toEqual([{ key: 'bee_pilot_v1', state: 'draft' }]);
    });

    it('refuses a flag key that does not exist', async () => {
      await expect(
        dataSource.query("INSERT INTO experiments (key, flag_key) VALUES ('x', 'no_such_flag')"),
      ).rejects.toThrow(/experiments_flag_key_fkey/u);
    });

    it('keeps the experiment when its flag is deleted', async () => {
      // ON DELETE SET NULL, not CASCADE: losing an experiment's results because
      // somebody tidied a flag would be the worse outcome.
      await dataSource.query(
        "INSERT INTO experiments (key, flag_key) VALUES ('bee_pilot_v1', 'bee_pilot')",
      );
      await dataSource.query("DELETE FROM feature_flags WHERE key = 'bee_pilot'");

      const rows: { flag_key: string | null }[] = await dataSource.query(
        'SELECT flag_key FROM experiments',
      );
      expect(rows).toEqual([{ flag_key: null }]);
    });
  });

  describe('FlagsService against real rows', () => {
    let service: FlagsService;
    let cache: MemoryCache;
    let publisher: RecordingPublisher;

    beforeEach(() => {
      cache = new MemoryCache();
      publisher = new RecordingPublisher();
      service = new FlagsService(
        dataSource.getRepository(FeatureFlag),
        dataSource,
        cache,
        new AuditService(dataSource),
        publisher as unknown as EventBusPublisher,
        new EarlyAccessRegistry(),
        NO_BRAND_FEATURES,
      );
    });

    it('reads every seeded flag as off', async () => {
      const resolved = await service.evaluateAll({ userId: USER, country: 'US' });
      expect(Object.values(resolved).every((value) => value === false)).toBe(true);
    });

    it('resolves a rollout against a real row', async () => {
      await dataSource.query(
        "UPDATE feature_flags SET state = 'rollout', rollout_pct = 100 WHERE key = 'masonry_home_v2'",
      );

      expect(await service.isOn('masonry_home_v2', { userId: USER })).toBe(true);
      // No identity, no bucket — the same rule the unit tests pin, here through
      // the real `In([...])` query and a real jsonb column.
      expect(await service.isOn('masonry_home_v2', {})).toBe(false);
    });

    it('resolves targeting stored as jsonb', async () => {
      await dataSource.query(
        `UPDATE feature_flags SET state = 'enabled', targeting_json = '{"countries":["US"]}'::jsonb
         WHERE key = 'date_events'`,
      );

      expect(await service.isOn('date_events', { country: 'US' })).toBe(true);
      expect(await service.isOn('date_events', { country: 'GB' })).toBe(false);
      expect(await service.isOn('date_events', {})).toBe(false);
    });

    it('writes the row and its audit entry in one transaction', async () => {
      await service.set(
        'masonry_home_v2',
        { state: 'rollout', rolloutPct: 10, targeting: { countries: ['US'] } },
        ADMIN,
      );

      const rows: {
        state: string;
        rollout_pct: number;
        targeting_json: unknown;
        updated_by: string;
      }[] = await dataSource.query(
        "SELECT state, rollout_pct, targeting_json, updated_by FROM feature_flags WHERE key = 'masonry_home_v2'",
      );
      expect(rows[0]).toEqual({
        state: 'rollout',
        rollout_pct: 10,
        targeting_json: { countries: ['US'] },
        updated_by: ADMIN,
      });

      const audits: { action: string; entity_id: string; after_json: unknown }[] =
        await dataSource.query('SELECT action, entity_id, after_json FROM admin_audit');
      expect(audits).toEqual([
        {
          action: 'flag.set',
          entity_id: 'masonry_home_v2',
          after_json: { state: 'rollout', rolloutPct: 10, targeting: { countries: ['US'] } },
        },
      ]);
    });

    it('leaves an audited flag change immutable', async () => {
      await service.set('date_events', { state: 'enabled', rolloutPct: 0, targeting: {} }, ADMIN);

      // The append-only guarantee is `config`'s migration, but it is *this*
      // module's rows it is protecting from here on.
      await expect(
        dataSource.query("UPDATE admin_audit SET action = 'flag.untouched'"),
      ).rejects.toThrow(/append-only/u);
      await expect(dataSource.query('DELETE FROM admin_audit')).rejects.toThrow(/append-only/u);
    });

    it('upserts rather than failing on the primary key, and logs both writes', async () => {
      await service.set(
        'masonry_home_v2',
        { state: 'rollout', rolloutPct: 10, targeting: {} },
        ADMIN,
      );
      await service.set(
        'masonry_home_v2',
        { state: 'rollout', rolloutPct: 25, targeting: {} },
        ADMIN,
      );

      const rows: { rollout_pct: number }[] = await dataSource.query(
        "SELECT rollout_pct FROM feature_flags WHERE key = 'masonry_home_v2'",
      );
      expect(rows).toEqual([{ rollout_pct: 25 }]);

      const audits: { before_json: { rolloutPct?: number } | null }[] = await dataSource.query(
        'SELECT before_json FROM admin_audit ORDER BY at, before_json NULLS FIRST',
      );
      // The seeded row is the `before` of the first write; the second carries
      // the first's value.
      expect(audits.map((audit) => audit.before_json?.rolloutPct ?? null)).toEqual([0, 10]);
    });

    it('invalidates the entry it wrote and announces the change', async () => {
      await service.isOn('date_events');
      expect(cache.store.has(flagCacheKey('date_events'))).toBe(true);

      await service.set('date_events', { state: 'enabled', rolloutPct: 0, targeting: {} }, ADMIN);

      expect(cache.store.has(flagCacheKey('date_events'))).toBe(false);
      expect(publisher.published).toHaveLength(1);
      expect(publisher.published[0]?.name).toBe('flag.updated');
      // The next read sees the new value, not the invalidated one.
      expect(await service.isOn('date_events')).toBe(true);
    });

    it('returns a removed flag to its shipped default', async () => {
      await service.set('date_events', { state: 'enabled', rolloutPct: 0, targeting: {} }, ADMIN);
      expect(await service.remove('date_events', ADMIN)).toBe(true);

      const rows: { count: string }[] = await dataSource.query(
        "SELECT count(*)::text AS count FROM feature_flags WHERE key = 'date_events'",
      );
      expect(rows[0]?.count).toBe('0');
      expect(await service.isOn('date_events')).toBe(false);
    });
  });
});
