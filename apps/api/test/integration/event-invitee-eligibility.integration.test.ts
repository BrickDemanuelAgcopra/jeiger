/**
 * An add by account across a block is refused — against PostgreSQL and Redis
 * (TASK-170 · `EVT-6`, the #146 review).
 *
 * The unit spec covers every case over fakes; this covers what a fake can only
 * imitate. Everything that decides the refusal is real: the `users` row read by
 * `AccountStandingProvider`, the `user_blocks` row read by `SocialGraphService`
 * over the real `BlockStore`, the event read by the real `EventAccess` and
 * `EventStore`, and the daily counter in a real Redis. A block in **either**
 * direction refuses with one reason and writes no participant; the same account
 * with no block is added.
 */

import { randomUUID } from 'node:crypto';

import { Redis } from 'ioredis';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreateNotificationTables1789000200000 } from '../../src/migrations/1789000200000-CreateNotificationTables.js';
import { CreateIdentityTables1789000300000 } from '../../src/migrations/1789000300000-CreateIdentityTables.js';
import { CreatePhoneOauthAndProfiles1789000400000 } from '../../src/migrations/1789000400000-CreatePhoneOauthAndProfiles.js';
import { CreateGeoHierarchy1789000800000 } from '../../src/migrations/1789000800000-CreateGeoHierarchy.js';
import { CreateTaxonomyAndCatalogs1789000900000 } from '../../src/migrations/1789000900000-CreateTaxonomyAndCatalogs.js';
import { CreateMediaTables1789001000000 } from '../../src/migrations/1789001000000-CreateMediaTables.js';
import { CreateProfileTables1789001100000 } from '../../src/migrations/1789001100000-CreateProfileTables.js';
import { CreateBusinessTables1789001200000 } from '../../src/migrations/1789001200000-CreateBusinessTables.js';
import { CreateEventDrafts1789001600000 } from '../../src/migrations/1789001600000-CreateEventDrafts.js';
import { CreateSocialTables1789001700000 } from '../../src/migrations/1789001700000-CreateSocialTables.js';
import { CreateEventTables1789002500000 } from '../../src/migrations/1789002500000-CreateEventTables.js';
import { EventVisibility1789016900000 } from '../../src/migrations/1789016900000-EventVisibility.js';
import { EventThemeQuantity1789012860000 } from '../../src/migrations/1789012860000-EventThemeQuantity.js';
import { EventThemeVariant1789018240000 } from '../../src/migrations/1789018240000-EventThemeVariant.js';
import { CreateInvitationsAndProposalRounds1789002800000 } from '../../src/migrations/1789002800000-CreateInvitationsAndProposalRounds.js';
import { EventRecurrenceOnlineCalendar1789003100000 } from '../../src/migrations/1789003100000-EventRecurrenceOnlineCalendar.js';
import { SuggestADate1789004600000 } from '../../src/migrations/1789004600000-SuggestADate.js';
import { CreateBusinessPageUpgrades1789006300000 } from '../../src/migrations/1789006300000-CreateBusinessPageUpgrades.js';
import { NetworkEvents1789009500000 } from '../../src/migrations/1789009500000-NetworkEvents.js';
import { EventAccess } from '../../src/modules/event/access/event-access.service.js';
import { EventRejectedError } from '../../src/modules/event/event-errors.js';
import { EventStore } from '../../src/modules/event/event.store.js';
import { DateEventMatchRegistry } from '../../src/modules/event/participants/date-event-match.registry.js';
import { EventParticipantService } from '../../src/modules/event/participants/event-participant.service.js';
import { InviteThrottle } from '../../src/modules/event/participants/invite-throttle.js';
import { AccountStandingProvider } from '../../src/modules/identity/account/account-standing.provider.js';
import { BlockStore } from '../../src/modules/social/blocks/block.store.js';
import { SocialGraphService } from '../../src/modules/social/blocks/social-graph.service.js';
import { UserBlockRow } from '../../src/modules/social/entities/user-block.entity.js';
import { UserReportRow } from '../../src/modules/social/entities/user-report.entity.js';
import { FriendshipRow } from '../../src/modules/social/entities/friendship.entity.js';
import { FriendStore } from '../../src/modules/social/friends/friend.store.js';
import { fakeConfig } from '../modules/event/support/event-fakes.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const HOUR = 3_600_000;

async function refusal(run: () => Promise<unknown>): Promise<EventRejectedError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof EventRejectedError) return error;
    throw error;
  }
  throw new Error('expected a rejection');
}

describe('an add by account across a block (EVT-6, the #146 review)', () => {
  let dataSource: DataSource;
  let redis: Redis;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    // Dropping `public` takes PostGIS with it, and `locations.centroid` needs it.
    await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');
    const runner = dataSource.createQueryRunner();
    try {
      for (const Migration of [
        CreateConfigAndAdminAudit1789000000000,
        CreateNotificationTables1789000200000,
        CreateIdentityTables1789000300000,
        CreatePhoneOauthAndProfiles1789000400000,
        CreateGeoHierarchy1789000800000,
        CreateTaxonomyAndCatalogs1789000900000,
        CreateMediaTables1789001000000,
        CreateProfileTables1789001100000,
        CreateBusinessTables1789001200000,
        CreateEventDrafts1789001600000,
        CreateSocialTables1789001700000,
        CreateEventTables1789002500000,
        EventVisibility1789016900000,
        EventThemeQuantity1789012860000,
        EventThemeVariant1789018240000,
        CreateInvitationsAndProposalRounds1789002800000,
        EventRecurrenceOnlineCalendar1789003100000,
        SuggestADate1789004600000,
        CreateBusinessPageUpgrades1789006300000,
        NetworkEvents1789009500000,
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- migrations run in order
        await new Migration().up(runner);
      }
    } finally {
      await runner.release();
    }
    redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379');
  }, 300_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
    redis.disconnect();
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE events, user_blocks CASCADE');
  });

  /** An active account, with the blind index shape the CHECK demands. */
  async function account(): Promise<string> {
    const [row] = (await dataSource.query(
      `INSERT INTO users (email_encrypted, email_index)
       VALUES ('\\x00'::bytea, encode(sha256(gen_random_uuid()::text::bytea), 'hex'))
       RETURNING id`,
    )) as { id: string }[];
    if (row === undefined) throw new Error('no user inserted');
    return row.id;
  }

  async function world() {
    const organizer = await account();
    const friend = await account();
    const store = new EventStore(dataSource);
    const event = await dataSource.transaction((manager) =>
      store.insert(
        {
          type: 'standard',
          currency: 'EUR',
          organizerUserId: organizer,
          createdBy: organizer,
          title: 'Bake-off',
          startsAt: new Date(Date.now() + 48 * HOUR),
          durationMin: 60,
          timezone: 'Europe/Berlin',
        },
        manager,
      ),
    );

    const groups = {
      contextFor: vi.fn(async () => undefined),
      contextsFor: vi.fn(async () => new Map()),
      activeMemberIds: vi.fn(async () => []),
      isActiveMember: vi.fn(async () => false),
    };
    const rbac = { can: vi.fn(async () => false) };
    const access = new EventAccess(
      store,
      rbac as never,
      groups as never,
      {} as never,
      { isAccepted: async () => false, isLive: async () => false } as never,
      { isOn: async () => false } as never,
    );
    const config = fakeConfig({ 'event.participant_invites_per_day': 1_000 });
    const graph = new SocialGraphService(
      new BlockStore(
        dataSource.getRepository(UserBlockRow),
        dataSource.getRepository(UserReportRow),
      ),
      new FriendStore(dataSource.getRepository(FriendshipRow)),
    );
    const service = new EventParticipantService(
      dataSource,
      store,
      access,
      config,
      new InviteThrottle(redis as never),
      { record: vi.fn(async () => undefined) } as never,
      { updated: vi.fn(async () => undefined) } as never,
      {
        seal: (_field: string, value: string) => ({ envelope: Buffer.from(value), index: value }),
        open: (_field: string, envelope: Buffer) => envelope.toString(),
      } as never,
      new DateEventMatchRegistry(config),
      new AccountStandingProvider(dataSource),
      graph,
    );
    const block = (blocker: string, blocked: string) =>
      dataSource.query(`INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2)`, [
        blocker,
        blocked,
      ]);
    return { organizer, friend, event, store, service, block };
  }

  it('refuses an invitee who blocked the organizer, and one the organizer blocked, alike', async () => {
    const blockedBy = await world();
    await blockedBy.block(blockedBy.friend, blockedBy.organizer);
    const one = await refusal(() =>
      blockedBy.service.add(blockedBy.organizer, blockedBy.event.id, {
        name: 'Friend',
        userId: blockedBy.friend,
      }),
    );

    const blocking = await world();
    await blocking.block(blocking.organizer, blocking.friend);
    const other = await refusal(() =>
      blocking.service.add(blocking.organizer, blocking.event.id, {
        name: 'Friend',
        userId: blocking.friend,
      }),
    );

    for (const error of [one, other]) {
      expect(error.reason).toBe('invitee_not_eligible');
      expect(error.details).toBeUndefined();
    }
    expect(one.message).toBe(other.message);
    expect(await blockedBy.store.participantsFor(blockedBy.event.id)).toHaveLength(0);
    expect(await blocking.store.participantsFor(blocking.event.id)).toHaveLength(0);
  });

  it('adds the same kind of account when nobody blocked anybody', async () => {
    const { organizer, friend, event, store, service } = await world();

    await service.add(organizer, event.id, { name: 'Friend', userId: friend });
    expect((await store.participantsFor(event.id)).map((row) => row.userId)).toEqual([friend]);
  });

  it('refuses an id that names no account', async () => {
    const { organizer, event, store, service } = await world();

    const error = await refusal(() =>
      service.add(organizer, event.id, { name: 'Nobody', userId: randomUUID() }),
    );
    expect(error.reason).toBe('invitee_not_eligible');
    expect(await store.participantsFor(event.id)).toHaveLength(0);
  });
});
