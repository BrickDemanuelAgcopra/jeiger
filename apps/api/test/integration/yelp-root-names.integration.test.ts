/**
 * `YelpRootNames` against PostgreSQL — TASK-273b (`TAX-1`, PRD §12 q1490).
 *
 * After a full migration the five roots that are Yelp groups carry Yelp's names
 * in both trees; a root an administrator renamed is left alone; `down()` puts
 * back what each tree said.
 */

import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import {
  YELP_ROOT_RENAMES,
  YelpRootNames1789017600000,
} from '../../src/migrations/1789017600000-YelpRootNames.js';
import { applyFullSchema } from './support/full-schema.js';

/** What the five roots are called once renamed, sorted as `names()` reads them. */
const renamed = (): string[] =>
  ['business', 'product'].flatMap((kind) =>
    YELP_ROOT_RENAMES.toSorted((a, b) => a.slug.localeCompare(b.slug)).map(
      (rename) => `${kind}/${rename.slug}=${rename.to}`,
    ),
  );

describe('YelpRootNames', () => {
  let dataSource: DataSource;
  const migration = new YelpRootNames1789017600000();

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

  /** `kind/slug=name` for the five roots. */
  async function names(): Promise<string[]> {
    const rows = (await dataSource.query(
      `SELECT kind || '/' || slug || '=' || name AS entry FROM categories
        WHERE parent_id IS NULL AND slug = ANY($1::text[]) ORDER BY kind, slug`,
      [YELP_ROOT_RENAMES.map((rename) => rename.slug)],
    )) as { entry: string }[];
    return rows.map((row) => row.entry);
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

  it('gives the five roots Yelp’s names in both trees', async () => {
    expect(await names()).toEqual(renamed());
  });

  it('comes down to what each tree said, and goes up again', async () => {
    await run('down');
    const before = await names();
    expect(before).toContain('product/sports-recreation=Sports & Courts');
    expect(before).toContain('business/events-venues=Events & Venues');
    await run('up');
    expect(await names()).toEqual(renamed());
  });

  it('leaves a root an administrator renamed alone', async () => {
    await run('down');
    await dataSource.query(
      `UPDATE categories SET name = 'Our Courts' WHERE parent_id IS NULL
          AND slug = 'sports-recreation' AND kind = 'product'`,
    );
    await run('up');
    expect(await names()).toContain('product/sports-recreation=Our Courts');
    await dataSource.query(
      `UPDATE categories SET name = 'Active Life' WHERE parent_id IS NULL
          AND slug = 'sports-recreation' AND kind = 'product'`,
    );
  });
});
