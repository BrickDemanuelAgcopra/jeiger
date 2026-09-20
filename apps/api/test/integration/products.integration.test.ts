/**
 * The product catalogue against a real PostgreSQL (`BIZ-3`, `HOME-3`,
 * `HOME-6`).
 *
 * Its own file rather than a section of `business.integration.test.ts`, because
 * the two need different fixtures and the business suite is already the longest
 * in the repository. Everything here is something a fake cannot prove:
 *
 * 1. **The migration's own properties** — the eight the header numbers. A
 *    constraint either refuses or it does not, and only PostgreSQL can say. The
 *    two that matter most are `price_minor >= 0` on a `bigint` (a float never
 *    reaches the column) and `NOT featured OR status = 'active'` (paid
 *    placement cannot point at a 404).
 * 2. **The Theme search**, whose `similarity()` and `ILIKE` have no equivalent
 *    in a fake at all — and, more importantly, whose join to `businesses` is
 *    what keeps an unapproved listing's catalogue out of a public search box.
 * 3. **`applyDailyCounts`**, which is the delta arithmetic in one statement.
 *    Its idempotency is the whole safety property of the aggregate job, and the
 *    `UPDATE … FROM` with two CTEs is exactly the sort of statement that reads
 *    correct and is not.
 *
 * The schema is built once and rows are truncated between tests, the
 * arrangement `business.integration.test.ts` explains.
 */

import { DataSource, type QueryFailedError } from 'typeorm';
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
import { CreateProductTables1789001300000 } from '../../src/migrations/1789001300000-CreateProductTables.js';
import { CreateBusinessPageUpgrades1789006300000 } from '../../src/migrations/1789006300000-CreateBusinessPageUpgrades.js';
import { BusinessStore } from '../../src/modules/business/business.store.js';
import { ProductStore, ZERO_COUNTS } from '../../src/modules/business/products/product.store.js';
import type { DailyCounts } from '../../src/modules/business/products/product.store.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const COUNTRY = 'cccccccc-0000-4000-8000-00000000000a';
const CITY = 'cccccccc-0000-4000-8000-00000000000c';
const CATEGORY = 'dddddddd-0000-4000-8000-00000000000a';

const counts = (overrides: Partial<DailyCounts>): DailyCounts => ({ ...ZERO_COUNTS, ...overrides });

/** The message of a constraint violation, or `''` when the write succeeded. */
async function refusal(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
    return '';
  } catch (error) {
    return (error as QueryFailedError).message;
  }
}

describe('the product catalogue', () => {
  let dataSource: DataSource;
  let businesses: BusinessStore;
  let products: ProductStore;
  let published: string;
  let unpublished: string;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
  }, 60_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeAll(async () => {
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');

    const runner = dataSource.createQueryRunner();
    try {
      await new CreateConfigAndAdminAudit1789000000000().up(runner);
      await new CreateIdentityTables1789000300000().up(runner);
      await new CreatePhoneOauthAndProfiles1789000400000().up(runner);
      await new CreateGeoHierarchy1789000800000().up(runner);
      await new CreateTaxonomyAndCatalogs1789000900000().up(runner);
      await new CreateMediaTables1789001000000().up(runner);
      await new CreateProfileTables1789001100000().up(runner);
      await new CreateBusinessTables1789001200000().up(runner);
      // P82 · `PAGE-1`: `BusinessRow` declares `logo_media_id`, `cta_json` and
      // `slideshow_media_ids`, so a suite that maps the entity needs the columns
      // whether or not it reads them (the P69 rule).
      await new CreateBusinessPageUpgrades1789006300000().up(runner);
      await new CreateProductTables1789001300000().up(runner);
    } finally {
      await runner.release();
    }
  }, 180_000);

  beforeEach(async () => {
    await dataSource.query('TRUNCATE products, businesses CASCADE');
    await dataSource.query('DELETE FROM categories');
    await dataSource.query('DELETE FROM locations');

    await dataSource.query(
      `INSERT INTO locations (id, kind, name, slug, code) VALUES ($1, 'country', 'United Kingdom', 'united-kingdom', 'GB')`,
      [COUNTRY],
    );
    await dataSource.query(
      `INSERT INTO locations (id, kind, parent_id, name, slug) VALUES ($1, 'city', $2, 'London', 'london')`,
      [CITY, COUNTRY],
    );
    await dataSource.query(
      `INSERT INTO categories (id, kind, name, slug) VALUES ($1, 'business', 'Cafés', 'cafes')`,
      [CATEGORY],
    );

    businesses = new BusinessStore(dataSource);
    products = new ProductStore(dataSource);

    published = (
      await businesses.insert(
        { slug: 'joes-bakery', name: "Joe's Bakery", status: 'published', locationId: CITY },
        null,
      )
    ).id;
    unpublished = (
      await businesses.insert(
        { slug: 'pending-cafe', name: 'Pending Café', status: 'pending', locationId: CITY },
        null,
      )
    ).id;
  });

  async function seed(overrides: Record<string, unknown> = {}, businessId = published) {
    return products.insert({
      businessId,
      slug: (overrides['slug'] as string) ?? 'house-blend',
      name: (overrides['name'] as string) ?? 'House Blend',
      currency: 'GBP',
      status: 'active',
      ...overrides,
    } as never);
  }

  /*
   * ------------------------------------------------- the migration's properties
   */

  describe('what the database refuses', () => {
    it('refuses a negative price (property 1)', async () => {
      expect(await refusal(async () => seed({ priceMinor: '-1' }))).toMatch(
        /products_price_check/u,
      );
    });

    it('keeps a whole-yen price that would overflow an int4 (property 1)', async () => {
      // The reason the column is `bigint`: a currency with no minor unit puts
      // the whole price here, and an int4 ceiling near 21 million yen is a limit
      // nobody chose.
      const row = await seed({ priceMinor: '3000000000', currency: 'JPY' });

      expect((await products.findById(row.id))?.priceMinor).toBe('3000000000');
    });

    it('truncates a float rather than storing one — which is why the DTO refuses it first', async () => {
      // `bigint` cannot hold 19.99 at all, so PostgreSQL rounds. This test
      // exists to pin *why* `@IsInt()` and `MinorUnitsSchema` are the real
      // defence: by the time a value reaches this column it is too late.
      await dataSource.query(
        `INSERT INTO products (business_id, slug, name, currency, price_minor)
         VALUES ($1, 'rounded', 'Rounded', 'GBP', 19.99)`,
        [published],
      );
      const [row] = await dataSource.query<{ price_minor: string }[]>(
        `SELECT price_minor FROM products WHERE slug = 'rounded'`,
      );

      expect(row?.price_minor).toBe('20');
    });

    it('refuses a featured product that is not active (property 2)', async () => {
      expect(await refusal(async () => seed({ status: 'draft', featured: true }))).toMatch(
        /products_featured_check/u,
      );
    });

    it('refuses a product moved out of `active` while still featured (property 2)', async () => {
      const row = await seed({ featured: true });

      expect(await refusal(async () => products.update(row.id, { status: 'archived' }))).toMatch(
        /products_featured_check/u,
      );
    });

    it('scopes slug uniqueness to the business, not the platform (property 3)', async () => {
      await seed({ slug: 'house-blend' });

      // A second shop may sell a house blend…
      await expect(seed({ slug: 'house-blend' }, unpublished)).resolves.toBeDefined();
      // …but the same shop may not have two.
      expect(await refusal(async () => seed({ slug: 'house-blend' }))).toMatch(
        /products_business_slug_key/u,
      );
    });

    it('refuses a currency that is not three upper-case letters (property 4)', async () => {
      expect(await refusal(async () => seed({ currency: 'gbp' }))).toMatch(
        /products_currency_check/u,
      );
    });

    it('refuses a status outside the catalogue (property 5)', async () => {
      expect(await refusal(async () => seed({ status: 'lovely' }))).toMatch(
        /products_status_check/u,
      );
      expect(await refusal(async () => seed({ stockStatus: 'maybe' }))).toMatch(
        /products_stock_status_check/u,
      );
    });

    it('deletes a business’s products with it (property 6)', async () => {
      const row = await seed();

      await dataSource.query('DELETE FROM businesses WHERE id = $1', [published]);

      expect(await products.findById(row.id)).toBeUndefined();
    });

    it('nulls a merged-away category rather than deleting the product (property 7)', async () => {
      const row = await seed({ categoryId: CATEGORY });

      await dataSource.query('DELETE FROM categories WHERE id = $1', [CATEGORY]);

      expect((await products.findById(row.id))?.categoryId).toBe(null);
    });

    it('refuses a negative counter (property 8)', async () => {
      const row = await seed();
      await products.applyDailyCounts(row.id, '2026-06-01', ZERO_COUNTS);

      expect(
        await refusal(async () =>
          dataSource.query('UPDATE product_stats SET likes = -1 WHERE product_id = $1', [row.id]),
        ),
      ).toMatch(/product_stats_likes_check/u);
    });
  });

  /*
   * ------------------------------------------------------------- Theme search
   */

  describe('the Theme search', () => {
    it('matches on the name', async () => {
      await seed({ name: 'House Blend' });

      const hits = await products.search({ q: 'blend' }, 10, 0);

      expect(hits.map((hit) => hit.name)).toEqual(['House Blend']);
    });

    it('matches on a tag and on the description', async () => {
      await seed({ slug: 'a', name: 'Mug', tags: ['ceramic', 'gift'] });
      await seed({ slug: 'b', name: 'Tote', description: 'A sturdy ceramic-free bag' });

      expect(
        (await products.search({ q: 'ceramic' }, 10, 0)).map((hit) => hit.slug).toSorted(),
      ).toEqual(['a', 'b']);
    });

    it('narrows by tag array, which the GIN index answers', async () => {
      await seed({ slug: 'a', tags: ['ceramic'] });
      await seed({ slug: 'b', tags: ['paper'] });

      expect((await products.search({ tags: ['paper'] }, 10, 0)).map((hit) => hit.slug)).toEqual([
        'b',
      ]);
    });

    it('hides a product that is not live', async () => {
      await seed({ slug: 'draft', name: 'Draft Mug', status: 'draft' });

      expect(await products.search({ q: 'mug' }, 10, 0)).toEqual([]);
    });

    it('hides an archived product', async () => {
      await seed({ slug: 'gone', name: 'Gone Mug', status: 'archived' });

      expect(await products.search({ q: 'mug' }, 10, 0)).toEqual([]);
    });

    it('hides a live product on a listing that has not cleared the §8 queue', async () => {
      // The join to `businesses`. Without it a search box surfaces the catalogue
      // of a business nobody has approved.
      await seed({ slug: 'secret', name: 'Secret Mug' }, unpublished);

      expect(await products.search({ q: 'mug' }, 10, 0)).toEqual([]);
    });

    it('puts featured products first', async () => {
      await seed({ slug: 'plain', name: 'Blend Plain' });
      await seed({ slug: 'paid', name: 'Blend Paid', featured: true });

      expect((await products.search({ q: 'blend' }, 10, 0)).map((hit) => hit.slug)).toEqual([
        'paid',
        'plain',
      ]);
    });

    it('carries the business name, so a card needs no second query', async () => {
      await seed();

      expect((await products.search({}, 10, 0))[0]?.businessName).toBe("Joe's Bakery");
    });

    it('treats `%` and `_` as text rather than as wildcards', async () => {
      // Without escaping, a search for `%` returns the whole platform.
      await seed({ slug: 'a', name: 'Plain Mug' });
      await seed({ slug: 'b', name: '50% Off Mug' });

      expect((await products.search({ q: '50%' }, 10, 0)).map((hit) => hit.slug)).toEqual(['b']);
    });
  });

  /*
   * ---------------------------------------------------------------- the counters
   */

  describe('applyDailyCounts', () => {
    it('writes the day and the total on a product’s first roll-up', async () => {
      const row = await seed();

      await products.applyDailyCounts(row.id, '2026-06-01', counts({ likes: 3, visits: 1 }));

      expect(await products.statsFor(row.id)).toMatchObject({ likes: 3, visits: 1 });
      expect(await products.dailyFor(row.id, '2026-06-01')).toMatchObject({ likes: 3, visits: 1 });
    });

    it('leaves the total unchanged when the same day is rolled up again', async () => {
      // The redelivery case. BullMQ gives every job five attempts.
      const row = await seed();

      await products.applyDailyCounts(row.id, '2026-06-01', counts({ likes: 3 }));
      await products.applyDailyCounts(row.id, '2026-06-01', counts({ likes: 3 }));
      await products.applyDailyCounts(row.id, '2026-06-01', counts({ likes: 3 }));

      expect(await products.statsFor(row.id)).toMatchObject({ likes: 3 });
    });

    it('adds a second day to the same total', async () => {
      const row = await seed();

      await products.applyDailyCounts(row.id, '2026-06-01', counts({ likes: 3 }));
      await products.applyDailyCounts(row.id, '2026-06-02', counts({ likes: 2 }));

      expect(await products.statsFor(row.id)).toMatchObject({ likes: 5 });
    });

    it('moves the total down when a day is recounted lower', async () => {
      const row = await seed();

      await products.applyDailyCounts(row.id, '2026-06-01', counts({ likes: 10 }));
      await products.applyDailyCounts(row.id, '2026-06-01', counts({ likes: 4 }));

      expect(await products.statsFor(row.id)).toMatchObject({ likes: 4 });
    });

    it('clamps at zero rather than letting a total go negative', async () => {
      const row = await seed();

      await products.applyDailyCounts(row.id, '2026-06-01', counts({ likes: 1 }));
      // A day recounted to nothing after the total was reduced elsewhere.
      await dataSource.query('UPDATE product_stats SET likes = 0 WHERE product_id = $1', [row.id]);
      await products.applyDailyCounts(row.id, '2026-06-01', ZERO_COUNTS);

      expect(await products.statsFor(row.id)).toMatchObject({ likes: 0 });
    });

    it('stamps `last_aggregated_at`, so "has this ever run" is answerable', async () => {
      const row = await seed();

      await products.applyDailyCounts(row.id, '2026-06-01', ZERO_COUNTS);

      expect((await products.statsFor(row.id))?.lastAggregatedAt).not.toBe(null);
    });

    it('keeps the seven counters apart', async () => {
      const row = await seed();

      await products.applyDailyCounts(
        row.id,
        '2026-06-01',
        counts({
          likes: 1,
          wishlists: 2,
          rates: 3,
          gifts: 4,
          createEvents: 5,
          shares: 6,
          visits: 7,
        }),
      );

      expect(await products.statsFor(row.id)).toMatchObject({
        likes: 1,
        wishlists: 2,
        rates: 3,
        gifts: 4,
        createEvents: 5,
        shares: 6,
        visits: 7,
      });
    });

    it('takes the counters with the product when it is deleted', async () => {
      const row = await seed();
      await products.applyDailyCounts(row.id, '2026-06-01', counts({ likes: 1 }));

      await dataSource.query('DELETE FROM businesses WHERE id = $1', [published]);

      const [remaining] = await dataSource.query<{ count: string }[]>(
        'SELECT count(*)::text AS count FROM product_stats',
      );
      expect(remaining?.count).toBe('0');
    });
  });

  /*
   * ------------------------------------------------------------------ counting
   */

  describe('the ceilings the service reads', () => {
    it('counts everything but archived against the per-business limit', async () => {
      await seed({ slug: 'a' });
      await seed({ slug: 'b', status: 'draft' });
      await seed({ slug: 'c', status: 'archived' });

      expect(await products.countForBusiness(published)).toBe(2);
    });

    it('counts featured rows per business, excluding the one being changed', async () => {
      await seed({ slug: 'a', featured: true });
      const candidate = await seed({ slug: 'b', featured: true });
      await seed({ slug: 'c' }, unpublished);

      expect(await products.countFeatured(published)).toBe(2);
      expect(await products.countFeatured(published, candidate.id)).toBe(1);
    });
  });
});
