/**
 * `ConvertVenueStockStatuses` against PostgreSQL — TASK-275b (`BIZ-3`,
 * PRD §12 q1491).
 *
 * A product beneath a booking root (Active Life, Event Planning & Services,
 * Hotels & Travel) that carries a goods status takes the same meaning in the
 * booking words; a product under any other root, and a booking status a
 * business already chose, are untouched; `down` maps every booking status back.
 */

import { randomUUID } from 'node:crypto';

import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { ConvertVenueStockStatuses1789017800000 } from '../../src/migrations/1789017800000-ConvertVenueStockStatuses.js';
import { applyFullSchema } from './support/full-schema.js';

describe('ConvertVenueStockStatuses', () => {
  let dataSource: DataSource;
  let business = '';
  const migration = new ConvertVenueStockStatuses1789017800000();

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

  /** The product kind `slug` under the product root `root`. */
  async function kind(root: string, slug: string): Promise<string> {
    const rows = (await dataSource.query(
      `SELECT c.id FROM categories c JOIN categories r ON r.id = c.parent_id
        WHERE c.kind = 'product' AND r.parent_id IS NULL AND r.slug = $1 AND c.slug = $2`,
      [root, slug],
    )) as { id: string }[];
    const id = rows[0]?.id;
    if (id === undefined) throw new Error(`no product kind ${root}/${slug}`);
    return id;
  }

  async function product(categoryId: string, stock: string): Promise<string> {
    const rows = (await dataSource.query(
      `INSERT INTO products (business_id, slug, name, currency, category_id, stock_status)
       VALUES ($1, $2, $2, 'USD', $3, $4) RETURNING id`,
      [business, `p-${randomUUID().slice(0, 8)}`, categoryId, stock],
    )) as { id: string }[];
    return rows[0]?.id ?? '';
  }

  async function stockOf(id: string): Promise<string> {
    const rows = (await dataSource.query(`SELECT stock_status FROM products WHERE id = $1`, [
      id,
    ])) as { stock_status: string }[];
    return rows[0]?.stock_status ?? '';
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
    const country = randomUUID();
    // A user-assigned ISO code (QM–QZ), never a real country's.
    await dataSource.query(
      `INSERT INTO locations (id, kind, name, slug, code)
       VALUES ($1, 'country', 'Stock Land', $2, 'QS')`,
      [country, `stock-land-${country.slice(0, 8)}`],
    );
    business = randomUUID();
    await dataSource.query(
      `INSERT INTO businesses (id, slug, name, status, location_id)
       VALUES ($1, $2, 'Lanes 275b', 'published', $3)`,
      [business, `lanes-275b-${business.slice(0, 8)}`, country],
    );
  }, 240_000);

  afterAll(async () => {
    await dataSource.query(`DELETE FROM products WHERE business_id = $1`, [business]);
    await dataSource.destroy();
  });

  it('speaks the booking words under a booking root and leaves the rest', async () => {
    const lanes = await kind('sports-recreation', 'bowling-alleys');
    const open = await product(lanes, 'in_stock');
    const full = await product(lanes, 'out_of_stock');
    const soon = await product(lanes, 'preorder');
    const gone = await product(lanes, 'discontinued');
    const chosen = await product(lanes, 'limited_availability');
    const rows = (await dataSource.query(
      `SELECT c.id FROM categories c JOIN categories r ON r.id = c.parent_id
        WHERE c.kind = 'product' AND r.parent_id IS NULL
          AND r.slug <> ALL($1::text[]) LIMIT 1`,
      [['sports-recreation', 'events-venues', 'hotels-lodging']],
    )) as { id: string }[];
    const honey = await product(rows[0]?.id ?? '', 'in_stock');

    await run('up');

    expect(await stockOf(open)).toBe('open');
    expect(await stockOf(full)).toBe('fully_booked');
    expect(await stockOf(soon)).toBe('opening_soon');
    expect(await stockOf(gone)).toBe('permanently_closed');
    expect(await stockOf(chosen)).toBe('limited_availability');
    expect(await stockOf(honey)).toBe('in_stock');

    await run('down');

    expect(await stockOf(open)).toBe('in_stock');
    expect(await stockOf(full)).toBe('out_of_stock');
    expect(await stockOf(chosen)).toBe('in_stock');
    expect(await stockOf(honey)).toBe('in_stock');
  });
});
