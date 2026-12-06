/**
 * `YelpCategoryTree` against PostgreSQL — TASK-273 (`TAX-1`, PRD §12 q1490).
 *
 * After a full migration both trees hold every root and kind the migration
 * names (Bowling Alleys under the sports root in the product tree, which is
 * what was missing); running `up()` again adds nothing; `down()` refuses while a
 * submission names one of its kinds, and otherwise removes what it added and
 * keeps every slug JEIGER had before.
 */

import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import {
  YELP_CATEGORY_TREE,
  YelpCategoryTree1789017500000,
} from '../../src/migrations/1789017500000-YelpCategoryTree.js';
import { applyFullSchema } from './support/full-schema.js';

describe('YelpCategoryTree', () => {
  let dataSource: DataSource;
  const migration = new YelpCategoryTree1789017500000();

  /** In a transaction, as `migrationsTransactionMode: 'each'` runs it. */
  async function run(direction: 'up' | 'down'): Promise<void> {
    const runner = dataSource.createQueryRunner();
    await runner.startTransaction();
    try {
      await migration[direction](runner);
      await runner.commitTransaction();
    } catch (error) {
      await runner.rollbackTransaction();
      throw error;
    } finally {
      await runner.release();
    }
  }

  /** Every active `root` and `root/kind` path of one tree. */
  async function paths(kind: 'product' | 'business'): Promise<Set<string>> {
    const rows = (await dataSource.query(
      `SELECT CASE WHEN parent.id IS NULL THEN c.slug ELSE parent.slug || '/' || c.slug END AS path
         FROM categories c
         LEFT JOIN categories parent ON parent.id = c.parent_id
        WHERE c.kind = $1 AND c.status = 'active'`,
      [kind],
    )) as { path: string }[];
    return new Set(rows.map((row) => row.path));
  }

  const NAMED = YELP_CATEGORY_TREE.flatMap((root) =>
    [root.slug].concat(root.kinds.map(([slug]) => `${root.slug}/${slug}`)),
  );

  async function total(): Promise<number> {
    const [row] = (await dataSource.query(`SELECT count(*)::int AS n FROM categories`)) as [
      { n: number },
    ];
    return row.n;
  }

  beforeAll(async () => {
    await applyFullSchema();
    dataSource = new DataSource(
      dataSourceOptionsFrom({
        DATABASE_URL: process.env['DATABASE_URL'] ?? '',
        DATABASE_POOL_MAX: 2,
        OTEL_SERVICE_NAME: 'jeiger-api-integration',
      }),
    );
    await dataSource.initialize();
  }, 240_000);

  afterAll(async () => {
    await dataSource.destroy();
  });

  it('files every root and kind in both trees, bowling under sports', async () => {
    const trees = await Promise.all([paths('product'), paths('business')]);
    for (const found of trees) {
      expect(NAMED.filter((path) => !found.has(path))).toEqual([]);
      expect(found.has('sports-recreation/bowling-alleys')).toBe(true);
    }
    const [bowling] = (await dataSource.query(
      `SELECT c.name FROM categories c JOIN categories p ON p.id = c.parent_id
        WHERE c.kind = 'product' AND p.slug = 'sports-recreation' AND c.slug = 'bowling-alleys'`,
    )) as [{ name: string }];
    expect(bowling.name).toBe('Bowling Alleys');
  });

  it('is idempotent', async () => {
    const before = await total();
    await run('up');
    expect(await total()).toBe(before);
  });

  it('refuses to come down while a submission names a kind it added, then keeps the old slugs', async () => {
    const [escape] = (await dataSource.query(
      `SELECT c.id FROM categories c JOIN categories p ON p.id = c.parent_id
        WHERE c.kind = 'business' AND p.slug = 'sports-recreation' AND c.slug = 'escapegames'`,
    )) as [{ id: string }];
    const [submission] = (await dataSource.query(
      `INSERT INTO business_submissions (kind, status, payload_json)
       VALUES ('add', 'pending', $1::jsonb) RETURNING id`,
      [JSON.stringify({ kind: 'add', name: 'Held', categoryIds: [escape.id] })],
    )) as [{ id: string }];

    const before = await total();
    await expect(run('down')).rejects.toThrow(/in use/u);
    expect(await total()).toBe(before);

    await dataSource.query(`DELETE FROM business_submissions WHERE id = $1`, [submission.id]);
    await run('down');
    const after = await Promise.all([paths('product'), paths('business')]);
    for (const found of after) {
      expect(found.has('sports-recreation/escapegames')).toBe(false);
      expect(found.has('restaurants')).toBe(false);
      expect(found.has('sports-recreation')).toBe(true);
    }
    // A slug JEIGER had before stays: the business tree's TASK-243a bowling kind.
    expect((await paths('business')).has('sports-recreation/bowling-alleys')).toBe(true);

    await run('up');
    const found = await paths('product');
    expect(NAMED.filter((path) => !found.has(path))).toEqual([]);
  });
});
