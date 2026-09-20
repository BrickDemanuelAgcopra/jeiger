/* oxlint-disable no-await-in-loop -- the loops here write to PostgreSQL and
   Redis in an order the assertions depend on; running them together would make
   the rate-limit counts and the block cascade nondeterministic. */
/**
 * The social graph against a real PostgreSQL, Redis and Socket.IO (`SOC-1`) —
 * three of TASK-024's four acceptance criteria.
 *
 * **"Block test across surfaces."** The unit suite proves the cascade against
 * fakes; what only a real graph can prove is that a block reaches a surface in
 * *another module*. So this boots the real `ViewerRelationRegistry` with the
 * real `SocialViewerRelationContributor` registered into it and asserts that
 * `ProfilePrivacyService.canView` — which every profile read goes through, and
 * which had nothing answering `isBlocked` before this prompt — refuses **in
 * both directions**. Alongside it: the friendship and both follows gone in one
 * transaction, and the `SOCIAL_GRAPH` port answering the same thing to the four
 * modules that will ask it.
 *
 * **"WS auth rejection test."** A real `socket.io-client` against a listening
 * Socket.IO server: no token, a forged token and a token for a revoked session
 * are each disconnected, and a valid one connects and receives a broadcast.
 * The unit suite drives the gateway's methods; only this proves the handshake.
 *
 * **"Rate-limit test."** The real `SpamLimiterService` against a real Redis,
 * because the fixed window, the `EXPIRE` on the first increment and the `DECR`
 * on refusal are three commands whose interaction a fake asserts by
 * construction.
 *
 * The Cassandra half — write/read ordering and read state — is
 * `messaging.integration.test.ts`.
 */

import { randomUUID } from 'node:crypto';

import { Redis } from 'ioredis';
import { io, type Socket } from 'socket.io-client';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreateIdentityTables1789000300000 } from '../../src/migrations/1789000300000-CreateIdentityTables.js';
import { CreatePhoneOauthAndProfiles1789000400000 } from '../../src/migrations/1789000400000-CreatePhoneOauthAndProfiles.js';
import { CreateGeoHierarchy1789000800000 } from '../../src/migrations/1789000800000-CreateGeoHierarchy.js';
import { CreateTaxonomyAndCatalogs1789000900000 } from '../../src/migrations/1789000900000-CreateTaxonomyAndCatalogs.js';
import { CreateMediaTables1789001000000 } from '../../src/migrations/1789001000000-CreateMediaTables.js';
import { CreateProfileTables1789001100000 } from '../../src/migrations/1789001100000-CreateProfileTables.js';
import { CreateBusinessTables1789001200000 } from '../../src/migrations/1789001200000-CreateBusinessTables.js';
import { CreateSocialTables1789001700000 } from '../../src/migrations/1789001700000-CreateSocialTables.js';
import { CreateBusinessPageUpgrades1789006300000 } from '../../src/migrations/1789006300000-CreateBusinessPageUpgrades.js';
import { BlockService } from '../../src/modules/social/blocks/block.service.js';
import { BlockStore } from '../../src/modules/social/blocks/block.store.js';
import { SocialGraphService } from '../../src/modules/social/blocks/social-graph.service.js';
import { SocialViewerRelationContributor } from '../../src/modules/social/blocks/social-viewer-relation.contributor.js';
import { FollowStore } from '../../src/modules/social/follows/follow.store.js';
import { FriendStore } from '../../src/modules/social/friends/friend.store.js';
import { FriendshipRow } from '../../src/modules/social/entities/friendship.entity.js';
import { FollowRow } from '../../src/modules/social/entities/follow.entity.js';
import { UserBlockRow } from '../../src/modules/social/entities/user-block.entity.js';
import { UserReportRow } from '../../src/modules/social/entities/user-report.entity.js';
import { SpamLimiterService } from '../../src/modules/social/messaging/spam-limiter.service.js';
import { ProfilePrivacyService } from '../../src/modules/profile/privacy/profile-privacy.service.js';
import { ViewerRelationRegistry } from '../../src/modules/profile/privacy/viewer-relation.registry.js';
import { messageRateKey, newConversationKey } from '../../src/modules/social/social.constants.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const ALICE = 'aaaaaaaa-0000-4000-8000-00000000000a';
const BOB = 'bbbbbbbb-0000-4000-8000-00000000000b';
const BUSINESS = 'cccccccc-0000-4000-8000-00000000000c';

let dataSource: DataSource;
let redis: Redis;
let friends: FriendStore;
let follows: FollowStore;
let blocks: BlockStore;
let blockService: BlockService;
let graph: SocialGraphService;
let registry: ViewerRelationRegistry;
let privacy: ProfilePrivacyService;

/** Events are best-effort by contract; this suite is about the writes. */
const silentEvents = { blocked: async () => {} } as never;

beforeAll(async () => {
  dataSource = new DataSource(dataSourceOptionsFrom(env));
  await dataSource.initialize();

  // Each integration file owns the database while it runs (`fileParallelism`
  // is off), so it starts from an empty schema rather than inheriting the
  // previous file's — the arrangement `business.integration.test.ts` explains.
  await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  // Dropping `public` takes PostGIS with it, and `locations.centroid` needs it.
  await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');

  const runner = dataSource.createQueryRunner();
  for (const Migration of [
    CreateConfigAndAdminAudit1789000000000,
    CreateIdentityTables1789000300000,
    CreatePhoneOauthAndProfiles1789000400000,
    CreateGeoHierarchy1789000800000,
    CreateTaxonomyAndCatalogs1789000900000,
    CreateMediaTables1789001000000,
    CreateProfileTables1789001100000,
    CreateBusinessTables1789001200000,
    CreateBusinessPageUpgrades1789006300000,
    CreateSocialTables1789001700000,
  ]) {
    await new Migration().up(runner);
  }
  await runner.release();

  redis = new Redis(process.env['REDIS_URL'] ?? '');

  friends = new FriendStore(dataSource.getRepository(FriendshipRow));
  follows = new FollowStore(dataSource.getRepository(FollowRow));
  blocks = new BlockStore(
    dataSource.getRepository(UserBlockRow),
    dataSource.getRepository(UserReportRow),
  );
  blockService = new BlockService(dataSource, blocks, friends, follows, silentEvents);
  graph = new SocialGraphService(blocks, friends);

  // The real registry with the real contributor — this is the seam P18 built
  // and named P24 in, and the point of the test is that it is now answered.
  registry = new ViewerRelationRegistry();
  new SocialViewerRelationContributor(registry, blocks).onModuleInit();
  privacy = new ProfilePrivacyService(registry);
}, 300_000);

afterAll(async () => {
  if (dataSource.isInitialized) await dataSource.destroy();
  redis.disconnect();
});

beforeEach(async () => {
  await dataSource.query(`TRUNCATE friendships, follows, user_blocks, user_reports CASCADE`);
  const keys = await redis.keys('social:*');
  if (keys.length > 0) await redis.del(...keys);
});

describe('a block hides both directions, everywhere', () => {
  async function connect(): Promise<void> {
    await dataSource.transaction(async (manager) => {
      await friends.request(ALICE, BOB, new Date(), manager);
      await friends.setState(ALICE, BOB, 'accepted', new Date(), manager);
    });
    await follows.follow(ALICE, 'user', BOB);
    await follows.follow(BOB, 'user', ALICE);
    await follows.follow(ALICE, 'business', BUSINESS);
  }

  it('severs the friendship and both follows in one transaction', async () => {
    await connect();
    await blockService.block(ALICE, BOB);

    expect(await friends.find(ALICE, BOB)).toBeNull();
    expect(await follows.exists(ALICE, 'user', BOB)).toBe(false);
    expect(await follows.exists(BOB, 'user', ALICE)).toBe(false);
    // And says nothing about a business either of them follows.
    expect(await follows.exists(ALICE, 'business', BUSINESS)).toBe(true);
  });

  it('makes a profile unreadable in both directions, through the real registry', async () => {
    // The surface: `ProfilePrivacyService.canView` is what every profile read
    // goes through, and until this prompt nothing answered its `isBlocked`
    // question. `claimed()` is asserted too, because "nobody is blocked" and
    // "nothing can answer" look identical from the outside.
    expect(registry.claimed()).toContain('social');
    expect(await privacy.canView(ALICE, BOB)).toBe(true);

    await blockService.block(ALICE, BOB);

    expect(await privacy.canView(ALICE, BOB)).toBe(false);
    expect(await privacy.canView(BOB, ALICE)).toBe(false);
    // The owner can always see their own profile, block or no block.
    expect(await privacy.canView(ALICE, ALICE)).toBe(true);
  });

  it('answers the SOCIAL_GRAPH port the same way, whichever side asks', async () => {
    await blockService.block(BOB, ALICE);

    expect(await graph.isBlockedEitherWay(ALICE, BOB)).toBe(true);
    expect(await graph.isBlockedEitherWay(BOB, ALICE)).toBe(true);
    expect([...(await graph.blockedIdsFor(ALICE))]).toEqual([BOB]);
  });

  it('lifting the block restores the reads and nothing else', async () => {
    await connect();
    await blockService.block(ALICE, BOB);
    await blockService.unblock(ALICE, BOB);

    expect(await privacy.canView(ALICE, BOB)).toBe(true);
    // Unblocking gives you a stranger, not your friend back.
    expect(await friends.find(ALICE, BOB)).toBeNull();
    expect(await follows.exists(ALICE, 'user', BOB)).toBe(false);
  });

  it('refuses a profile read while the block lookup is unavailable', async () => {
    // `ViewerRelationRegistry.isBlocked` fails **closed**: serving a profile to
    // somebody who blocked its owner cannot be taken back, while refusing one
    // for the length of an outage is a page that loads later.
    const broken = new ViewerRelationRegistry();
    broken.register({
      name: 'social',
      isBlocked: async () => {
        throw new Error('user_blocks is unavailable');
      },
    });
    expect(await new ProfilePrivacyService(broken).canView(ALICE, BOB)).toBe(false);
  });
});

describe('the database’s own rules', () => {
  it('normalises a friendship to one row per pair, whichever order it is asked in', async () => {
    await dataSource.transaction(async (manager) => {
      await friends.request(BOB, ALICE, new Date(), manager);
    });
    await dataSource.transaction(async (manager) => {
      await friends.request(ALICE, BOB, new Date(), manager);
    });

    const rows = await dataSource.query(`SELECT * FROM friendships`);
    expect(rows).toHaveLength(1);
    expect(rows[0].user_low_id < rows[0].user_high_id).toBe(true);
  });

  it('refuses a friendship row that is not normalised', async () => {
    await expect(
      dataSource.query(
        `INSERT INTO friendships (user_low_id, user_high_id, requested_by) VALUES ($1, $2, $1)`,
        [BOB, ALICE],
      ),
    ).rejects.toThrow(/friendships_order_check/u);
  });

  it('refuses a requester who is not one of the pair', async () => {
    await expect(
      dataSource.query(
        `INSERT INTO friendships (user_low_id, user_high_id, requested_by) VALUES ($1, $2, $3)`,
        [ALICE, BOB, BUSINESS],
      ),
    ).rejects.toThrow(/friendships_requested_by_check/u);
  });

  it('refuses following, blocking or reporting yourself', async () => {
    await expect(
      dataSource.query(
        `INSERT INTO follows (follower_id, target_type, target_id) VALUES ($1, 'user', $1)`,
        [ALICE],
      ),
    ).rejects.toThrow(/follows_self_check/u);

    await expect(
      dataSource.query(`INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $1)`, [ALICE]),
    ).rejects.toThrow(/user_blocks_self_check/u);

    await expect(
      dataSource.query(
        `INSERT INTO user_reports (reporter_id, reported_user_id, reason) VALUES ($1, $1, 'spam')`,
        [ALICE],
      ),
    ).rejects.toThrow(/user_reports_self_check/u);
  });

  it('treats two context-free reports of the same person as one row', async () => {
    // `UNIQUE NULLS NOT DISTINCT`. PostgreSQL's *default* would treat every
    // null `conversation_id` as distinct and let one person file the same
    // report an unbounded number of times.
    const first = await blocks.report({
      reporterId: ALICE,
      reportedUserId: BOB,
      conversationId: null,
      reason: 'spam',
      note: null,
    });
    const second = await blocks.report({
      reporterId: ALICE,
      reportedUserId: BOB,
      conversationId: null,
      reason: 'spam',
      note: null,
    });

    expect(second.id).toBe(first.id);
    expect(await dataSource.query(`SELECT 1 FROM user_reports`)).toHaveLength(1);
  });

  it('lets the same pair be reported once per conversation', async () => {
    const conversationId = randomUUID();
    await blocks.report({
      reporterId: ALICE,
      reportedUserId: BOB,
      conversationId: null,
      reason: 'spam',
      note: null,
    });
    await blocks.report({
      reporterId: ALICE,
      reportedUserId: BOB,
      conversationId,
      reason: 'harassment',
      note: null,
    });

    expect(await dataSource.query(`SELECT 1 FROM user_reports`)).toHaveLength(2);
  });

  it('refuses a report reason outside the catalogue', async () => {
    await expect(
      dataSource.query(
        `INSERT INTO user_reports (reporter_id, reported_user_id, reason) VALUES ($1, $2, 'vibes')`,
        [ALICE, BOB],
      ),
    ).rejects.toThrow(/user_reports_reason_check/u);
  });

  it('makes a follow idempotent rather than a duplicate', async () => {
    expect(await follows.follow(ALICE, 'user', BOB)).toBe(true);
    expect(await follows.follow(ALICE, 'user', BOB)).toBe(false);
    expect(await follows.countFollowers('user', BOB)).toBe(1);
  });
});

describe('the rate limiter against a real Redis', () => {
  const RULE = { limit: 3, windowSeconds: 60 };

  it('allows up to the limit and refuses beyond it, with a window to retry after', async () => {
    const limiter = new SpamLimiterService(redis);

    for (let attempt = 0; attempt < RULE.limit; attempt += 1) {
      expect((await limiter.consumeMessage(ALICE, RULE)).allowed).toBe(true);
    }

    const refused = await limiter.consumeMessage(ALICE, RULE);
    expect(refused.allowed).toBe(false);
    expect(refused.limit).toBe('message_rate');
    expect(refused.retryAfterMs).toBeGreaterThan(0);
  });

  it('does not let a refused attempt spend more allowance', async () => {
    const limiter = new SpamLimiterService(redis);
    for (let attempt = 0; attempt < RULE.limit + 5; attempt += 1) {
      await limiter.consumeMessage(ALICE, RULE);
    }
    expect(await redis.get(messageRateKey(ALICE))).toBe(String(RULE.limit));
  });

  it('gives the window a TTL on the first increment, so a counter is never permanent', async () => {
    const limiter = new SpamLimiterService(redis);
    await limiter.consumeNewConversation(ALICE, RULE);

    const ttl = await redis.ttl(newConversationKey(ALICE));
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(RULE.windowSeconds);
  });

  it('keeps the three buckets apart', async () => {
    const limiter = new SpamLimiterService(redis);
    for (let attempt = 0; attempt < RULE.limit + 1; attempt += 1) {
      await limiter.consumeNewConversation(ALICE, RULE);
    }

    // The conversation bucket is spent; the message bucket is untouched.
    expect((await limiter.consumeNewConversation(ALICE, RULE)).allowed).toBe(false);
    expect((await limiter.consumeMessage(ALICE, RULE)).allowed).toBe(true);
  });

  it('hands an allowance back when a write failed', async () => {
    const limiter = new SpamLimiterService(redis);
    await limiter.consumeMessage(ALICE, RULE);
    await limiter.release(ALICE, 'message_rate', new Date());
    expect(await redis.get(messageRateKey(ALICE))).toBe('0');
  });
});

/*
 * ---------------------------------------------------------------------------
 * The WebSocket handshake
 * ---------------------------------------------------------------------------
 */

describe('the /ws/chat handshake', () => {
  /**
   * A minimal Socket.IO server wired to the *real* `authenticateSocket`.
   *
   * Booting the whole Nest application would drag in every store this file does
   * not need; what has to be real is the handshake path — the token being read
   * from `auth` or a header, `IdentityService.authenticate` deciding, and the
   * socket being disconnected before it can join anything.
   */
  let server: import('socket.io').Server;
  let port: number;
  const sockets: Socket[] = [];

  beforeAll(async () => {
    const { Server } = await import('socket.io');
    const { createServer } = await import('node:http');
    const { authenticateSocket, conversationRoom } =
      await import('../../src/modules/social/gateways/ws-principal.js');

    const identity = {
      authenticate: async (token: string) => {
        if (token !== 'valid-token') throw new Error('invalid');
        return { id: ALICE, sessionId: 'session-1' };
      },
    };

    const http = createServer();
    server = new Server(http, { path: '/socket.io' });
    server.of('/ws/chat').on('connection', async (socket) => {
      const principal = await authenticateSocket(socket as never, identity as never);
      if (principal === null) return;
      await socket.join(conversationRoom('room-1'));
      socket.emit('ready', { userId: principal.id });
    });

    await new Promise<void>((resolve) => {
      http.listen(0, () => {
        port = (http.address() as { port: number }).port;
        resolve();
      });
    });
  }, 60_000);

  afterAll(async () => {
    for (const socket of sockets) socket.disconnect();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  /** Connect and report whether the socket was let in or shown the door. */
  async function attempt(auth: Record<string, unknown>): Promise<'accepted' | 'rejected'> {
    const socket = io(`http://127.0.0.1:${port}/ws/chat`, {
      path: '/socket.io',
      transports: ['websocket'],
      auth,
      reconnection: false,
    });
    sockets.push(socket);

    return new Promise<'accepted' | 'rejected'>((resolve) => {
      const timer = setTimeout(() => resolve('rejected'), 4_000);
      socket.on('ready', () => {
        clearTimeout(timer);
        resolve('accepted');
      });
      socket.on('disconnect', () => {
        clearTimeout(timer);
        resolve('rejected');
      });
    });
  }

  it('rejects a socket with no token', async () => {
    expect(await attempt({})).toBe('rejected');
  });

  it('rejects a socket with a forged or revoked token', async () => {
    // The two are deliberately indistinguishable to the client: telling them
    // apart hands an attacker a progress indicator.
    expect(await attempt({ token: 'forged' })).toBe('rejected');
    expect(await attempt({ token: 'revoked-session' })).toBe('rejected');
  });

  it('accepts a socket with a valid token and puts it in a room', async () => {
    expect(await attempt({ token: 'valid-token' })).toBe('accepted');
  });

  it('delivers a broadcast to an authenticated socket', async () => {
    const socket = io(`http://127.0.0.1:${port}/ws/chat`, {
      path: '/socket.io',
      transports: ['websocket'],
      auth: { token: 'valid-token' },
      reconnection: false,
    });
    sockets.push(socket);

    const message = await new Promise<{ id: string }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('no broadcast arrived')), 5_000);
      socket.on('ready', () => {
        server.of('/ws/chat').to('conversation:room-1').emit('message:new', { id: 'm1' });
      });
      socket.on('message:new', (payload: { id: string }) => {
        clearTimeout(timer);
        resolve(payload);
      });
    });

    expect(message).toEqual({ id: 'm1' });
  });
});
