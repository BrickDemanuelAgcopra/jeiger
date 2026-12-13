/**
 * Product variants against PostgreSQL — TASK-294 (`BIZ-12` C, PDD §8.15 C).
 *
 * Every migration applied: the axes round-trip through `products.variant_axes`
 * and its CHECK refuses a third; `ProductVariantStore` inserts, rewrites,
 * archives and brings back a combination, reads them in picker order and
 * answers which products of a page are sold in variants; the table's CHECKs
 * refuse a negative price, three options, an unknown stock word and an unknown
 * status; one combination per option tuple; the rows go with the product; the
 * seeded types carry Lazada's pickers ("Color Family" × "Size"); and a gift
 * holds its variant and label together or not at all.
 */

import { randomUUID } from 'node:crypto';

import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { ProductVariantStore } from '../../src/modules/business/products/product-variant.store.js';
import { applyFullSchema } from './support/full-schema.js';

const values = (options: string[], position: number, priceMinor: number | null = 100_000) => ({
  options,
  sku: `SKU-${options.join('-')}`,
  priceMinor,
  stockStatus: 'in_stock' as const,
  imageId: null,
  position,
});

describe('product variants', () => {
  let dataSource: DataSource;
  let store: ProductVariantStore;
  let business = '';

  async function product(): Promise<string> {
    const rows = (await dataSource.query(
      `INSERT INTO products (business_id, slug, name, currency)
       VALUES ($1, $2, $2, 'PHP') RETURNING id`,
      [business, `v-${randomUUID().slice(0, 8)}`],
    )) as { id: string }[];
    return rows[0]?.id ?? '';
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
    store = new ProductVariantStore(dataSource);

    const country = randomUUID();
    // A user-assigned ISO code (QM–QZ), never a real country's.
    await dataSource.query(
      `INSERT INTO locations (id, kind, name, slug, code)
       VALUES ($1, 'country', 'Variant Land', $2, 'QV')`,
      [country, `variant-land-${country.slice(0, 8)}`],
    );
    business = randomUUID();
    await dataSource.query(
      `INSERT INTO businesses (id, slug, name, status, location_id)
       VALUES ($1, $2, 'Boutique 294', 'published', $3)`,
      [business, `boutique-294-${business.slice(0, 8)}`, country],
    );
  }, 240_000);

  afterAll(async () => {
    await dataSource.query(`DELETE FROM products WHERE business_id = $1`, [business]);
    await dataSource.destroy();
  });

  it('round-trips the axes, defaulting to none, and refuses a third', async () => {
    const id = await product();
    expect(await store.axesOf(id)).toEqual([]);
    const axes = [
      { name: 'Color Family', options: [{ value: 'Navy', imageId: null }] },
      { name: 'Size', options: [{ value: 'M', imageId: null }] },
    ];
    await store.setAxes(id, axes);
    expect(await store.axesOf(id)).toEqual(axes);
    await expect(store.setAxes(id, [...axes, axes[0]!])).rejects.toThrow(/variant_axes_check/u);
  });

  it('writes, rewrites, archives and brings back a combination, in picker order', async () => {
    const id = await product();
    await store.insert(id, values(['Navy', 'L'], 1));
    await store.insert(id, values(['Navy', 'M'], 0, 95_000));
    const [navyM, navyL] = await store.variantsOf(id);
    expect(navyM).toMatchObject({ options: ['Navy', 'M'], priceMinor: 95_000, status: 'active' });
    expect(navyL?.options).toEqual(['Navy', 'L']);

    await store.archive([navyL?.id ?? '']);
    expect((await store.variantsOf(id, { activeOnly: true })).map((row) => row.id)).toEqual([
      navyM?.id,
    ]);
    expect(await store.findVariant(id, navyL?.id ?? '')).toMatchObject({ status: 'archived' });

    await store.update(navyL?.id ?? '', { ...values(['Navy', 'L'], 1, null), sku: null });
    expect(await store.findVariant(id, navyL?.id ?? '')).toMatchObject({
      status: 'active',
      priceMinor: null,
      sku: null,
    });
    expect(await store.findVariant(randomUUID(), navyM?.id ?? '')).toBeUndefined();
    expect(await store.withVariants([id, randomUUID()])).toEqual(new Set([id]));
  });

  it('holds one row per option tuple and refuses what the CHECKs refuse', async () => {
    const id = await product();
    await store.insert(id, values(['Red'], 0));
    await expect(store.insert(id, values(['Red'], 1))).rejects.toThrow(/options_unique/u);
    await expect(store.insert(id, values(['Blue'], 1, -1))).rejects.toThrow(/price_check/u);
    await expect(store.insert(id, values(['A', 'B', 'C'], 2))).rejects.toThrow(/options_check/u);
    await expect(
      store.insert(id, { ...values(['Green'], 3), stockStatus: 'gone' as never }),
    ).rejects.toThrow(/stock_status_check/u);
    await expect(
      dataSource.query(`UPDATE product_variants SET status = 'deleted' WHERE product_id = $1`, [
        id,
      ]),
    ).rejects.toThrow(/status_check/u);
  });

  it('goes with its product', async () => {
    const id = await product();
    await store.insert(id, values(['Red'], 0));
    await dataSource.query(`DELETE FROM products WHERE id = $1`, [id]);
    const rows = (await dataSource.query(
      `SELECT count(*)::int AS n FROM product_variants WHERE product_id = $1`,
      [id],
    )) as { n: number }[];
    expect(rows[0]?.n).toBe(0);
  });

  it('seeds Lazada’s pickers on the dress, phone and tire types', async () => {
    const rows = (await dataSource.query(
      `SELECT key, suggested_axes FROM product_types
        WHERE key IN ('dresses', 'smartphones', 'passenger_car_tires') ORDER BY key`,
    )) as { key: string; suggested_axes: string[] }[];
    expect(rows).toEqual([
      { key: 'dresses', suggested_axes: ['Color Family', 'Size'] },
      { key: 'passenger_car_tires', suggested_axes: ['Tire Size'] },
      { key: 'smartphones', suggested_axes: ['Color Family', 'Storage Capacity'] },
    ]);
  });

  it('keeps a gift’s variant and its label together', async () => {
    const constraint = (await dataSource.query(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'gifts_variant_check'`,
    )) as { def: string }[];
    expect(constraint[0]?.def).toMatch(/variant_id IS NULL.*variant_label IS NULL/u);
  });

  it('keeps a wish’s, a draft’s and a Theme row’s combination and label together', async () => {
    const rows = (await dataSource.query(
      `SELECT conname FROM pg_constraint
        WHERE conname IN ('collection_items_variant_check', 'event_drafts_from_variant_check',
                          'event_themes_variant_check')
        ORDER BY conname`,
    )) as { conname: string }[];
    expect(rows.map((row) => row.conname)).toEqual([
      'collection_items_variant_check',
      'event_drafts_from_variant_check',
      'event_themes_variant_check',
    ]);
  });
});
