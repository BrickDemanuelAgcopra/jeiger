/**
 * Matches against real PostgreSQL and Redis (P67 · `DATE-4`; ADR-075).
 *
 * What only a real database proves: the pair CHECKs and the unique pair
 * (`matches_pair_key`, `matches_pair_order_check`, the unmatched ⇔
 * `unmatched_by` CHECK), that two concurrent creations of one pair make one
 * row and one chat under the pair lock, that the `UPDATE … RETURNING` CTEs
 * answer rows, that an expiry job re-checks the column under `FOR UPDATE`,
 * that pause and resume shift `expires_at` by exactly the pause, and that an
 * erasure removes the rows from both seats. The Redis half is a real BullMQ
 * queue: the expiry job's id is its idempotency key, and a removal after the
 * first move takes it out of `delayed`.
 *
 * The `MATCH_CHATS`, notifications and trust ports are fakes: the social
 * store's behaviour is `test/modules/social/conversation-rules.test.ts`, and a
 * notification here would need the whole engine. Templates are the P67 copy
 * migration's business and are asserted in `migrations.integration.test.ts`.
 */

import { Redis } from 'ioredis';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { DataRightsRegistry } from '../../src/infra/data-rights/data-rights.registry.js';
import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { jobIdFor } from '../../src/infra/queue/job-options.js';
import { QueueService } from '../../src/infra/queue/queue.service.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreateNotificationTables1789000200000 } from '../../src/migrations/1789000200000-CreateNotificationTables.js';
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
import { DatingMatchNotificationCopy1789004200000 } from '../../src/migrations/1789004200000-DatingMatchNotificationCopy.js';
import { DatingDataRightsContributor } from '../../src/modules/dating/dating-data-rights.contributor.js';
import {
  DATING_MATCH_QUEUE,
  MATCH_EXPIRE_JOB,
  matchJobKey,
} from '../../src/modules/dating/matches/match.jobs.js';
import { MatchService } from '../../src/modules/dating/matches/match.service.js';
import { MatchStore } from '../../src/modules/dating/matches/match.store.js';
import { InstantMatchStore } from '../../src/modules/dating/instant-match/instant-match.store.js';
import {
  hashDatingCode,
  mintDatingCode,
} from '../../src/modules/dating/instant-match/dating-code.token.js';
import { SwipeLogService } from '../../src/modules/dating/swipes/swipe-log.service.js';
import { SwipeStore } from '../../src/modules/dating/swipes/swipe.store.js';
import { ConfigValueUnavailableError } from '../../src/modules/config/config-store.types.js';
import { FakeDatingProfiles, FakeResolver } from '../modules/dating/support/dating-fakes.js';
import { FakeScopedConfig } from '../modules/dating/support/swipe-fakes.js';
import {
  FakeDatingLikes,
  FakeFlags,
  FakeMatchChats,
  FakeMatchEvents,
  FakeMatchNotifications,
  FakeTrustReports,
} from '../modules/dating/support/match-fakes.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 10,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const ANNA = '11111111-aaaa-4aaa-8aaa-111111111111';
const BEN = '22222222-bbbb-4bbb-8bbb-222222222222';
const CHLOE = '33333333-cccc-4ccc-8ccc-333333333333';
const NOW = new Date('2026-09-17T12:00:00.000Z');
/** P87c: the event two people scanned at. */
const EVENT_ID = '11111111-1111-4111-8111-111111111111';
const HOUR = 3_600_000;

const actorOf = (userId: string) => ({
  userId,
  entitlement: { userId, audience: 'consumer' as const, country: 'GB' },
});

const facts = (userId: string, gender: string, datingEnabled = true) => ({
  userId,
  datingEnabled,
  gender,
  orientations: ['straight'],
  openingMoves: 0,
  country: 'GB',
});

describe('matches against PostgreSQL and Redis', () => {
  let dataSource: DataSource;
  let redis: Redis;
  let queues: QueueService;
  let store: MatchStore;
  let profiles: FakeDatingProfiles;
  let likes: FakeDatingLikes;
  let chats: FakeMatchChats;
  let notifications: FakeMatchNotifications;
  let events: FakeMatchEvents;
  let trust: FakeTrustReports;
  let service: MatchService;

  const config = new FakeScopedConfig();
  config.unavailable = (key) => new ConfigValueUnavailableError(key);
  config.set('match.extend_limit', 'global', 2);
  config.set('match.first_move_rules', 'global', {
    rules: [{ mover: { genders: ['woman'] }, other: { genders: ['man'] } }],
  });

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
    redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379', {
      maxRetriesPerRequest: null,
    });
    queues = new QueueService(redis as never);

    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');
    const runner = dataSource.createQueryRunner();
    try {
      await new CreateConfigAndAdminAudit1789000000000().up(runner);
      await new CreateNotificationTables1789000200000().up(runner);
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
      await new DatingMatchNotificationCopy1789004200000().up(runner);
    } finally {
      await runner.release();
    }
    store = new MatchStore(dataSource);
  }, 240_000);

  afterAll(async () => {
    await queues
      .queueFor(DATING_MATCH_QUEUE)
      .obliterate({ force: true })
      .catch(() => undefined);
    await queues.onApplicationShutdown();
    await redis.quit();
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await dataSource.query('DELETE FROM matches');
    await queues.queueFor(DATING_MATCH_QUEUE).obliterate({ force: true });
    profiles = new FakeDatingProfiles();
    profiles.matchFacts.set(ANNA, facts(ANNA, 'woman'));
    profiles.matchFacts.set(BEN, facts(BEN, 'man'));
    profiles.matchFacts.set(CHLOE, facts(CHLOE, 'woman'));
    likes = new FakeDatingLikes();
    likes.setMutual(ANNA, BEN);
    chats = new FakeMatchChats();
    notifications = new FakeMatchNotifications();
    events = new FakeMatchEvents();
    trust = new FakeTrustReports();
    service = new MatchService(
      store,
      config as never,
      new FakeFlags() as never,
      new FakeResolver() as never,
      queues,
      notifications as never,
      events as never,
      profiles,
      likes,
      chats,
      trust as never,
      new DatingVisibilityStore(dataSource),
    );
  });

  it('refuses a row that lies about itself: the pair order, the status, the unmatched pair', async () => {
    await expect(
      dataSource.query(
        `INSERT INTO matches (user_a, user_b, status, expires_at, origin)
         VALUES ($1, $2, 'active', $3, 'mutual_like')`,
        [BEN, ANNA, NOW],
      ),
    ).rejects.toThrow(/matches_pair_order_check/u);

    await expect(
      dataSource.query(
        `INSERT INTO matches (user_a, user_b, status, expires_at, origin)
         VALUES ($1, $2, 'pending', $3, 'mutual_like')`,
        [ANNA, BEN, NOW],
      ),
    ).rejects.toThrow(/matches_status_check/u);

    await expect(
      dataSource.query(
        `INSERT INTO matches (user_a, user_b, status, expires_at, origin)
         VALUES ($1, $2, 'unmatched', $3, 'mutual_like')`,
        [ANNA, BEN, NOW],
      ),
    ).rejects.toThrow(/matches_unmatched_by_check/u);
    await expect(
      dataSource.query(
        `INSERT INTO matches (user_a, user_b, status, expires_at, unmatched_by, origin)
         VALUES ($1, $2, 'active', $3, $1, 'mutual_like')`,
        [ANNA, BEN, NOW],
      ),
    ).rejects.toThrow(/matches_unmatched_by_check/u);
    await expect(
      dataSource.query(
        `INSERT INTO matches (user_a, user_b, status, expires_at, first_mover, origin)
         VALUES ($1, $2, 'active', $3, $4, 'mutual_like')`,
        [ANNA, BEN, NOW, CHLOE],
      ),
    ).rejects.toThrow(/matches_first_mover_check/u);
  });

  it('the copy migration filled the three dating placeholders and left them enabled', async () => {
    const rows = await dataSource.query<
      { key: string; channel: string; enabled: boolean; body: string }[]
    >(
      `SELECT key, channel, enabled, body FROM notification_templates
        WHERE key IN ('dating.new_match', 'dating.message', 'dating.match_expiring')
        ORDER BY key, channel`,
    );
    expect(rows.map((row) => [row.key, row.channel, row.enabled])).toEqual([
      ['dating.match_expiring', 'inbox', true],
      ['dating.match_expiring', 'push', true],
      ['dating.message', 'inbox', true],
      ['dating.message', 'push', true],
      ['dating.new_match', 'inbox', true],
      ['dating.new_match', 'push', true],
    ]);
    expect(rows.every((row) => row.body.length > 0)).toBe(true);
    expect(rows.find((row) => row.key === 'dating.new_match')?.body).toContain('{{hoursLeft}}');
  });

  it('creates one match with one chat and one expiry job, and the rules decided who moves first', async () => {
    const outcome = await service.createFromMutualLike(BEN, ANNA, NOW);
    if ('skipped' in outcome) throw new Error(outcome.skipped);

    expect(outcome.created).toBe(true);
    expect(outcome.match).toMatchObject({ userA: ANNA, userB: BEN, firstMover: ANNA });
    expect(outcome.match.conversationId).not.toBeNull();
    expect(chats.opened).toHaveLength(1);
    expect(notifications.triggered.map((t) => t.recipients[0]?.userId)).toEqual([ANNA, BEN]);

    const delayed = await queues.queueFor(DATING_MATCH_QUEUE).getDelayed();
    expect(delayed.map((job) => job.id)).toEqual([
      jobIdFor(
        matchJobKey({
          name: MATCH_EXPIRE_JOB,
          matchId: outcome.match.id,
          expiresAt: outcome.match.expiresAt.toISOString(),
        }),
      ),
    ]);
  });

  it('two concurrent creations of one pair are one row and one chat, whatever the order', async () => {
    const [first, second] = await Promise.all([
      service.createFromMutualLike(ANNA, BEN, NOW),
      service.createFromMutualLike(BEN, ANNA, NOW),
    ]);
    if ('skipped' in first || 'skipped' in second) throw new Error('skipped');

    expect(first.match.id).toBe(second.match.id);
    expect([first.created, second.created].filter(Boolean)).toHaveLength(1);
    const rows = await dataSource.query<{ count: string }[]>(`SELECT count(*) FROM matches`);
    expect(rows[0]?.count).toBe('1');
    /*
     * The invariant, not the scheduler (P57): the loser may see the row before
     * the winner attaches its chat and ask `MATCH_CHATS.open` too — the real
     * port is idempotent by subject — but only one conditional attach wins, so
     * the effects run once. Asserting `opened.length === 1` asserted which
     * transaction got there first, and flaked under load (found at P71).
     */
    expect(chats.opened.every((entry) => entry.matchId === first.match.id)).toBe(true);
    const attached = await dataSource.query<{ conversation_id: string | null }[]>(
      `SELECT conversation_id FROM matches`,
    );
    expect(attached[0]?.conversation_id).not.toBeNull();
    expect(events.created).toHaveLength(1);
    expect(notifications.triggered).toHaveLength(2);
  });

  it('the first move stops the clock and removes the delayed job; the expiry job then skips', async () => {
    const outcome = await service.createFromMutualLike(ANNA, BEN, NOW);
    if ('skipped' in outcome) throw new Error(outcome.skipped);
    const conversationId = outcome.match.conversationId as string;

    expect(await service.recordFirstMove(conversationId, ANNA, NOW)).toBe(true);
    expect(await service.recordFirstMove(conversationId, BEN, NOW)).toBe(false);
    expect(await queues.queueFor(DATING_MATCH_QUEUE).getDelayed()).toEqual([]);

    const job = { matchId: outcome.match.id, expiresAt: outcome.match.expiresAt.toISOString() };
    expect(await service.expire(job, new Date(outcome.match.expiresAt.getTime() + 1))).toBe(
      'skipped_stale',
    );
    const row = await store.find(outcome.match.id);
    expect(row?.status).toBe('active');
    expect(row?.firstMessageAt).toEqual(NOW);
  });

  it('an expiry job acts on its own instant only, and an extend replaces that instant', async () => {
    const outcome = await service.createFromMutualLike(ANNA, BEN, NOW);
    if ('skipped' in outcome) throw new Error(outcome.skipped);
    const original = outcome.match.expiresAt;

    const extended = await service.extend(
      actorOf(BEN),
      outcome.match.id,
      new Date(NOW.getTime() + HOUR),
    );
    expect(Date.parse(extended.expiresAt)).toBe(original.getTime() + 72 * HOUR);

    // The job scheduled for the original deadline is stale now.
    const stale = { matchId: outcome.match.id, expiresAt: original.toISOString() };
    expect(await service.expire(stale, new Date(original.getTime() + 1))).toBe('skipped_stale');
    expect((await store.find(outcome.match.id))?.status).toBe('active');

    const delayed = await queues.queueFor(DATING_MATCH_QUEUE).getDelayed();
    expect(delayed.map((job) => (job.data as { expiresAt: string }).expiresAt)).toEqual([
      extended.expiresAt,
    ]);

    const due = { matchId: outcome.match.id, expiresAt: extended.expiresAt };
    expect(await service.expire(due, new Date(Date.parse(extended.expiresAt) + 1))).toBe('done');
    expect((await store.find(outcome.match.id))?.status).toBe('expired');
    expect(events.changes()).toEqual(['extended', 'expired']);
  });

  it('extends up to the limit and then refuses without touching the row', async () => {
    const outcome = await service.createFromMutualLike(ANNA, BEN, NOW);
    if ('skipped' in outcome) throw new Error(outcome.skipped);
    await service.extend(actorOf(ANNA), outcome.match.id, NOW);
    await service.extend(actorOf(BEN), outcome.match.id, NOW);
    await expect(service.extend(actorOf(ANNA), outcome.match.id, NOW)).rejects.toMatchObject({
      details: { reason: 'limit_reached' },
    });
    expect((await store.find(outcome.match.id))?.extendCount).toBe(2);
  });

  it('pause shifts nothing and resume shifts the deadline by exactly the pause', async () => {
    const outcome = await service.createFromMutualLike(ANNA, BEN, NOW);
    if ('skipped' in outcome) throw new Error(outcome.skipped);
    const original = outcome.match.expiresAt;

    expect(await service.pauseFor(ANNA, new Date(NOW.getTime() + 2 * HOUR))).toBe(1);
    const paused = await store.find(outcome.match.id);
    expect(paused?.pausedAt).toEqual(new Date(NOW.getTime() + 2 * HOUR));
    expect(paused?.expiresAt).toEqual(original);

    // The other person is off: it stays paused for them.
    profiles.matchFacts.set(BEN, facts(BEN, 'man', false));
    expect(await service.resumeFor(ANNA, new Date(NOW.getTime() + 5 * HOUR))).toBe(0);

    profiles.matchFacts.set(BEN, facts(BEN, 'man'));
    expect(await service.resumeFor(ANNA, new Date(NOW.getTime() + 5 * HOUR))).toBe(1);
    const resumed = await store.find(outcome.match.id);
    expect(resumed?.pausedAt).toBeNull();
    expect(resumed?.expiresAt).toEqual(new Date(original.getTime() + 3 * HOUR));
  });

  it('rematch reactivates the same row and unmatch is terminal for the pair', async () => {
    const outcome = await service.createFromMutualLike(ANNA, BEN, NOW);
    if ('skipped' in outcome) throw new Error(outcome.skipped);
    const due = { matchId: outcome.match.id, expiresAt: outcome.match.expiresAt.toISOString() };
    await service.expire(due, new Date(outcome.match.expiresAt.getTime() + 1));

    const later = new Date(outcome.match.expiresAt.getTime() + HOUR);
    const rematched = await service.rematch(actorOf(BEN), outcome.match.id, later);
    expect(rematched).toMatchObject({ status: 'active', rematch: { count: 1 } });
    const rows = await dataSource.query<{ count: string }[]>(`SELECT count(*) FROM matches`);
    expect(rows[0]?.count).toBe('1');
    expect(chats.reopened).toEqual([outcome.match.id]);

    const ended = await service.unmatch(
      actorOf(ANNA),
      outcome.match.id,
      { report: { reason: 'spam' } },
      later,
    );
    expect(ended.reported).toBe(true);
    expect(trust.filed[0]?.input).toMatchObject({ entityType: 'user', entityId: BEN });
    expect(chats.hidden).toEqual([outcome.match.id]);
    await expect(service.rematch(actorOf(BEN), outcome.match.id, later)).rejects.toMatchObject({
      details: { reason: 'unmatched' },
    });
    expect(await store.isActiveMatch(ANNA, BEN)).toBe(false);
    expect(await store.counterpartsOf(BEN)).toEqual([ANNA]);
  });

  it('erasure removes the rows from both seats and the export carries only the person’s side', async () => {
    const outcome = await service.createFromMutualLike(ANNA, BEN, NOW);
    if ('skipped' in outcome) throw new Error(outcome.skipped);
    const registry = new DataRightsRegistry();
    const noHistory = {
      for: () => ({
        rows: async () => [],
        execute: async () => ({ rows: [] }),
        batch: async () => ({ rows: [] }),
      }),
    };
    new DatingDataRightsContributor(
      dataSource,
      noHistory as never,
      registry,
      new SwipeStore(dataSource),
      new SwipeLogService(noHistory as never),
      store,
      new InstantMatchStore(dataSource),
      new DatingConsumablesStore(dataSource),
      new DateShareStore(dataSource),
      new DatingVisibilityStore(dataSource),
    ).onModuleInit();

    const exported = JSON.stringify(await registry.exportAll(BEN));
    expect(exported).toContain(`"otherUserId":"${ANNA}"`);
    expect(exported).toContain('"youMoveFirst":false');

    const results = await registry.eraseAll(BEN);
    expect(JSON.stringify(results)).toContain('"matches":1');
    expect(await store.counterpartsOf(ANNA)).toEqual([]);
  });
  /*
   * P87c · `EVT-10`. The single-use guarantee is a conditional `UPDATE … WHERE
   * used_at IS NULL` inside the transaction that inserts the match, so the only
   * honest test of it is against a real database with two writers.
   */
  describe('Instant Match (EVT-10)', () => {
    let codes: InstantMatchStore;

    beforeEach(async () => {
      await dataSource.query('DELETE FROM event_dating_codes');
      codes = new InstantMatchStore(dataSource);
    });

    const scanBy = async (scannerId: string, code: { id: string }) =>
      service.createFromEventScan(
        {
          holderId: ANNA,
          scannerId,
          eventId: EVENT_ID,
          claim: async (manager, matchId) => {
            if (!(await codes.claim(manager, code.id, scannerId, matchId, NOW))) {
              throw new Error('code_used');
            }
          },
        },
        NOW,
      );

    it('refuses a match row that lies about where it came from', async () => {
      await expect(
        dataSource.query(
          `INSERT INTO matches (user_a, user_b, status, expires_at, origin)
             VALUES ($1, $2, 'active', $3, 'swiped_right')`,
          [ANNA, BEN, NOW],
        ),
      ).rejects.toThrow(/matches_origin_check/u);

      // A mutual like that names an event, and a scan that names none: both
      // are rows claiming something that cannot be true of them.
      await expect(
        dataSource.query(
          `INSERT INTO matches (user_a, user_b, status, expires_at, origin, origin_event_id)
             VALUES ($1, $2, 'active', $3, 'mutual_like', $4)`,
          [ANNA, BEN, NOW, EVENT_ID],
        ),
      ).rejects.toThrow(/matches_origin_event_check/u);
      await expect(
        dataSource.query(
          `INSERT INTO matches (user_a, user_b, status, expires_at, origin)
             VALUES ($1, $2, 'active', $3, 'event_qr')`,
          [ANNA, BEN, NOW],
        ),
      ).rejects.toThrow(/matches_origin_event_check/u);
    });

    it('refuses a code that half-says it was spent, or says you scanned your own', async () => {
      const code = await codes.mint(EVENT_ID, ANNA, hashDatingCode(mintDatingCode().code), NOW);

      await expect(
        dataSource.query(`UPDATE event_dating_codes SET used_at = $2 WHERE id = $1`, [
          code.id,
          NOW,
        ]),
      ).rejects.toThrow(/event_dating_codes_spent_check/u);
      await expect(
        dataSource.query(
          `UPDATE event_dating_codes SET used_at = $2, used_by = $3, match_id = $4 WHERE id = $1`,
          [code.id, NOW, ANNA, '44444444-0000-4000-8000-000000000001'],
        ),
      ).rejects.toThrow(/event_dating_codes_not_self_check/u);
    });

    it('mints one code per person per event, replacing the last', async () => {
      const first = await codes.mint(EVENT_ID, ANNA, hashDatingCode('one'), NOW);
      const second = await codes.mint(EVENT_ID, ANNA, hashDatingCode('two'), NOW);
      expect(second.id).toBe(first.id);
      expect(await codes.findByHash(EVENT_ID, hashDatingCode('one'))).toBeUndefined();
      expect(await codes.findByHash(EVENT_ID, hashDatingCode('two'))).toBeDefined();
      // And a code is looked up scoped to its event: elsewhere it is nothing.
      expect(
        await codes.findByHash('55555555-0000-4000-8000-000000000001', hashDatingCode('two')),
      ).toBeUndefined();
    });

    it('makes one match that records the scan, spends the code, and writes no swipe', async () => {
      const code = await codes.mint(EVENT_ID, ANNA, hashDatingCode('shown'), NOW);
      const outcome = await scanBy(BEN, code);
      if ('skipped' in outcome) throw new Error(outcome.skipped);

      expect(outcome.created).toBe(true);
      expect(outcome.match.origin).toBe('event_qr');
      expect(outcome.match.originEventId).toBe(EVENT_ID);
      expect(outcome.match.conversationId).not.toBeNull();

      const spent = await codes.findByHash(EVENT_ID, hashDatingCode('shown'));
      expect(spent?.usedBy).toBe(BEN);
      expect(spent?.matchId).toBe(outcome.match.id);

      const swipes = await dataSource.query<{ count: string }[]>(
        `SELECT count(*) FROM dating_swipes`,
      );
      expect(swipes[0]?.count).toBe('0');
    });

    it('erasure takes the codes this person showed and the ones they scanned', async () => {
      // Both, the way a `matches` row goes when either party does. Forgetting
      // the scanner instead would null the spent triple — the CHECK pairs the
      // three columns — and the holder's code would work again for whoever
      // photographed it.
      const shown = await codes.mint(EVENT_ID, ANNA, hashDatingCode('hers'), NOW);
      const scanned = await scanBy(BEN, shown);
      if ('skipped' in scanned) throw new Error(scanned.skipped);
      await codes.mint(EVENT_ID, BEN, hashDatingCode('his'), NOW);

      const registry = new DataRightsRegistry();
      const noHistory = {
        for: () => ({
          rows: async () => [],
          execute: async () => ({ rows: [] }),
          batch: async () => ({ rows: [] }),
        }),
      };
      new DatingDataRightsContributor(
        dataSource,
        noHistory as never,
        registry,
        new SwipeStore(dataSource),
        new SwipeLogService(noHistory as never),
        store,
        codes,
        new DatingConsumablesStore(dataSource),
        new DateShareStore(dataSource),
        new DatingVisibilityStore(dataSource),
      ).onModuleInit();

      const exported = (await registry.exportAll(BEN)).find((part) => part.name === 'dating');
      // The export lists the codes this person *showed* — the event and the two
      // instants — and never who scanned one. Who that was is the match beside
      // it, which has its own section and says so there.
      const datingCodes = (exported as { data?: { datingCodes?: unknown[] } }).data?.datingCodes;
      expect(datingCodes).toEqual([
        { eventId: EVENT_ID, issuedAt: NOW.toISOString(), usedAt: null },
      ]);
      expect(JSON.stringify(datingCodes)).not.toContain(ANNA);

      const results = await registry.eraseAll(BEN);
      expect(JSON.stringify(results)).toContain('"event_dating_codes":2');
      const left = await dataSource.query<{ count: string }[]>(
        `SELECT count(*) FROM event_dating_codes`,
      );
      expect(left[0]?.count).toBe('0');
    });

    it('two scanners presenting one code make exactly one match', async () => {
      const code = await codes.mint(EVENT_ID, ANNA, hashDatingCode('shown'), NOW);

      const results = await Promise.allSettled([scanBy(BEN, code), scanBy(CHLOE, code)]);
      /*
       * The invariant, not the scheduler (P57): `Promise.all` makes the two
       * requests concurrent rather than simultaneous, so "exactly one 201"
       * would be a claim about the machine. What the code promises is that one
       * showing is one match — so the row count is the assertion, and the
       * spent code names whichever of them won.
       */
      const won = results.filter((result) => result.status === 'fulfilled');
      expect(won).toHaveLength(1);

      const rows = await dataSource.query<{ count: string }[]>(`SELECT count(*) FROM matches`);
      expect(rows[0]?.count).toBe('1');
      const spent = await codes.findByHash(EVENT_ID, hashDatingCode('shown'));
      expect([BEN, CHLOE]).toContain(spent?.usedBy);
    });
  });
});
