/**
 * The Talk forum against a real PostgreSQL (`SOC-4`; P88b · TASK-088b; ADR-113).
 *
 * Everything here is something `forum-fakes.ts` cannot prove:
 *
 * 1. **The migration's own CHECKs**, each constructed in the state it refuses
 *    (the P57 rule) rather than trusted to a seeded row.
 * 2. **The lifecycle through the real SQL** — `ForumService` over the real
 *    `ForumStore`, with only geo, taxonomy, the flag, names, blocks and trust
 *    faked: the board's "published, or a tombstone with replies" predicate,
 *    the category scope as an `IN`, the recount, the tombstone-or-delete
 *    decision and the cascade that takes a withdrawn thread's replies.
 * 3. **The `UPDATE … RETURNING` inside a CTE** that a removal is, and that it
 *    matches once — a bare one would hand back `[rows, affected]` (P50).
 * 4. **Concurrent replies counted under the thread's row lock**: the recount is
 *    a subquery, and without the lock two transactions can each count before
 *    the other's reply is visible.
 * 5. **Erasure**, which rewrites three columns in one statement so no moment
 *    exists in which a published row has no author.
 */

import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateTalkForum1789007800000 } from '../../src/migrations/1789007800000-CreateTalkForum.js';
import { ForumService } from '../../src/modules/social/forum/forum.service.js';
import { ForumStore } from '../../src/modules/social/forum/forum.store.js';
import {
  AUTHOR,
  BLOCKED,
  CITY,
  FOOD,
  ITALIAN,
  MODERATOR,
  NIGHTLIFE,
  READER,
  fakeCategories,
  fakeConfig,
  fakeGraph,
  fakeLocations,
  fakeNames,
  fakeTrust,
} from '../modules/social/support/forum-fakes.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 12,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const principal = (id: string) => ({ id }) as never;

function post(title = 'Where is the best carbonara?', categoryId = ITALIAN) {
  return { cityId: CITY, categoryId, title, body: 'Somewhere near the river.' };
}

describe('the Talk forum against a real PostgreSQL', () => {
  let dataSource: DataSource;
  let store: ForumStore;
  let service: ForumService;
  let trust: ReturnType<typeof fakeTrust>;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');

    const runner = dataSource.createQueryRunner();
    try {
      // No foreign key leaves the forum's two tables, so it needs no other migration.
      await new CreateTalkForum1789007800000().up(runner);
    } finally {
      await runner.release();
    }

    store = new ForumStore(dataSource);
    trust = fakeTrust();
    service = new ForumService(
      store,
      fakeConfig() as never,
      { isOn: async () => true } as never,
      fakeLocations() as never,
      fakeCategories() as never,
      fakeNames() as never,
      fakeGraph() as never,
      trust as never,
    );
  }, 180_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE forum_threads CASCADE');
  });

  /* ----------------------------------------------------- the constraints */

  describe('the CHECKs the migration writes', () => {
    const insert = async (columns: Record<string, unknown>) => {
      const row = {
        location_id: CITY,
        category_id: ITALIAN,
        author_id: AUTHOR,
        title: 'A title',
        body: 'A body',
        status: 'published',
        ...columns,
      };
      const names = Object.keys(row);
      return dataSource.query(
        `INSERT INTO forum_threads (${names.join(', ')})
         VALUES (${names.map((_, index) => `$${String(index + 1)}`).join(', ')})`,
        Object.values(row),
      );
    };

    it('refuses a published thread with no title, or no body', async () => {
      await expect(insert({ title: null })).rejects.toThrow(/forum_threads_tombstone_check/u);
      await expect(insert({ body: null })).rejects.toThrow(/forum_threads_tombstone_check/u);
    });

    it('refuses a tombstone that kept its title or its words', async () => {
      await expect(insert({ status: 'deleted', body: null })).rejects.toThrow(
        /forum_threads_untitled_tombstone_check/u,
      );
      await expect(insert({ status: 'deleted', title: null })).rejects.toThrow(
        /forum_threads_untitled_tombstone_check/u,
      );
    });

    it('refuses a removal with no reason, and a reason with no removal', async () => {
      await expect(insert({ status: 'removed', title: null, body: null })).rejects.toThrow(
        /forum_threads_removal_check/u,
      );
      await expect(insert({ removal_reason: 'spam' })).rejects.toThrow(
        /forum_threads_removal_check/u,
      );
    });

    it('refuses a lock that names a moderator and no time, a negative count, a stray status', async () => {
      await expect(insert({ locked_by: MODERATOR })).rejects.toThrow(/forum_threads_lock_check/u);
      await expect(insert({ reply_count: -1 })).rejects.toThrow(/forum_threads_reply_count_check/u);
      await expect(insert({ status: 'hidden' })).rejects.toThrow(/forum_threads_status_check/u);
    });

    it('refuses a reply tombstone that kept its words, and a reply to nothing', async () => {
      await insert({});
      const [{ id }] = (await dataSource.query('SELECT id FROM forum_threads LIMIT 1')) as [
        { id: string },
      ];
      await expect(
        dataSource.query(
          `INSERT INTO forum_replies (thread_id, author_id, body, status) VALUES ($1, $2, 'x', 'deleted')`,
          [id, READER],
        ),
      ).rejects.toThrow(/forum_replies_tombstone_check/u);
      await expect(
        dataSource.query(
          `INSERT INTO forum_replies (thread_id, author_id, body) VALUES (gen_random_uuid(), $1, 'x')`,
          [READER],
        ),
      ).rejects.toThrow(/forum_replies_thread_id_fkey/u);
    });
  });

  /* ------------------------------------------------------- the lifecycle */

  describe('a thread’s lifecycle through the real SQL', () => {
    it('lists, counts, tombstones and drops a thread exactly as the service decides', async () => {
      const thread = await service.create(principal(AUTHOR), post());
      const quiet = await service.create(principal(AUTHOR), post('Nobody answers this'));
      await service.reply(principal(READER), thread.id, 'The place on Elm Street.');
      const second = await service.reply(principal(MODERATOR), thread.id, 'Seconded.');

      // most_replies, and the category scope as an IN over Food's subtree.
      const board = await service.board(null, { categoryId: FOOD, sort: 'most_replies' });
      expect(board.items.map((item) => [item.id, item.replyCount])).toEqual([
        [thread.id, 2],
        [quiet.id, 0],
      ]);
      expect((await service.board(null, { categoryId: NIGHTLIFE })).total).toBe(0);

      // Withdrawn with replies: a tombstone that stays listed.
      await service.delete(principal(AUTHOR), thread.id);
      const [row] = (await dataSource.query(
        'SELECT status, title, body, reply_count FROM forum_threads WHERE id = $1',
        [thread.id],
      )) as [{ status: string; title: null; body: null; reply_count: number }];
      expect(row).toEqual({ status: 'deleted', title: null, body: null, reply_count: 2 });

      // Withdrawn with none: gone.
      await service.delete(principal(AUTHOR), quiet.id);
      expect((await service.board(null, {})).items.map((item) => item.id)).toEqual([thread.id]);

      // A moderator removes one reply; the count follows, the tombstone stays in place.
      expect(await service.applyRemoval('reply', second.id, MODERATOR, 'Off topic')).toBe(true);
      expect(await service.applyRemoval('reply', second.id, MODERATOR, 'Off topic')).toBe(false);
      expect((await service.get(null, thread.id)).replyCount).toBe(1);
      expect((await service.replies(null, thread.id, {})).items.map((item) => item.status)).toEqual(
        ['published', 'removed'],
      );

      // The last published reply withdrawn: the tombstone leaves the board.
      const first = (await service.replies(null, thread.id, {})).items[0];
      await service.deleteReply(principal(READER), first?.id ?? '');
      expect((await service.board(null, {})).total).toBe(0);
    });

    it('takes a withdrawn thread’s rows with it when nobody answered, by cascade', async () => {
      const thread = await service.create(principal(AUTHOR), post());
      const reply = await service.reply(principal(READER), thread.id, 'One');
      await service.deleteReply(principal(READER), reply.id);
      await service.delete(principal(AUTHOR), thread.id);
      const [{ count }] = (await dataSource.query(
        'SELECT count(*)::int AS count FROM forum_replies',
      )) as [{ count: number }];
      expect(count).toBe(0);
    });

    it('hides a blocked author’s threads from the board query itself', async () => {
      await service.create(principal(BLOCKED), post('From the blocked account'));
      const open = await service.create(principal(AUTHOR), post('Open'));
      const board = await service.board(principal(READER), {});
      expect(board.items.map((item) => item.id)).toEqual([open.id]);
      expect(board.total).toBe(1);
    });

    it('removes a thread through the CTE once, and keeps its replies', async () => {
      const thread = await service.create(principal(AUTHOR), post());
      await service.reply(principal(READER), thread.id, 'Still here.');

      const removed = await dataSource.transaction(async (manager) =>
        store.markRemoved('thread', thread.id, MODERATOR, 'Hate speech', manager),
      );
      expect(removed).toEqual({ threadId: thread.id });
      const again = await dataSource.transaction(async (manager) =>
        store.markRemoved('thread', thread.id, MODERATOR, 'Hate speech', manager),
      );
      expect(again).toBeNull();
      expect((await service.replies(null, thread.id, {})).total).toBe(1);
    });

    it('counts the day’s posts and names the oldest, as a Date', async () => {
      await service.create(principal(AUTHOR), post('One'));
      await service.create(principal(AUTHOR), post('Two'));
      const since = new Date(Date.now() - 86_400_000);
      const written = await store.writtenSince('thread', AUTHOR, since);
      expect(written.written).toBe(2);
      expect(written.oldest).toBeInstanceOf(Date);
      expect(await store.writtenSince('reply', AUTHOR, since)).toEqual({
        written: 0,
        oldest: null,
      });
    });
  });

  /* ------------------------------------------------------ concurrency */

  it('counts every one of ten concurrent replies, because each recounts under the thread lock', async () => {
    const thread = await service.create(principal(AUTHOR), post());
    const repliers = Array.from(
      { length: 10 },
      (_, index) => `dddddddd-0000-4000-8000-${String(index).padStart(12, '0')}`,
    );
    await Promise.all(
      repliers.map(async (id) => service.reply(principal(id), thread.id, `Reply from ${id}`)),
    );
    const [row] = (await dataSource.query(
      `SELECT reply_count,
              (SELECT count(*)::int FROM forum_replies WHERE thread_id = $1) AS actual
         FROM forum_threads WHERE id = $1`,
      [thread.id],
    )) as [{ reply_count: number; actual: number }];
    expect(row).toEqual({ reply_count: 10, actual: 10 });
  });

  /* ------------------------------------------------------------ AUTH-6 */

  it('erases a person’s words and keeps the threads, recounted', async () => {
    const thread = await service.create(principal(AUTHOR), post());
    await service.reply(principal(READER), thread.id, 'Mine.');
    const theirs = await service.create(principal(READER), post('By the reader'));
    await service.setLocked(theirs.id, READER, true);

    const outcome = await dataSource.transaction(async (manager) => {
      const erased = await store.eraseAuthor(READER, manager);
      for (const id of erased.touched) {
        // oxlint-disable-next-line no-await-in-loop -- one transaction, one connection.
        await store.recountThread(id, manager);
      }
      return { erased, forgotten: await store.forgetModerator(READER, manager) };
    });
    expect(outcome.erased).toMatchObject({ threads: 1, replies: 1 });
    expect(outcome.forgotten).toBe(1);

    const rows = (await dataSource.query(
      `SELECT id, author_id, status, title, body, reply_count, locked_by, locked_at IS NOT NULL AS locked
         FROM forum_threads ORDER BY created_at`,
    )) as {
      id: string;
      author_id: string | null;
      status: string;
      reply_count: number;
      locked_by: string | null;
      locked: boolean;
    }[];
    expect(rows).toEqual([
      expect.objectContaining({
        id: thread.id,
        author_id: AUTHOR,
        status: 'published',
        reply_count: 0,
      }),
      expect.objectContaining({
        id: theirs.id,
        author_id: null,
        status: 'deleted',
        title: null,
        body: null,
        locked_by: null,
        locked: true,
      }),
    ]);
  });

  it('counts published threads per category and city for the taxonomy read', async () => {
    await service.create(principal(AUTHOR), post('One'));
    await service.create(principal(AUTHOR), post('Two'));
    const withdrawn = await service.create(principal(AUTHOR), post('Three', NIGHTLIFE));
    await service.reply(principal(READER), withdrawn.id, 'Keep it listed');
    await service.delete(principal(AUTHOR), withdrawn.id);

    const counts = await store.taxonomyCounts();
    expect(counts.categories).toEqual([
      { id: ITALIAN, threads: 2 },
      { id: NIGHTLIFE, threads: 0 },
    ]);
    expect(counts.cities).toEqual([{ id: CITY, threads: 2 }]);
    expect(trust.file).not.toHaveBeenCalled();
  });
});
