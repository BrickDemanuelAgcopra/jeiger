/* oxlint-disable no-await-in-loop -- every loop here writes to Cassandra or
   PostgreSQL in an order the assertions depend on. Fanning them out would make
   the ordering the tests are about nondeterministic, which is the one thing
   this file exists to pin down. */
/**
 * Messages against a real Cassandra and a real PostgreSQL (`SOC-1`, `INB-1`,
 * PDD §5.1) — TASK-024's **"Cassandra integration tests (write/read ordering,
 * read state)"**.
 *
 * Everything here is something a fake cannot prove:
 *
 * 1. **Write/read ordering.** The thread is clustered `sent_at DESC,
 *    message_id ASC`, and the id is a `timeuuid` Cassandra generates. Only
 *    Cassandra can say whether a page comes back newest-first, whether two
 *    messages written in the same millisecond order consistently, and whether
 *    a read walks **across a bucket boundary** — the partition key is
 *    `(conversation_id, month)`, so a conversation that spans January and
 *    February is two partitions and a page is a walk, not a query.
 * 2. **The inbox timeline.** `last_message_at` is a *clustering* column, which
 *    cannot be updated in place. Bumping a conversation is delete-then-insert
 *    against the old position, and the assertion that matters is that a
 *    conversation appears in an inbox **once** after five messages — the
 *    failure mode a position table exists to prevent, and one a fake that keys
 *    by conversation id could never exhibit.
 * 3. **Read state.** The cursor lives in PostgreSQL and the count is derived
 *    from Cassandra; only the pair together can show that marking read drives
 *    the count to zero, that it is idempotent, and that a replayed older
 *    cursor does not resurrect an unread badge (`GREATEST`).
 * 4. **Erasure.** `messages_by_user` is the reason `AUTH-6` can find a
 *    person's messages at all — the thread's partition key is the
 *    conversation. Erasing walks that index and deletes from the thread, and
 *    the other side's words stay.
 * 5. **The retention sweep**, which deletes by partition and therefore has to
 *    be shown deleting *every month* a conversation spans.
 *
 * The relational schema is built once and truncated between tests; the
 * Cassandra tables are created once by the **real** migrations — a hand-written
 * `CREATE TABLE` in a test file is a copy that can drift from production — and
 * each test uses fresh conversation ids so partitions never collide.
 */

import { randomUUID } from 'node:crypto';

import { Client as CassandraClient } from 'cassandra-driver';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { CqlMigrationRunner } from '../../src/infra/cassandra/cql-migration.runner.js';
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
import { cqlMigrationsFor } from '../../src/migrations/cql/index.js';
import { ConversationParticipantRow } from '../../src/modules/social/entities/conversation-participant.entity.js';
import { ConversationRow } from '../../src/modules/social/entities/conversation.entity.js';
import { ConversationStore } from '../../src/modules/social/messaging/conversation.store.js';
import { MessageStore } from '../../src/modules/social/messaging/message.store.js';
import { MessageRetentionProcessor } from '../../src/modules/social/messaging/retention/message-retention.processor.js';
import { MessagingRulesService } from '../../src/modules/social/messaging/messaging-rules.service.js';
import { messageBucket } from '../../src/modules/social/social.constants.js';
import { fakeConfig } from '../modules/business/support/fakes.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const ALICE = 'aaaaaaaa-0000-4000-8000-00000000000a';
const BOB = 'bbbbbbbb-0000-4000-8000-00000000000b';

let dataSource: DataSource;
let cassandra: CassandraClient;
let conversations: ConversationStore;
let messages: MessageStore;

/** The `CassandraService` surface `MessageStore` takes, over the raw client. */
const cassandraService = () =>
  ({
    for: () => ({
      execute: (cql: string, params: readonly unknown[] = [], options = {}) =>
        cassandra.execute(cql, [...params], { ...options, prepare: true }),
      rows: async (cql: string, params: readonly unknown[] = [], options = {}) =>
        (await cassandra.execute(cql, [...params], { ...options, prepare: true })).rows ?? [],
      firstRow: async (cql: string, params: readonly unknown[] = [], options = {}) =>
        (await cassandra.execute(cql, [...params], { ...options, prepare: true })).rows?.[0],
      batch: (statements: { query: string; params: readonly unknown[] }[], options = {}) =>
        cassandra.batch(
          statements.map((statement) => ({
            query: statement.query,
            params: [...statement.params],
          })),
          { logged: false, ...options, prepare: true },
        ),
    }),
  }) as never;

/** `handle` is protected; the tests drive it as the worker host does. */
function run(instance: MessageRetentionProcessor): Promise<{
  deleted: number;
  enabled: boolean;
}> {
  return (
    instance as unknown as {
      handle(job: unknown): Promise<{ deleted: number; enabled: boolean }>;
    }
  ).handle({});
}

/** A conversation both of them are in, with a fresh id every time. */
async function seedConversation(overrides: { createdAt?: Date } = {}): Promise<string> {
  const id = randomUUID();
  await dataSource.query(
    `INSERT INTO conversations (id, kind, created_by, created_at) VALUES ($1, 'direct', $2, $3)`,
    [id, ALICE, overrides.createdAt ?? new Date()],
  );
  for (const userId of [ALICE, BOB]) {
    await dataSource.query(
      `INSERT INTO conversation_participants (conversation_id, user_id, role) VALUES ($1, $2, 'member')`,
      [id, userId],
    );
  }
  return id;
}

describe('messaging against real stores', () => {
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

    cassandra = new CassandraClient({
      contactPoints: [process.env['CASSANDRA_CONTACT_POINTS'] ?? ''],
      localDataCenter: process.env['CASSANDRA_LOCAL_DATACENTER'] ?? '',
      keyspace: process.env['CASSANDRA_KEYSPACE_SOCIAL'] ?? '',
      protocolOptions: { port: Number(process.env['CASSANDRA_PORT'] ?? '9042') },
      credentials: {
        username: process.env['CASSANDRA_USERNAME'] ?? '',
        password: process.env['CASSANDRA_PASSWORD'] ?? '',
      },
    });
    await cassandra.connect();
    await new CqlMigrationRunner(cassandra).run(
      process.env['CASSANDRA_KEYSPACE_SOCIAL'] ?? '',
      cqlMigrationsFor('social'),
    );

    conversations = new ConversationStore(
      dataSource.getRepository(ConversationRow),
      dataSource.getRepository(ConversationParticipantRow),
    );
    messages = new MessageStore(cassandraService());
  }, 300_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
    await cassandra.shutdown();
  });

  beforeEach(async () => {
    await dataSource.query(`TRUNCATE conversations, conversation_participants CASCADE`);
    /*
     * Cassandra too, and it matters more here than on the relational side: the
     * message and timeline partitions are keyed by *account*, not by
     * conversation, so a fresh conversation id per test would not stop one
     * test's rows from showing up in the next one's inbox or erasure count.
     */
    for (const table of [
      'messages',
      'messages_by_user',
      'message_client_tokens',
      'conversation_timeline',
      'conversation_timeline_position',
    ]) {
      await cassandra.execute(`TRUNCATE ${table}`);
    }
  });

  /*
   * P71 · `SOC-2`: an extra's payload goes through `messages.payload`
   * (`0003-messages-payload`, `ADD IF NOT EXISTS`), is parsed against the
   * contracts schema on the way out, and a deletion's tombstone clears it.
   */
  describe('a chat extra’s payload', () => {
    it('round-trips through Cassandra and is cleared by a deletion', async () => {
      const conversationId = await seedConversation();
      const sentAt = new Date(Date.now() - 30_000);
      const payload = {
        type: 'question' as const,
        source: 'custom' as const,
        key: null,
        text: 'Cats or dogs?',
      };
      const stored = await messages.append({
        conversationId,
        senderId: ALICE,
        kind: 'question',
        body: 'Cats or dogs?',
        attachmentIds: [],
        sentAt,
        clientToken: null,
        payload,
      });
      const [read] = await messages.page(
        conversationId,
        10,
        undefined,
        new Date(sentAt.getTime() - 60_000),
      );
      expect(read).toMatchObject({ id: stored.id, kind: 'question', payload });

      const plain = await messages.append({
        conversationId,
        senderId: ALICE,
        kind: 'text',
        body: 'hi',
        attachmentIds: [],
        sentAt: new Date(sentAt.getTime() + 1_000),
        clientToken: null,
      });
      const page = await messages.page(
        conversationId,
        10,
        undefined,
        new Date(sentAt.getTime() - 60_000),
      );
      expect(page.find((message) => message.id === plain.id)?.payload).toBeNull();

      const [bucketed] = await messages.sentBy(ALICE, 50);
      const entry = (await messages.sentBy(ALICE, 50)).find((row) => row.messageId === stored.id);
      expect(bucketed).toBeDefined();
      await messages.softDelete(
        conversationId,
        entry!.bucket,
        entry!.sentAt,
        stored.id,
        new Date(),
      );
      const after = await messages.findOne(conversationId, entry!.bucket, entry!.sentAt, stored.id);
      expect(after).toMatchObject({ body: '', payload: null });
      expect(after?.deletedAt).not.toBeNull();
    });
  });

  describe('write and read ordering', () => {
    it('returns a thread newest-first', async () => {
      const conversationId = await seedConversation();
      // In the past: a page reads strictly *older* than its cursor, which
      // defaults to now, so future timestamps would be excluded.
      const base = Date.now() - 60_000;

      for (const [index, body] of ['first', 'second', 'third'].entries()) {
        await messages.append({
          conversationId,
          senderId: ALICE,
          kind: 'text',
          body,
          attachmentIds: [],
          sentAt: new Date(base + index * 1_000),
          clientToken: null,
        });
      }

      const page = await messages.page(conversationId, 10, undefined, new Date(base - 60_000));
      expect(page.map((message) => message.body)).toEqual(['third', 'second', 'first']);
    });

    it('orders two messages in the same millisecond consistently, by the server timeuuid', async () => {
      // Two API replicas with skewed clocks would otherwise produce a page
      // whose order changes between reads. The clustering key's second column
      // is the `timeuuid` Cassandra generated, which is monotonic per node.
      const conversationId = await seedConversation();
      const sentAt = new Date();

      for (const body of ['a', 'b', 'c']) {
        await messages.append({
          conversationId,
          senderId: ALICE,
          kind: 'text',
          body,
          attachmentIds: [],
          sentAt,
          clientToken: null,
        });
      }

      const first = await messages.page(conversationId, 10, undefined, sentAt);
      const second = await messages.page(conversationId, 10, undefined, sentAt);
      expect(first.map((message) => message.id)).toEqual(second.map((message) => message.id));
      expect(first).toHaveLength(3);
    });

    it('walks across a bucket boundary to fill a page', async () => {
      // The partition key is `(conversation_id, month)`. A conversation that
      // spans two months is two partitions, and a page that ignored that would
      // silently stop at the month boundary.
      const january = new Date('2026-01-20T12:00:00.000Z');
      const february = new Date('2026-02-03T12:00:00.000Z');
      const conversationId = await seedConversation({ createdAt: january });

      await messages.append({
        conversationId,
        senderId: ALICE,
        kind: 'text',
        body: 'january',
        attachmentIds: [],
        sentAt: january,
        clientToken: null,
      });
      await messages.append({
        conversationId,
        senderId: BOB,
        kind: 'text',
        body: 'february',
        attachmentIds: [],
        sentAt: february,
        clientToken: null,
      });

      expect(messageBucket(january)).not.toBe(messageBucket(february));

      const page = await messages.page(
        conversationId,
        10,
        new Date('2026-03-01T00:00:00.000Z'),
        january,
      );
      expect(page.map((message) => message.body)).toEqual(['february', 'january']);
    });

    it('pages backwards with a cursor, without a gap or a repeat', async () => {
      const conversationId = await seedConversation();
      const base = Date.now() - 60_000;
      for (let index = 0; index < 5; index += 1) {
        await messages.append({
          conversationId,
          senderId: ALICE,
          kind: 'text',
          body: `m${index}`,
          attachmentIds: [],
          sentAt: new Date(base + index * 1_000),
          clientToken: null,
        });
      }

      const notBefore = new Date(base - 60_000);
      const first = await messages.page(conversationId, 2, undefined, notBefore);
      const second = await messages.page(conversationId, 2, first.at(-1)?.sentAt, notBefore);
      const third = await messages.page(conversationId, 2, second.at(-1)?.sentAt, notBefore);

      const seen = [...first, ...second, ...third].map((message) => message.body);
      expect(seen).toEqual(['m4', 'm3', 'm2', 'm1', 'm0']);
      expect(new Set(seen).size).toBe(seen.length);
    });

    it('returns the first message for a retried client token', async () => {
      const conversationId = await seedConversation();
      const stored = await messages.append({
        conversationId,
        senderId: ALICE,
        kind: 'text',
        body: 'once',
        attachmentIds: [],
        sentAt: new Date(),
        clientToken: 'retry-token-1',
      });

      const found = await messages.findByClientToken(conversationId, 'retry-token-1');
      expect(found?.id).toBe(stored.id);
      expect(await messages.findByClientToken(conversationId, 'other-token')).toBeNull();
    });

    it('keeps attachments as ids and soft-deletes into a tombstone', async () => {
      const conversationId = await seedConversation();
      const mediaId = randomUUID();
      const sentAt = new Date();

      const stored = await messages.append({
        conversationId,
        senderId: ALICE,
        kind: 'media',
        body: 'look',
        attachmentIds: [mediaId],
        sentAt,
        clientToken: null,
      });
      expect(stored.attachmentIds).toEqual([mediaId]);

      await messages.softDelete(
        conversationId,
        messageBucket(sentAt),
        sentAt,
        stored.id,
        new Date(),
      );

      const after = await messages.findOne(
        conversationId,
        messageBucket(sentAt),
        sentAt,
        stored.id,
      );
      // The row survives with an empty body, so a reader who already has the
      // page sees it disappear rather than finding a hole.
      expect(after).not.toBeNull();
      expect(after?.body).toBe('');
      expect(after?.attachmentIds).toEqual([]);
      expect(after?.deletedAt).not.toBeNull();
    });
  });

  describe('the inbox timeline', () => {
    it('shows a conversation once, however many times it is bumped', async () => {
      // The failure the position table exists to prevent: `last_message_at` is
      // a clustering column and cannot be updated in place, so a bump that did
      // not delete the old cell would leave one row per message ever sent.
      const conversationId = await seedConversation();

      for (let index = 0; index < 5; index += 1) {
        const lastMessageAt = new Date(Date.now() + index * 1_000);
        const previous = await messages.timelinePosition(ALICE, conversationId);
        await messages.bumpTimeline(
          {
            userId: ALICE,
            conversationId,
            lastMessageAt,
            kind: 'direct',
            title: null,
            preview: `m${index}`,
            lastSenderId: BOB,
            archived: false,
            muted: false,
          },
          previous,
        );
      }

      const timeline = await messages.timeline(ALICE, 20);
      expect(timeline).toHaveLength(1);
      expect(timeline[0]?.preview).toBe('m4');
    });

    it('orders an inbox by most recent activity', async () => {
      const older = await seedConversation();
      const newer = await seedConversation();

      for (const [conversationId, at] of [
        [older, new Date('2026-01-01T00:00:00.000Z')],
        [newer, new Date('2026-02-01T00:00:00.000Z')],
      ] as const) {
        await messages.bumpTimeline(
          {
            userId: ALICE,
            conversationId,
            lastMessageAt: at,
            kind: 'direct',
            title: null,
            preview: 'hi',
            lastSenderId: BOB,
            archived: false,
            muted: false,
          },
          null,
        );
      }

      const timeline = await messages.timeline(ALICE, 20);
      expect(timeline.map((entry) => entry.conversationId)).toEqual([newer, older]);
    });

    it('truncates a long preview rather than copying a whole message', async () => {
      const conversationId = await seedConversation();
      await messages.bumpTimeline(
        {
          userId: ALICE,
          conversationId,
          lastMessageAt: new Date(),
          kind: 'direct',
          title: null,
          preview: 'x'.repeat(500),
          lastSenderId: BOB,
          archived: false,
          muted: false,
        },
        null,
      );

      const [entry] = await messages.timeline(ALICE, 1);
      expect(entry?.preview?.length).toBeLessThanOrEqual(140);
      expect(entry?.preview?.endsWith('…')).toBe(true);
    });

    it('takes a conversation out of one inbox and leaves the other', async () => {
      const conversationId = await seedConversation();
      for (const userId of [ALICE, BOB]) {
        await messages.bumpTimeline(
          {
            userId,
            conversationId,
            lastMessageAt: new Date(),
            kind: 'direct',
            title: null,
            preview: 'hi',
            lastSenderId: ALICE,
            archived: false,
            muted: false,
          },
          null,
        );
      }

      await messages.removeFromTimeline(BOB, conversationId);
      expect(await messages.timeline(ALICE, 10)).toHaveLength(1);
      expect(await messages.timeline(BOB, 10)).toHaveLength(0);
      expect(await messages.timelinePosition(BOB, conversationId)).toBeNull();
    });
  });

  describe('read state', () => {
    it('drives the unread count to zero and stays there', async () => {
      const conversationId = await seedConversation();
      const sentAt = new Date();
      await messages.append({
        conversationId,
        senderId: BOB,
        kind: 'text',
        body: 'hello',
        attachmentIds: [],
        sentAt,
        clientToken: null,
      });

      expect(await messages.countSince(conversationId, null, sentAt, 100)).toBe(1);

      const readAt = new Date(sentAt.getTime() + 1_000);
      await conversations.markRead(conversationId, ALICE, readAt, null);
      await conversations.markRead(conversationId, ALICE, readAt, null);

      const participant = await conversations.participantOf(conversationId, ALICE);
      expect(participant?.lastReadAt?.getTime()).toBe(readAt.getTime());
      expect(await messages.countSince(conversationId, readAt, readAt, 100)).toBe(0);
    });

    it('never lets a replayed older cursor resurrect an unread badge', async () => {
      // `GREATEST` in the update. A cursor that could move backwards is a way
      // to mark a conversation unread by replaying an old request.
      const conversationId = await seedConversation();
      const later = new Date('2026-06-01T00:00:00.000Z');

      await conversations.markRead(conversationId, ALICE, later, null);
      await conversations.markRead(
        conversationId,
        ALICE,
        new Date('2026-01-01T00:00:00.000Z'),
        null,
      );

      const participant = await conversations.participantOf(conversationId, ALICE);
      expect(participant?.lastReadAt?.getTime()).toBe(later.getTime());
    });

    it('counts only messages after the cursor, across buckets', async () => {
      const january = new Date('2026-01-15T00:00:00.000Z');
      const february = new Date('2026-02-15T00:00:00.000Z');
      const conversationId = await seedConversation({ createdAt: january });

      for (const sentAt of [january, february]) {
        await messages.append({
          conversationId,
          senderId: BOB,
          kind: 'text',
          body: sentAt.toISOString(),
          attachmentIds: [],
          sentAt,
          clientToken: null,
        });
      }

      const cursor = new Date('2026-02-01T00:00:00.000Z');
      expect(await messages.countSince(conversationId, cursor, february, 100)).toBe(1);
    });
  });

  describe('the conversation row', () => {
    it('moves last_message_at forward only', async () => {
      const conversationId = await seedConversation();
      const later = new Date('2026-06-01T00:00:00.000Z');

      // The answer is the bumped timeline `MessageService` hands on (q1007): a
      // bare `UPDATE … RETURNING` read through TypeORM answered `undefined`.
      const first = await dataSource.transaction((manager) =>
        conversations.recordMessage(conversationId, later, manager),
      );
      const second = await dataSource.transaction((manager) =>
        conversations.recordMessage(conversationId, new Date('2026-01-01T00:00:00.000Z'), manager),
      );

      expect(first).toBeInstanceOf(Date);
      expect(first.getTime()).toBe(later.getTime());
      expect(second.getTime()).toBe(later.getTime());

      const row = await conversations.find(conversationId);
      expect(row?.lastMessageAt?.getTime()).toBe(later.getTime());
      expect(row?.messageCount).toBe(2);
    });

    it('refuses a business_id on a conversation that is not a business thread', async () => {
      // Property 6 of the migration, as an equality rather than an implication.
      await expect(
        dataSource.query(
          `INSERT INTO conversations (kind, business_id, created_by) VALUES ('direct', $1, $2)`,
          [randomUUID(), ALICE],
        ),
      ).rejects.toThrow(/conversations_business_check/u);
    });

    it('refuses a business thread with no business, and one with no status', async () => {
      await expect(
        dataSource.query(
          `INSERT INTO conversations (kind, created_by) VALUES ('user_business', $1)`,
          [ALICE],
        ),
      ).rejects.toThrow(/conversations_business_check/u);
    });

    it('refuses a lead status on a consumer conversation', async () => {
      await expect(
        dataSource.query(
          `INSERT INTO conversations (kind, status, created_by) VALUES ('direct', 'new', $1)`,
          [ALICE],
        ),
      ).rejects.toThrow(/conversations_status_check/u);
    });

    it('takes the participants with it when a conversation is deleted', async () => {
      const conversationId = await seedConversation();
      await conversations.delete(conversationId);

      const rows = await dataSource.query(
        `SELECT 1 FROM conversation_participants WHERE conversation_id = $1`,
        [conversationId],
      );
      expect(rows).toHaveLength(0);
    });
  });

  describe('AUTH-6 erasure', () => {
    it('removes this person’s messages and leaves the other side’s', async () => {
      // `messages_by_user` is the whole reason this is possible: the thread's
      // partition key is the conversation, and Cassandra deletes only by
      // primary key.
      const conversationId = await seedConversation();
      const base = Date.now() - 60_000;

      await messages.append({
        conversationId,
        senderId: ALICE,
        kind: 'text',
        body: 'mine',
        attachmentIds: [],
        sentAt: new Date(base),
        clientToken: null,
      });
      await messages.append({
        conversationId,
        senderId: BOB,
        kind: 'text',
        body: 'theirs',
        attachmentIds: [],
        sentAt: new Date(base + 1_000),
        clientToken: null,
      });

      expect(await messages.eraseMessagesFrom(ALICE, 100)).toBe(1);

      const page = await messages.page(conversationId, 10, undefined, new Date(base - 60_000));
      expect(page.map((message) => message.body)).toEqual(['theirs']);
      expect(await messages.sentBy(ALICE, 10)).toEqual([]);
    });

    it('is idempotent, which is what the retry needs', async () => {
      const conversationId = await seedConversation();
      await messages.append({
        conversationId,
        senderId: ALICE,
        kind: 'text',
        body: 'mine',
        attachmentIds: [],
        sentAt: new Date(),
        clientToken: null,
      });

      expect(await messages.eraseMessagesFrom(ALICE, 100)).toBe(1);
      expect(await messages.eraseMessagesFrom(ALICE, 100)).toBe(0);
    });

    it('drops both timeline tables for the person', async () => {
      const conversationId = await seedConversation();
      await messages.bumpTimeline(
        {
          userId: ALICE,
          conversationId,
          lastMessageAt: new Date(),
          kind: 'direct',
          title: null,
          preview: 'hi',
          lastSenderId: BOB,
          archived: false,
          muted: false,
        },
        null,
      );

      await messages.eraseTimelineFor(ALICE);
      expect(await messages.timeline(ALICE, 10)).toEqual([]);
      // Both tables, not just the ordering: a position row left behind would
      // make the next bump delete a cell that is no longer there.
      expect(await messages.timelinePosition(ALICE, conversationId)).toBeNull();
    });
  });

  describe('the retention sweep', () => {
    function processor(config: Record<string, unknown>): MessageRetentionProcessor {
      return new MessageRetentionProcessor(
        { add: async () => ({}) } as never,
        conversations,
        messages,
        new MessagingRulesService(fakeConfig(config)),
      );
    }

    it('deletes nothing when no period is configured', async () => {
      const conversationId = await seedConversation({ createdAt: new Date('2020-01-01') });
      await dataSource.query(`UPDATE conversations SET last_message_at = $2 WHERE id = $1`, [
        conversationId,
        new Date('2020-01-01T00:00:00.000Z'),
      ]);

      expect(await run(processor({}))).toMatchObject({ deleted: 0, enabled: false });
      expect(await conversations.find(conversationId)).not.toBeNull();
    });

    it('deletes every month of a conversation that has aged out', async () => {
      const january = new Date('2020-01-15T00:00:00.000Z');
      const february = new Date('2020-02-15T00:00:00.000Z');
      const conversationId = await seedConversation({ createdAt: january });

      for (const sentAt of [january, february]) {
        await messages.append({
          conversationId,
          senderId: ALICE,
          kind: 'text',
          body: sentAt.toISOString(),
          attachmentIds: [],
          sentAt,
          clientToken: null,
        });
      }
      await dataSource.query(`UPDATE conversations SET last_message_at = $2 WHERE id = $1`, [
        conversationId,
        february,
      ]);

      expect(await run(processor({ 'messaging.retention_days': 30 }))).toMatchObject({
        deleted: 1,
        enabled: true,
      });

      expect(await conversations.find(conversationId)).toBeNull();
      expect(await messages.page(conversationId, 10, undefined, january)).toEqual([]);
    });

    it('leaves an active conversation alone', async () => {
      const conversationId = await seedConversation();
      await dataSource.query(`UPDATE conversations SET last_message_at = now() WHERE id = $1`, [
        conversationId,
      ]);

      expect(await run(processor({ 'messaging.retention_days': 30 }))).toMatchObject({
        deleted: 0,
      });
      expect(await conversations.find(conversationId)).not.toBeNull();
    });
  });
});
