/* oxlint-disable no-await-in-loop -- swipes are written one at a time, in order,
   so a failed write names the swipe rather than a settled promise. */
/**
 * Swipes, the like quota and Backtrack against real stores (P66 · `DATE-1`;
 * PDD §10 "Swipes", §18; ADR-074).
 *
 * PostgreSQL holds `dating_swipes` through the real migration, Cassandra holds
 * `swipe_actions` + `swipes_by_target` through the real CQL migration, Redis
 * counts the like quota through the real `QuotaService`. What this suite
 * proves and the unit tests cannot:
 *
 *  - the **CHECKs** refuse a self-swipe, a third action and an undone like;
 *  - a like **consumes** one unit of `quota:v1:{user}:dating.likes:d<day>` and
 *    the reverse like is seen under the pair lock, so two people liking each
 *    other **in the same instant** never both answer `mutual: false`;
 *  - the other swipe on a swiped pair is refused and spends nothing;
 *  - **two concurrent backtracks** undo the pass once, and a backtrack racing
 *    a new swipe never undoes a row that stopped being the latest;
 *  - the log is **newest first** and records the backtrack;
 *  - **erasure** removes the rows in both stores and both directions, and the
 *    export lists the person's own swipes only.
 */

import { Client as CassandraClient } from 'cassandra-driver';
import { Redis } from 'ioredis';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { LIKE_QUOTA_COUNTER_KEY } from '@jeiger/contracts';

import { CqlMigrationRunner } from '../../src/infra/cassandra/cql-migration.runner.js';
import { DataRightsRegistry } from '../../src/infra/data-rights/data-rights.registry.js';
import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreateIdentityTables1789000300000 } from '../../src/migrations/1789000300000-CreateIdentityTables.js';
import { CreatePhoneOauthAndProfiles1789000400000 } from '../../src/migrations/1789000400000-CreatePhoneOauthAndProfiles.js';
import { CreateRbacAndEligibility1789000600000 } from '../../src/migrations/1789000600000-CreateRbacAndEligibility.js';
import { CreatePlansAndQuotas1789000700000 } from '../../src/migrations/1789000700000-CreatePlansAndQuotas.js';
import { ListingUserSubscriptions1789019300000 } from '../../src/migrations/1789019300000-ListingUserSubscriptions.js';
import { CreateGeoHierarchy1789000800000 } from '../../src/migrations/1789000800000-CreateGeoHierarchy.js';
import { CreateTaxonomyAndCatalogs1789000900000 } from '../../src/migrations/1789000900000-CreateTaxonomyAndCatalogs.js';
import { CreateMediaTables1789001000000 } from '../../src/migrations/1789001000000-CreateMediaTables.js';
import { CreateProfileTables1789001100000 } from '../../src/migrations/1789001100000-CreateProfileTables.js';
import { CreateDatingPreferences1789003800000 } from '../../src/migrations/1789003800000-CreateDatingPreferences.js';
import { CreateDatingSwipes1789004000000 } from '../../src/migrations/1789004000000-CreateDatingSwipes.js';
import { CreateMatches1789004100000 } from '../../src/migrations/1789004100000-CreateMatches.js';
import { InstantMatchAtEvents1789007500000 } from '../../src/migrations/1789007500000-InstantMatchAtEvents.js';
import { CreateDatingConsumables1789004400000 } from '../../src/migrations/1789004400000-CreateDatingConsumables.js';
import { SpotlightMultiplier1789008930000 } from '../../src/migrations/1789008930000-SpotlightMultiplier.js';
import { CreateDateShares1789004700000 } from '../../src/migrations/1789004700000-CreateDateShares.js';
import { CreateProfileTravel1789005100000 } from '../../src/migrations/1789005100000-CreateProfileTravel.js';
import { CreateMatchVerificationRequests1789005200000 } from '../../src/migrations/1789005200000-CreateMatchVerificationRequests.js';
import { DatingVisibilityStore } from '../../src/modules/dating/visibility/dating-visibility.store.js';
import { CreateDatingVisibility1789005400000 } from '../../src/migrations/1789005400000-CreateDatingVisibility.js';
import { DateShareStore } from '../../src/modules/dating/share-date/date-share.store.js';
import { DatingConsumablesStore } from '../../src/modules/dating/consumables/dating-consumables.store.js';
import { cqlMigrationsFor } from '../../src/migrations/cql/index.js';
import { DatingDataRightsContributor } from '../../src/modules/dating/dating-data-rights.contributor.js';
import { LikeQuotaService } from '../../src/modules/dating/swipes/like-quota.service.js';
import { SwipeLikesReader } from '../../src/modules/dating/swipes/swipe-likes.reader.js';
import { SwipeLogService } from '../../src/modules/dating/swipes/swipe-log.service.js';
import { SwipeService } from '../../src/modules/dating/swipes/swipe.service.js';
import { SwipeStore } from '../../src/modules/dating/swipes/swipe.store.js';
import { MatchStore } from '../../src/modules/dating/matches/match.store.js';
import { InstantMatchStore } from '../../src/modules/dating/instant-match/instant-match.store.js';
import { QuotaService } from '../../src/modules/entitlement/quota/quota.service.js';
import { FakeConfigStore } from '../modules/entitlement/support/fakes.js';
import {
  candidateFacts,
  FakeDatingEvents,
  FakeDatingProfiles,
  FakeResolver,
  FakeSocialGraph,
  viewerFacts,
} from '../modules/dating/support/dating-fakes.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 10,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const ANNA = '11111111-aaaa-4aaa-8aaa-111111111111';
const BEN = '22222222-bbbb-4bbb-8bbb-222222222222';
const CHLOE = '33333333-cccc-4ccc-8ccc-333333333333';
const DEV = '44444444-dddd-4ddd-8ddd-444444444444';
const NOW = new Date('2026-09-17T12:00:00.000Z');

const actorOf = (userId: string) => ({
  userId,
  entitlement: { userId, audience: 'consumer' as const, country: 'GB' },
});

describe('dating swipes against PostgreSQL, Cassandra and Redis', () => {
  let dataSource: DataSource;
  let redis: Redis;
  let cassandra: CassandraClient;
  let store: SwipeStore;
  let log: SwipeLogService;
  let profiles: FakeDatingProfiles;
  let resolver: FakeResolver;
  let events: FakeDatingEvents;
  let service: SwipeService;
  let contributor: DatingDataRightsContributor;
  let registry: DataRightsRegistry;

  const config = new FakeConfigStore();
  config.overrides.set('dating.daily_like_quota', 3);

  /** The `core` keyspace client the two services share — prepared, unlogged batches. */
  const cassandraService = () => ({
    for: () => ({
      execute: (cql: string, params: readonly unknown[] = []) =>
        cassandra.execute(cql, [...params], { prepare: true }),
      rows: async (cql: string, params: readonly unknown[] = []) =>
        (await cassandra.execute(cql, [...params], { prepare: true })).rows,
      firstRow: async (cql: string, params: readonly unknown[] = []) =>
        (await cassandra.execute(cql, [...params], { prepare: true })).rows[0],
      batch: (statements: readonly { query: string; params: readonly unknown[] }[]) =>
        cassandra.batch(
          statements.map((statement) => ({
            query: statement.query,
            params: [...statement.params],
          })),
          { prepare: true, logged: false },
        ),
    }),
  });

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
    redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379');
    cassandra = new CassandraClient({
      contactPoints: [process.env['CASSANDRA_CONTACT_POINTS'] ?? ''],
      localDataCenter: process.env['CASSANDRA_LOCAL_DATACENTER'] ?? '',
      keyspace: process.env['CASSANDRA_KEYSPACE_CORE'] ?? '',
      protocolOptions: { port: Number(process.env['CASSANDRA_PORT'] ?? '9042') },
      credentials: {
        username: process.env['CASSANDRA_USERNAME'] ?? '',
        password: process.env['CASSANDRA_PASSWORD'] ?? '',
      },
    });
    await cassandra.connect();
    // The real migrations, not a hand-written CREATE TABLE.
    await new CqlMigrationRunner(cassandra).run(
      process.env['CASSANDRA_KEYSPACE_CORE'] ?? '',
      cqlMigrationsFor('core'),
    );

    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');
    const runner = dataSource.createQueryRunner();
    try {
      await new CreateConfigAndAdminAudit1789000000000().up(runner);
      await new CreateIdentityTables1789000300000().up(runner);
      await new CreatePhoneOauthAndProfiles1789000400000().up(runner);
      await new CreateRbacAndEligibility1789000600000().up(runner);
      await new CreatePlansAndQuotas1789000700000().up(runner);
      await new ListingUserSubscriptions1789019300000().up(runner);
      await new CreateGeoHierarchy1789000800000().up(runner);
      await new CreateTaxonomyAndCatalogs1789000900000().up(runner);
      await new CreateMediaTables1789001000000().up(runner);
      await new CreateProfileTables1789001100000().up(runner);
      await new CreateDatingPreferences1789003800000().up(runner);
      await new CreateDatingSwipes1789004000000().up(runner);
      await new CreateMatches1789004100000().up(runner);
      // P87c: `matches.origin` is NOT NULL with no default, and the erasure reads `event_dating_codes`.
      await new InstantMatchAtEvents1789007500000().up(runner);
      await new CreateDatingConsumables1789004400000().up(runner);
      // TASK-092g · a window records the multiplier it was bought at.
      await new SpotlightMultiplier1789008930000().up(runner);
      await new CreateDateShares1789004700000().up(runner);
      // P70: the dating location reads `profile_travel`; the dating export reads the requests.
      await new CreateProfileTravel1789005100000().up(runner);
      await new CreateMatchVerificationRequests1789005200000().up(runner);
      // P71: Snooze and Incognito — the engine, the match timers and the export read it.
      await new CreateDatingVisibility1789005400000().up(runner);
    } finally {
      await runner.release();
    }

    store = new SwipeStore(dataSource);
    log = new SwipeLogService(cassandraService() as never);
    profiles = new FakeDatingProfiles();
    resolver = new FakeResolver();
    events = new FakeDatingEvents();
    const quotas = new QuotaService(redis as never, config as never);
    service = new SwipeService(
      store,
      log,
      new LikeQuotaService(quotas, config as never, resolver as never),
      events as never,
      config as never,
      resolver as never,
      profiles,
      new FakeSocialGraph(),
    );
    registry = new DataRightsRegistry();
    contributor = new DatingDataRightsContributor(
      dataSource,
      cassandraService() as never,
      registry,
      store,
      log,
      new MatchStore(dataSource),
      new InstantMatchStore(dataSource),
      new DatingConsumablesStore(dataSource),
      new DateShareStore(dataSource),
      new DatingVisibilityStore(dataSource),
    );
    contributor.onModuleInit();
  }, 240_000);

  afterAll(async () => {
    await cassandra.shutdown();
    await redis.quit();
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeEach(async () => {
    await redis.flushdb();
    await dataSource.query('TRUNCATE dating_swipes');
    await cassandra.execute('TRUNCATE swipe_actions');
    await cassandra.execute('TRUNCATE swipes_by_target');
    profiles.candidates.clear();
    for (const id of [ANNA, BEN, CHLOE, DEV])
      profiles.candidates.set(id, candidateFacts({ userId: id }));
    profiles.viewer = viewerFacts({ userId: ANNA });
    resolver.denied.clear();
    resolver.deny('dating.likes.unlimited');
    events.swipes.length = 0;
  });

  const like = (actor: string, target: string, now = NOW) =>
    service.swipe(actorOf(actor), { targetId: target, action: 'like' }, now);
  const pass = (actor: string, target: string, now = NOW) =>
    service.swipe(actorOf(actor), { targetId: target, action: 'pass' }, now);

  describe('the table refuses what the rule refuses', () => {
    it('no self-swipe, no third action, no undone like', async () => {
      await expect(
        dataSource.query(
          `INSERT INTO dating_swipes (actor_id, target_id, action) VALUES ($1, $1, 'like')`,
          [ANNA],
        ),
      ).rejects.toThrow(/dating_swipes_not_self_check/u);
      await expect(
        dataSource.query(
          `INSERT INTO dating_swipes (actor_id, target_id, action) VALUES ($1, $2, 'superswipe')`,
          [ANNA, BEN],
        ),
      ).rejects.toThrow(/dating_swipes_action_check/u);
      await expect(
        dataSource.query(
          `INSERT INTO dating_swipes (actor_id, target_id, action, undone_at) VALUES ($1, $2, 'like', now())`,
          [ANNA, BEN],
        ),
      ).rejects.toThrow(/dating_swipes_undo_pass_only_check/u);
    });
  });

  describe('a like', () => {
    it('spends one unit of the daily counter, writes the row, appends the history newest first under one id', async () => {
      const first = await like(ANNA, BEN, new Date('2026-09-17T12:00:00.000Z'));
      const second = await like(ANNA, CHLOE, new Date('2026-09-17T12:01:00.000Z'));
      expect(first.likes).toMatchObject({ limit: 3, remaining: 2 });
      expect(second.likes).toMatchObject({ limit: 3, remaining: 1 });

      expect(await redis.get(`quota:v1:${ANNA}:${LIKE_QUOTA_COUNTER_KEY}:d2026-09-17`)).toBe('2');
      expect(await store.liveTargetsOf(ANNA)).toEqual(expect.arrayContaining([BEN, CHLOE]));

      const history = await log.historyOf(ANNA);
      expect(history.map((entry) => entry.targetId)).toEqual([CHLOE, BEN]);
      // The twin rows share their timeuuid — what erasure relies on.
      const mineIds = (
        await cassandra.execute(`SELECT action_id FROM swipe_actions WHERE actor_id = ?`, [ANNA], {
          prepare: true,
        })
      ).rows.map((row) => String(row.get('action_id')));
      const theirIds = (
        await cassandra.execute(
          `SELECT action_id FROM swipes_by_target WHERE target_id IN (?, ?)`,
          [BEN, CHLOE],
          { prepare: true },
        )
      ).rows.map((row) => String(row.get('action_id')));
      expect(theirIds.toSorted()).toEqual(mineIds.toSorted());
      const byTarget = (
        await cassandra.execute(
          `SELECT actor_id, action FROM swipes_by_target WHERE target_id = ?`,
          [BEN],
          {
            prepare: true,
          },
        )
      ).rows;
      expect(byTarget.map((row) => [String(row.get('actor_id')), row.get('action')])).toEqual([
        [ANNA, 'like'],
      ]);
    });

    it('refuses the fourth like with the reset instant and writes nothing for it', async () => {
      await like(ANNA, BEN);
      await like(ANNA, CHLOE);
      await like(ANNA, DEV);
      const extra = '55555555-eeee-4eee-8eee-555555555555';
      profiles.candidates.set(extra, candidateFacts({ userId: extra }));
      await expect(like(ANNA, extra)).rejects.toMatchObject({
        reason: 'quota',
        details: { resetsAt: '2026-09-18T00:00:00.000Z' },
      });
      expect(await store.row(ANNA, extra)).toBeNull();
      expect(await redis.get(`quota:v1:${ANNA}:${LIKE_QUOTA_COUNTER_KEY}:d2026-09-17`)).toBe('3');
    });

    it('over a live pass is refused and spends nothing; the same like twice spends once', async () => {
      await pass(ANNA, BEN, new Date('2026-09-17T12:00:00.000Z'));
      await expect(like(ANNA, BEN)).rejects.toMatchObject({
        details: { reason: 'already_swiped' },
      });
      expect(await redis.get(`quota:v1:${ANNA}:${LIKE_QUOTA_COUNTER_KEY}:d2026-09-17`)).toBe('0');

      await like(ANNA, CHLOE, new Date('2026-09-17T12:01:00.000Z'));
      const again = await like(ANNA, CHLOE, new Date('2026-09-17T12:02:00.000Z'));
      expect(again.recorded).toBe(false);
      expect(await redis.get(`quota:v1:${ANNA}:${LIKE_QUOTA_COUNTER_KEY}:d2026-09-17`)).toBe('1');
      expect((await log.historyOf(ANNA)).map((entry) => entry.targetId)).toEqual([CHLOE, BEN]);
    });

    it('two people liking each other in the same instant: at least one sees mutual, and the port agrees', async () => {
      profiles.viewer = viewerFacts({ userId: ANNA });
      const [a, b] = await Promise.all([like(ANNA, BEN), like(BEN, ANNA)]);
      // The invariant, not the scheduler: never both `false`.
      expect(a.mutual || b.mutual).toBe(true);
      const reader = new SwipeLikesReader(store);
      expect(await reader.isMutualLike(ANNA, BEN)).toBe(true);
      expect(await reader.likedBy(ANNA, [BEN, CHLOE])).toEqual(new Set([BEN]));
      expect(events.swipes.some((event) => event.mutual)).toBe(true);
    });
  });

  describe('Backtrack', () => {
    it('undoes the last pass once under two concurrent backtracks, and logs it', async () => {
      await pass(ANNA, BEN, new Date('2026-09-17T12:00:00.000Z'));
      const later = new Date('2026-09-17T12:05:00.000Z');
      const outcomes = await Promise.allSettled([
        service.backtrack(actorOf(ANNA), later),
        service.backtrack(actorOf(ANNA), later),
      ]);
      const fulfilled = outcomes.filter((outcome) => outcome.status === 'fulfilled');
      const rejected = outcomes.filter((outcome) => outcome.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
        details: { reason: 'nothing_to_undo' },
      });

      const row = await store.row(ANNA, BEN);
      expect(row?.undoneAt?.toISOString()).toBe(later.toISOString());
      expect(await store.liveTargetsOf(ANNA)).toEqual([]);
      expect((await log.historyOf(ANNA)).map((entry) => entry.kind)).toEqual(['backtrack', 'pass']);
    });

    it('racing a new swipe, never undoes a row that stopped being the latest', async () => {
      await pass(ANNA, BEN, new Date('2026-09-17T12:00:00.000Z'));
      const later = new Date('2026-09-17T12:05:00.000Z');
      const [undo, swipe] = await Promise.allSettled([
        service.backtrack(actorOf(ANNA), later),
        like(ANNA, CHLOE, later),
      ]);
      expect(swipe.status).toBe('fulfilled');
      const benUndone = (await store.row(ANNA, BEN))?.undoneAt !== null;
      if (undo.status === 'fulfilled') {
        // The backtrack went first: it undid BEN while BEN was still the latest.
        expect(benUndone).toBe(true);
      } else {
        // The like went first: CHLOE became the latest and the backtrack refused.
        expect(benUndone).toBe(false);
        expect(undo.reason).toMatchObject({ details: { reason: 'last_swipe_was_like' } });
      }
    });

    it('lets the pair be swiped again after the undo, and the CHECK still forbids undoing that like', async () => {
      await pass(ANNA, BEN, new Date('2026-09-17T12:00:00.000Z'));
      await service.backtrack(actorOf(ANNA), new Date('2026-09-17T12:01:00.000Z'));
      const again = await like(ANNA, BEN, new Date('2026-09-17T12:02:00.000Z'));
      expect(again.recorded).toBe(true);
      expect(await store.row(ANNA, BEN)).toMatchObject({ action: 'like', undoneAt: null });
      await expect(
        service.backtrack(actorOf(ANNA), new Date('2026-09-17T12:03:00.000Z')),
      ).rejects.toMatchObject({
        details: { reason: 'last_swipe_was_like' },
      });
    });
  });

  describe('AUTH-6', () => {
    it('erases both stores in both directions, and exports the person’s own swipes only', async () => {
      await like(ANNA, BEN);
      await pass(ANNA, CHLOE);
      profiles.viewer = viewerFacts({ userId: DEV });
      await like(DEV, ANNA);
      await like(DEV, BEN);

      const exported = (await contributor['exportFor'](ANNA)) as {
        swipes: { targetId: string }[];
        history: { targetId: string }[];
      };
      expect(exported.swipes.map((row) => row.targetId).toSorted()).toEqual(
        [BEN, CHLOE].toSorted(),
      );
      expect(exported.history.map((row) => row.targetId).toSorted()).toEqual(
        [BEN, CHLOE].toSorted(),
      );

      const results = await registry.eraseAll(ANNA);
      expect(results.find((result) => result.name === 'dating')).toMatchObject({
        ok: true,
        removed: { dating_swipes: 3, swipe_actions: 3, swipes_by_target: 3 },
      });

      const rows: { n: string }[] = await dataSource.query(
        `SELECT count(*)::text AS n FROM dating_swipes WHERE actor_id = $1 OR target_id = $1`,
        [ANNA],
      );
      expect(rows[0]?.n).toBe('0');
      // DEV's own like of BEN survives.
      expect(await store.row(DEV, BEN)).not.toBeNull();

      const mine = await cassandra.execute(
        `SELECT ts FROM swipe_actions WHERE actor_id = ?`,
        [ANNA],
        { prepare: true },
      );
      const naming = await cassandra.execute(
        `SELECT ts FROM swipes_by_target WHERE target_id = ?`,
        [ANNA],
        { prepare: true },
      );
      const devs = await cassandra.execute(
        `SELECT target_id FROM swipe_actions WHERE actor_id = ?`,
        [DEV],
        { prepare: true },
      );
      expect(mine.rows).toHaveLength(0);
      expect(naming.rows).toHaveLength(0);
      // DEV's partition keeps the like of BEN and lost the like of ANNA.
      expect(devs.rows.map((row) => String(row.get('target_id')))).toEqual([BEN]);
    });
  });
});
