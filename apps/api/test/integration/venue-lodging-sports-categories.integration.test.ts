/**
 * `VenueLodgingSportsCategories` against PostgreSQL — TASK-195b (`TAX-1`,
 * PRD §12 q1308).
 *
 * The owner's eleven categories exist after a full migration, grouped under
 * three roots; running `up()` again adds nothing; `down()` refuses while a
 * submission waiting for review names one of them, and with none in use removes
 * exactly these rows and nothing else.
 */

import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import {
  VENUE_LODGING_SPORTS_CATEGORIES,
  VenueLodgingSportsCategories1789012790000,
} from '../../src/migrations/1789012790000-VenueLodgingSportsCategories.js';
import { YELP_ROOT_RENAMES } from '../../src/migrations/1789017600000-YelpRootNames.js';
import { applyFullSchema } from './support/full-schema.js';

/** A root's name after TASK-273b gave the roots Yelp's group names. */
const rootName = (root: { readonly slug: string; readonly name: string }): string =>
  YELP_ROOT_RENAMES.find((rename) => rename.slug === root.slug)?.to ?? root.name;

describe('VenueLodgingSportsCategories', () => {
  let dataSource: DataSource;
  const migration = new VenueLodgingSportsCategories1789012790000();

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

  /** Every path `up()` writes: the three roots and their kinds. */
  const NAMED: ReadonlySet<string> = new Set(
    VENUE_LODGING_SPORTS_CATEGORIES.flatMap((root): string[] => [
      root.slug,
      ...root.children.map((child) => `${root.slug}/${child.slug}`),
    ]),
  );

  /**
   * `root/child` (or `root`) for every active business category this migration
   * names. A later migration may file its own kinds under these roots
   * (TASK-243a's Golf Courses and Bowling Alleys under the sports root), so the
   * paths are read back by name rather than as everything beneath a root.
   */
  async function tree(): Promise<string[]> {
    const rows = (await dataSource.query(
      `SELECT CASE WHEN parent.id IS NULL THEN c.slug ELSE parent.slug || '/' || c.slug END AS path,
              c.name, c.status
         FROM categories c
         LEFT JOIN categories parent ON parent.id = c.parent_id
        WHERE c.kind = 'business'
          AND coalesce(parent.slug, c.slug) IN ('hotels-lodging', 'events-venues', 'sports-recreation')`,
    )) as { path: string; name: string; status: string }[];
    const ours = rows.filter((row) => NAMED.has(row.path));
    expect(ours.every((row) => row.status === 'active')).toBe(true);
    // Sorted here: a database collation may ignore the `-` and `/` in the paths.
    return ours.map((row) => `${row.path}=${row.name}`).toSorted();
  }

  /**
   * A root `down()` keeps because a later migration's kind still sits under it
   * (`categories_parent_fkey` is `ON DELETE RESTRICT`, and `down()` deletes a
   * root only when nothing is left beneath it).
   */
  async function rootsStillParenting(): Promise<string[]> {
    const rows = (await dataSource.query(
      `SELECT DISTINCT parent.slug
         FROM categories c
         JOIN categories parent ON parent.id = c.parent_id
        WHERE c.kind = 'business' AND parent.parent_id IS NULL
          AND parent.slug = ANY($1::text[])`,
      [VENUE_LODGING_SPORTS_CATEGORIES.map((root) => root.slug)],
    )) as { slug: string }[];
    const slugs = new Set(rows.map((row) => row.slug));
    return VENUE_LODGING_SPORTS_CATEGORIES.filter((root) => slugs.has(root.slug))
      .map((root) => `${root.slug}=${rootName(root)}`)
      .toSorted();
  }

  const EXPECTED = VENUE_LODGING_SPORTS_CATEGORIES.flatMap((root) =>
    [`${root.slug}=${rootName(root)}`].concat(
      root.children.map((child) => `${root.slug}/${child.slug}=${child.name}`),
    ),
  ).toSorted();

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

  it('adds the eleven the owner named, under three roots', async () => {
    expect(EXPECTED).toHaveLength(14);
    expect(await tree()).toEqual(EXPECTED);
    for (const name of [
      'Hotels',
      'Conference Facilities',
      'Event Venues',
      'Banquet Halls',
      'Party Planners',
      'Sports Clubs',
      'Tennis Courts',
      'Recreation Centers',
      'Pickleball Courts',
      'Beach Resorts',
      'Basketball Courts',
    ]) {
      expect(EXPECTED.some((entry) => entry.endsWith(`=${name}`))).toBe(true);
    }
  });

  it('is idempotent', async () => {
    await run('up');
    expect(await tree()).toEqual(EXPECTED);
  });

  it('refuses to come down while a submission names one, then comes down cleanly', async () => {
    const [hotels] = (await dataSource.query(
      `SELECT c.id FROM categories c JOIN categories p ON p.id = c.parent_id
        WHERE p.slug = 'hotels-lodging' AND c.slug = 'hotels'`,
    )) as [{ id: string }];
    const [other] = (await dataSource.query(
      `INSERT INTO categories (kind, parent_id, name, slug, status)
       VALUES ('business', NULL, 'Kept', 'kept-by-195b-test', 'active') RETURNING id`,
    )) as [{ id: string }];
    const [submission] = (await dataSource.query(
      `INSERT INTO business_submissions (kind, status, payload_json)
       VALUES ('add', 'pending', $1::jsonb) RETURNING id`,
      [JSON.stringify({ kind: 'add', name: 'Held', categoryIds: [hotels.id] })],
    )) as [{ id: string }];

    await expect(run('down')).rejects.toThrow(/in use/u);
    expect(await tree()).toEqual(EXPECTED);

    await dataSource.query(`DELETE FROM business_submissions WHERE id = $1`, [submission.id]);
    await run('down');
    // Only a root a later migration's kind still needs remains: all three since
    // TASK-273, whose Yelp kinds sit under them (and TASK-243a's golf and
    // bowling categories under the sports root).
    const kept = await rootsStillParenting();
    expect(kept.map((entry) => entry.split('=')[0])).toEqual([
      'events-venues',
      'hotels-lodging',
      'sports-recreation',
    ]);
    expect(await tree()).toEqual(kept);
    const untouched = (await dataSource.query(`SELECT 1 FROM categories WHERE id = $1`, [
      other.id,
    ])) as unknown[];
    expect(untouched).toHaveLength(1);

    await run('up');
    expect(await tree()).toEqual(EXPECTED);
    await dataSource.query(`DELETE FROM categories WHERE id = $1`, [other.id]);
  });
});
