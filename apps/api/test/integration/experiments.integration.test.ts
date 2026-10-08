/**
 * Experiments against PostgreSQL (TASK-105a · `FLAG-1`; ADR-160).
 *
 * What only a database can prove:
 *
 * - **the migration** reshapes P08's stub, and `down` gives it back;
 * - **exposure logging**: one row per person per experiment holding the arm
 *   the server computed, the first arm kept, nothing for a person in no arm —
 *   with the *real* `FlagsService` deciding the Bee pilot's cohort gate from
 *   a `beta` row;
 * - **conversions** count once, only after the first exposure, only for the
 *   goal, only while the experiment is live — and a redelivery changes nothing;
 * - **the results read model** and **erasure**;
 * - **the lifecycle CHECKs and the one-live-per-surface index** hold for
 *   anything that reaches the table, and every admin write is audited.
 */

import type { ExperimentInput } from '@jeiger/contracts';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import type {
  EventBusPublisher,
  PublishDomainEvent,
} from '../../src/infra/event-bus/event-bus.publisher.js';
import type { RedisKeyValue, RedisMultiKeyValue } from '../../src/infra/redis/redis.types.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreateFeatureFlagsAndExperiments1789000100000 } from '../../src/migrations/1789000100000-CreateFeatureFlagsAndExperiments.js';
import { Experiments1789010500000 } from '../../src/migrations/1789010500000-Experiments.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { EarlyAccessRegistry } from '../../src/modules/flags/early-access.registry.js';
import { FeatureFlag } from '../../src/modules/flags/entities/feature-flag.entity.js';
import { assignExperiment } from '../../src/modules/flags/experiments/experiment-evaluator.js';
import { ExperimentsService } from '../../src/modules/flags/experiments/experiments.service.js';
import { ExperimentsStore } from '../../src/modules/flags/experiments/experiments.store.js';
import { FlagsService } from '../../src/modules/flags/flags.service.js';
import type { ConfigStore } from '../../src/modules/config/config-store.service.js';

/** TASK-107a · no brand switches anything off here; the brands suite proves the rule. */
const NO_BRAND_FEATURES = { get: async () => [] } as unknown as ConfigStore;

const ADMIN = 'a2f1c9d4-0000-4000-8000-000000000001';
const users = Array.from(
  { length: 40 },
  (_, index) => `c0ffee00-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
);
const [ANA, BO, CY] = users as [string, string, string];
const INVITED = users.slice(0, 30);

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

/** Redis stand-in for both roles: the cache is not what this file tests. */
class MemoryRedis implements RedisKeyValue, RedisMultiKeyValue {
  readonly values = new Map<string, string>();

  async get(key: string): Promise<string | null> {
    return this.values.get(key) ?? null;
  }

  async mget(...keys: string[]): Promise<(string | null)[]> {
    return keys.map((key) => this.values.get(key) ?? null);
  }

  async set(key: string, value: string, _ex?: 'EX', _seconds?: number, nx?: 'NX') {
    if (nx === 'NX' && this.values.has(key)) return null;
    this.values.set(key, value);
    return 'OK' as const;
  }

  async del(...keys: string[]): Promise<number> {
    let removed = 0;
    for (const key of keys) if (this.values.delete(key)) removed += 1;
    return removed;
  }

  /** Forget the hourly exposure guards, as an hour passing would. */
  forgetGuards(): void {
    for (const key of this.values.keys()) {
      if (key.startsWith('experiments:v1:seen:')) this.values.delete(key);
    }
  }
}

const noPublisher = {
  publish: async (input: PublishDomainEvent) => ({ envelope: input, streamId: '1-0' }),
} as unknown as EventBusPublisher;

const beeInput: ExperimentInput = {
  key: 'bee_pilot_2026_10',
  surface: 'bee_pilot',
  name: 'Bee or the deck',
  description: null,
  variants: [
    { key: 'swipe', weightBps: 5_000 },
    { key: 'bee', weightBps: 5_000 },
  ],
  audience: {},
  trafficPct: 100,
  goal: 'match.created',
};

describe('experiments', () => {
  let dataSource: DataSource;
  let redis: MemoryRedis;
  let flags: FlagsService;
  let store: ExperimentsStore;
  let service: ExperimentsService;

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
      await new CreateConfigAndAdminAudit1789000000000().up(runner);
      await new CreateFeatureFlagsAndExperiments1789000100000().up(runner);
      await new Experiments1789010500000().up(runner);
    } finally {
      await runner.release();
    }
    redis = new MemoryRedis();
    const audit = new AuditService(dataSource);
    flags = new FlagsService(
      dataSource.getRepository(FeatureFlag),
      dataSource,
      redis,
      audit,
      noPublisher,
      new EarlyAccessRegistry(),
      NO_BRAND_FEATURES,
    );
    store = new ExperimentsStore(dataSource);
    service = new ExperimentsService(store, flags, audit, redis);

    // The Bee pilot: invite-only and in GB — `bee_pilot`'s beta cohort and countries.
    await flags.set(
      'bee_pilot',
      { state: 'beta', rolloutPct: 0, targeting: { cohort: INVITED, countries: ['GB'] } },
      ADMIN,
    );
  });

  async function running(): Promise<void> {
    await service.create(beeInput, ADMIN);
    await service.transition(beeInput.key, { action: 'start' }, ADMIN);
  }

  const exposures = async () =>
    (await dataSource.query(
      `SELECT user_id, variant, converted_at FROM experiment_exposures ORDER BY user_id`,
    )) as { user_id: string; variant: string; converted_at: Date | null }[];

  describe('migration', () => {
    it('reshapes the stub and gives it back', async () => {
      const columns = async () =>
        (
          (await dataSource.query(
            `SELECT column_name FROM information_schema.columns WHERE table_name = 'experiments'
              ORDER BY column_name`,
          )) as { column_name: string }[]
        ).map((row) => row.column_name);
      expect(await columns()).toContain('variants_json');
      expect(await columns()).not.toContain('definition_json');

      const runner = dataSource.createQueryRunner();
      try {
        await new Experiments1789010500000().down(runner);
        expect(await columns()).toEqual([
          'created_at',
          'definition_json',
          'flag_key',
          'key',
          'state',
          'updated_at',
          'updated_by',
        ]);
        await new Experiments1789010500000().up(runner);
        expect(await columns()).toContain('surface');
      } finally {
        await runner.release();
      }
    });

    it('holds the lifecycle for anything that reaches the table', async () => {
      await service.create(beeInput, ADMIN);
      await expect(
        dataSource.query(`UPDATE experiments SET state = 'running' WHERE key = $1`, [beeInput.key]),
      ).rejects.toThrow(/experiments_started_check/u);
      await expect(
        dataSource.query(`UPDATE experiments SET winner = 'bee' WHERE key = $1`, [beeInput.key]),
      ).rejects.toThrow(/experiments_winner_check/u);
      await expect(
        dataSource.query(
          `UPDATE experiments SET state = 'live', started_at = now() WHERE key = $1`,
          [beeInput.key],
        ),
      ).rejects.toThrow(/experiments_state_check/u);
    });

    it('keeps one live experiment per surface, even past the service', async () => {
      await running();
      await service.create({ ...beeInput, key: 'bee_pilot_2026_11' }, ADMIN);
      await expect(
        service.transition('bee_pilot_2026_11', { action: 'start' }, ADMIN),
      ).rejects.toMatchObject({ reason: 'surface_busy' });
      await expect(
        dataSource.query(
          `UPDATE experiments SET state = 'running', started_at = now() WHERE key = 'bee_pilot_2026_11'`,
        ),
      ).rejects.toThrow(/experiments_one_live/u);

      await service.transition(beeInput.key, { action: 'conclude', winner: 'bee' }, ADMIN);
      expect(
        (await service.transition('bee_pilot_2026_11', { action: 'start' }, ADMIN)).state,
      ).toBe('running');
    });
  });

  describe('cohort gating and exposure logging', () => {
    it('logs the server’s arm for the invited cohort in its country, once each', async () => {
      await running();
      await Promise.all(
        INVITED.map(async (userId) => {
          const arm = await service.expose('bee_pilot', { userId, country: 'GB' });
          expect(arm === 'swipe' || arm === 'bee').toBe(true);
          // The second render within the hour writes nothing and answers the same arm.
          expect(await service.expose('bee_pilot', { userId, country: 'GB' })).toBe(arm);
        }),
      );
      const rows = await exposures();
      expect(rows).toHaveLength(INVITED.length);
      const experiment = (await store.get(beeInput.key))!;
      for (const row of rows) {
        expect(
          assignExperiment(experiment, true, { userId: row.user_id, country: 'GB' }).variant,
        ).toBe(row.variant);
      }
      expect(new Set(rows.map((row) => row.variant))).toEqual(new Set(['swipe', 'bee']));
    });

    it('logs nobody outside the cohort, or outside its countries', async () => {
      await running();
      const outside = await Promise.all(
        users
          .slice(30)
          .map(async (userId) => service.expose('bee_pilot', { userId, country: 'GB' })),
      );
      expect(outside.every((arm) => arm === null)).toBe(true);
      expect(await service.expose('bee_pilot', { userId: ANA, country: 'US' })).toBeNull();
      expect(await service.expose('bee_pilot', { userId: ANA })).toBeNull();
      expect(await exposures()).toEqual([]);
      expect(
        (await service.assignments({ userId: users[35]!, country: 'GB' })).bee_pilot,
      ).toBeNull();
    });

    it('keeps the first arm recorded, and records nothing while paused', async () => {
      await running();
      const arm = await service.expose('bee_pilot', { userId: ANA, country: 'GB' });
      const other = arm === 'bee' ? 'swipe' : 'bee';
      expect(await store.expose(beeInput.key, ANA, other)).toBe(arm);

      await service.transition(beeInput.key, { action: 'pause' }, ADMIN);
      redis.forgetGuards();
      expect(await service.expose('bee_pilot', { userId: BO, country: 'GB' })).toBeNull();
      expect((await exposures()).map((row) => row.user_id)).toEqual([ANA]);

      await service.transition(beeInput.key, { action: 'resume' }, ADMIN);
      expect(await service.expose('bee_pilot', { userId: ANA, country: 'GB' })).toBe(arm);
    });

    it('freezes the arms once started and audits every write', async () => {
      await running();
      await expect(
        service.update(
          beeInput.key,
          {
            name: 'x',
            description: null,
            variants: [
              { key: 'swipe', weightBps: 1_000 },
              { key: 'bee', weightBps: 9_000 },
            ],
            audience: {},
            trafficPct: 100,
            goal: 'match.created',
          },
          ADMIN,
        ),
      ).rejects.toMatchObject({ reason: 'frozen' });

      const audited = (await dataSource.query(
        `SELECT action FROM admin_audit WHERE entity_type = 'experiment' ORDER BY at, id`,
      )) as { action: string }[];
      expect(audited.map((row) => row.action)).toEqual([
        'experiment.create',
        'experiment.transition',
      ]);
    });
  });

  describe('conversions and results', () => {
    it('counts a match once, for exposed people, after exposure, for the goal only', async () => {
      await running();
      const before = new Date(Date.now() - 60 * 60 * 1000);
      await service.expose('bee_pilot', { userId: ANA, country: 'GB' });
      await service.expose('bee_pilot', { userId: BO, country: 'GB' });
      // A match from before anybody was exposed converts nobody.
      expect(await service.recordConversions('match.created', [ANA, BO], before)).toBe(0);
      // Another goal converts nobody.
      expect(
        await service.recordConversions('event.sent', [ANA], new Date(Date.now() + 1_000)),
      ).toBe(0);

      const after = new Date(Date.now() + 1_000);
      // CY was never exposed: their side of the match is not counted.
      expect(await service.recordConversions('match.created', [ANA, CY], after)).toBe(1);
      // Redelivered: nothing changes.
      expect(await service.recordConversions('match.created', [ANA, CY], after)).toBe(0);

      const results = await service.results(beeInput.key);
      const exposed = results.variants.reduce((sum, variant) => sum + variant.exposed, 0);
      const converted = results.variants.reduce((sum, variant) => sum + variant.converted, 0);
      expect(exposed).toBe(2);
      expect(converted).toBe(1);
      expect(results.control).toBe('swipe');
      for (const variant of results.variants) {
        expect(variant.conversionRate).toBe(
          variant.exposed === 0 ? null : variant.converted / variant.exposed,
        );
      }
    });

    it('stops counting once the experiment concludes', async () => {
      await running();
      await service.expose('bee_pilot', { userId: ANA, country: 'GB' });
      await service.transition(beeInput.key, { action: 'conclude' }, ADMIN);
      expect(
        await service.recordConversions('match.created', [ANA], new Date(Date.now() + 1_000)),
      ).toBe(0);
    });

    it('explains a person’s place, with their exposure', async () => {
      await running();
      await service.expose('bee_pilot', { userId: ANA, country: 'GB' });
      const inside = await service.explain(beeInput.key, { userId: ANA, country: 'GB' });
      expect(inside.excludedBy).toBeNull();
      expect(inside.exposure?.variant).toBe(inside.variant);
      expect(
        (await service.explain(beeInput.key, { userId: users[39]!, country: 'GB' })).excludedBy,
      ).toBe('flag');
    });
  });

  describe('data rights', () => {
    it('exports and then erases a person’s exposures, and nobody else’s', async () => {
      await running();
      await service.expose('bee_pilot', { userId: ANA, country: 'GB' });
      await service.expose('bee_pilot', { userId: BO, country: 'GB' });
      expect(await store.exposuresOf(ANA)).toHaveLength(1);
      expect(await store.eraseExposures(ANA)).toBe(1);
      expect(await store.eraseExposures(ANA)).toBe(0);
      expect((await exposures()).map((row) => row.user_id)).toEqual([BO]);
    });
  });
});
