/* oxlint-disable no-await-in-loop -- one transaction manager is one connection */
/**
 * Product comments against a real PostgreSQL (TASK-132 · `HOME-9`): the
 * migration's invariants, the store's recounts (the CTE-wrapped `UPDATE …
 * RETURNING`), blocked-author filtering, erasure and the migration's `down`.
 *
 * The tables reference nothing outside themselves (`product_id` names another
 * module's row with no foreign key), so the suite applies exactly one
 * migration on an empty schema.
 */

import { DataSource, QueryFailedError } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateProductComments1789012200000 } from '../../src/migrations/1789012200000-CreateProductComments.js';
import { ProductCommentStore } from '../../src/modules/content/product-comments/product-comment.store.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const PRODUCT = 'aaaaaaaa-0000-4000-8000-0000000000a1';
const OTHER_PRODUCT = 'aaaaaaaa-0000-4000-8000-0000000000a2';
const ALICE = 'bbbbbbbb-0000-4000-8000-0000000000b1';
const BOB = 'bbbbbbbb-0000-4000-8000-0000000000b2';

async function sqlState(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
    return '';
  } catch (error) {
    if (error instanceof QueryFailedError)
      return (error.driverError as { code?: string }).code ?? '';
    throw error;
  }
}

describe('product comments store and migration (TASK-132)', () => {
  let dataSource: DataSource;
  let store: ProductCommentStore;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    const runner = dataSource.createQueryRunner();
    try {
      await new CreateProductComments1789012200000().up(runner);
    } finally {
      await runner.release();
    }
  }, 120_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE product_comments, product_comment_likes CASCADE');
    store = new ProductCommentStore(dataSource);
  });

  const top = async (authorId: string, body: string, productId = PRODUCT) =>
    store.transaction(async (manager) =>
      store.insert(
        { productId, parentId: null, rootId: null, depth: 0, authorId, byOwner: false, body },
        manager,
      ),
    );

  const reply = async (
    parent: { id: string; rootId: string | null; depth: number },
    authorId: string,
  ) =>
    store.transaction(async (manager) => {
      const row = await store.insert(
        {
          productId: PRODUCT,
          parentId: parent.id,
          rootId: parent.rootId ?? parent.id,
          depth: parent.depth + 1,
          authorId,
          byOwner: true,
          body: 'reply',
        },
        manager,
      );
      await store.recountReplies(parent.id, manager);
      return row;
    });

  it('stores a thread and recounts replies from published children only', async () => {
    const parent = await top(ALICE, 'Is it vegan?');
    const child = await reply(parent, BOB);
    expect((await store.findById(parent.id))?.replyCount).toBe(1);
    expect(child).toMatchObject({ depth: 1, rootId: parent.id, byOwner: true });

    await store.transaction(async (manager) => {
      await store.update(child.id, { status: 'deleted', body: null }, manager);
      await store.recountReplies(parent.id, manager);
    });
    expect((await store.findById(parent.id))?.replyCount).toBe(0);
    expect(await store.transaction(async (m) => store.hasReplies(parent.id, m))).toBe(true);
  });

  it('counts a like once and returns the count through the CTE', async () => {
    const row = await top(ALICE, 'a');
    const counts = await store.transaction(async (manager) => {
      const first = await store.like(row.id, BOB, manager);
      const again = await store.like(row.id, BOB, manager);
      const count = await store.recountLikes(row.id, manager);
      return { first, again, count };
    });
    expect(counts).toEqual({ first: true, again: false, count: 1 });
    expect(await store.likedAmong(BOB, [row.id])).toEqual(new Set([row.id]));
  });

  it('pages a product’s top level, newest first, without other products or replies', async () => {
    const first = await top(ALICE, 'first');
    await top(BOB, 'second');
    await top(ALICE, 'elsewhere', OTHER_PRODUCT);
    await reply(first, BOB);
    const page = await store.topLevel(PRODUCT, {
      sort: 'oldest',
      limit: 10,
      offset: 0,
      hiddenAuthors: [],
    });
    expect(page.rows.map((row) => row.body)).toEqual(['first', 'second']);
    expect(page.total).toBe(2);

    const hidden = await store.topLevel(PRODUCT, {
      sort: 'newest',
      limit: 10,
      offset: 0,
      hiddenAuthors: [BOB],
    });
    expect(hidden.rows.map((row) => row.body)).toEqual(['first']);
  });

  it('refuses a published row without words, a tombstone with words, and a removal without a reason', async () => {
    const insert = (status: string, body: string | null, reason: string | null = null) =>
      sqlState(async () =>
        dataSource.query(
          `INSERT INTO product_comments (product_id, author_id, body, status, removal_reason)
           VALUES ($1, $2, $3, $4, $5)`,
          [PRODUCT, ALICE, body, status, reason],
        ),
      );
    expect(await insert('published', null)).toBe('23514');
    expect(await insert('deleted', 'words')).toBe('23514');
    expect(await insert('removed', null)).toBe('23514');
    expect(await insert('hidden', 'x')).toBe('23514');
    expect(await insert('removed', null, 'spam')).toBe('');
  });

  it('refuses a malformed thread', async () => {
    const parent = await top(ALICE, 'a');
    const state = await sqlState(async () =>
      dataSource.query(
        `INSERT INTO product_comments (product_id, parent_id, root_id, depth, author_id, body)
         VALUES ($1, $2, NULL, 1, $3, 'x')`,
        [PRODUCT, parent.id, BOB],
      ),
    );
    expect(state).toBe('23514');
  });

  it('erasure anonymises authored rows into tombstones and deletes likes', async () => {
    const mine = await top(ALICE, 'mine');
    const theirs = await top(BOB, 'theirs');
    const outcome = await store.transaction(async (manager) => {
      await store.like(theirs.id, ALICE, manager);
      const liked = await store.deleteLikesBy(ALICE, manager);
      for (const id of liked) await store.recountLikes(id, manager);
      return store.anonymiseAuthor(ALICE, manager);
    });
    expect(outcome.changed).toBe(1);
    expect(await store.findById(mine.id)).toMatchObject({
      authorId: null,
      body: null,
      status: 'deleted',
    });
    expect((await store.findById(theirs.id))?.likeCount).toBe(0);
    expect(await store.likesBy(ALICE)).toEqual([]);
  });

  it('cascades a hard delete to replies and likes, and down() drops both tables', async () => {
    const parent = await top(ALICE, 'a');
    const child = await reply(parent, BOB);
    await store.transaction(async (manager) => {
      await store.like(child.id, ALICE, manager);
      await store.delete(parent.id, manager);
    });
    expect(await store.findById(child.id)).toBeUndefined();
    expect(await store.likesBy(ALICE)).toEqual([]);

    const runner = dataSource.createQueryRunner();
    try {
      await new CreateProductComments1789012200000().down(runner);
      const left: { count: number }[] = await dataSource.query(
        `SELECT count(*)::int AS count FROM information_schema.tables
          WHERE table_name IN ('product_comments', 'product_comment_likes')`,
      );
      expect(left[0]?.count).toBe(0);
      await new CreateProductComments1789012200000().up(runner);
    } finally {
      await runner.release();
    }
  });
});
