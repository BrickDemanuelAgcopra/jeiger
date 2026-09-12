/* oxlint-disable no-await-in-loop -- the batches are sequential on purpose: one
   connection writes them, and firing nine thousand inserts at the pool at once
   would be slower as well as a way to exhaust it mid-seed. */
/**
 * `pnpm --filter api db:seed:load` — the masonry load fixture (PDD §18, "Load:
 * masonry pagination"; `HOME-1`).
 *
 * P23 recorded a baseline against a 900-product fixture and committed the
 * numbers but **not the fixture**, so `docs/perf/masonry-baseline.md` ends with
 * "…seed a fixture of published businesses and imaged products, then:" and the
 * run was not reproducible. P35 needs the same shape at ten times the traffic
 * and would have had to invent it again, differently, which is how two load
 * numbers stop being comparable. So the fixture is a committed script.
 *
 * ## What the feed needs to count a product, and therefore what this writes
 *
 * `ProductFeedSource.candidates` is the whole specification, and it is stricter
 * than it looks:
 *
 * - `products.status = 'active'` and `businesses.status = 'published'`;
 * - `array_length(images, 1) >= 1`, so a product with no image is invisible;
 * - and — the one that bites — the **card is dropped at hydration** unless the
 *   media row is `approved` *and* `published`, because `MasonryImage` requires a
 *   public CDN URL and will not serve a short-TTL signed one into a feed a
 *   client may cache. A fixture whose media rows were merely `approved` produces
 *   a run with correct latencies and half-empty pages, which is a worse result
 *   than a failure because it looks fine.
 *
 * `geom` is deliberately **not** set. The candidate query only consults it when
 * the request carries an anchor, and a load generator sends `cf-ipcountry`
 * without coordinates — `cf-ipcountry` establishes the region, and therefore the
 * seed and the cache key, but not a point. Seeding pins would measure the PostGIS
 * path that no request in the run takes.
 *
 * ## Deterministic ids, so a rerun is an upsert rather than a second fixture
 *
 * Every id is derived from its index (`f0000000-…-<index>`), so the script is
 * idempotent: running it twice leaves the same 900 products rather than 1 800,
 * and `--clean` removes exactly what it wrote and nothing a developer created by
 * hand. Both matter when a load run is repeated against a database that also
 * holds somebody's manual testing.
 *
 * ## Usage
 *
 *   pnpm --filter api db:seed:load                       # 6 businesses, 900 products
 *   PRODUCTS=9000 pnpm --filter api db:seed:load         # P35's 10× pool
 *   CLEAN=1 pnpm --filter api db:seed:load               # remove the fixture
 *
 * It refuses a non-local database for the reason `db:migrate` does — the guard
 * in `standalone-data-source.ts` is shared, and CLAUDE.md is unambiguous: never
 * run e2e or migrations against a non-local database.
 */

import type { DataSource, EntityManager } from 'typeorm';

import { runDatabaseCli } from './run-cli.js';

/** How many published listings the products are spread across. */
const BUSINESSES = Number(process.env['BUSINESSES'] ?? 6);

/**
 * How many `active` products to write.
 *
 * 900 is P23's baseline — deliberately just under `feed.max_ranked_items`
 * (1 000), so the pool is the entire catalogue and the cold build is the most
 * expensive case a small region can be in. P35's run uses 9 000, which is past
 * the ceiling and therefore measures the *clamped* pool plus a deeper walk.
 */
const PRODUCTS = Number(process.env['PRODUCTS'] ?? 900);

/**
 * One product in this many is `featured`.
 *
 * Six exactly saturates the shipped `masonry_featured_ratio`, which is the
 * interesting case: the arrangement has to place a featured card every sixth
 * position and has exactly enough to do it, so the adjacency rule is doing real
 * work rather than running out of candidates.
 */
const FEATURED_EVERY = Number(process.env['FEATURED_EVERY'] ?? 6);

/** Remove the fixture instead of writing it. */
const CLEAN = process.env['CLEAN'] === '1';

/**
 * A deterministic v4-shaped uuid from a kind and an index.
 *
 * The kind occupies the first group so businesses, products and media never
 * collide, and the index is decimal in the last group so a row is legible in
 * `psql` output — `f0000002-0000-4000-8000-000000000841` is product 841.
 */
const id = (kind: 1 | 2 | 3, index: number): string =>
  `f000000${String(kind)}-0000-4000-8000-${String(index).padStart(12, '0')}`;

/** The four image rungs a published image carries, at a plausible ladder. */
const variants = (mediaId: string): string =>
  JSON.stringify(
    Object.fromEntries(
      (
        [
          ['thumb', 320, 400],
          ['small', 640, 800],
          ['medium', 1024, 1280],
          ['large', 2048, 2560],
        ] as const
      ).map(([name, width, height]) => [
        name,
        {
          name,
          key: `fixture/product/${mediaId}/${name}.webp`,
          contentType: 'image/webp',
          bytes: width * height,
          width,
          height,
        },
      ]),
    ),
  );

/**
 * Insert the listings.
 *
 * `hours_json` is `{}` and `geom` is null, so the hours engine answers "unknown"
 * and the proximity branch is never taken — both deliberate, and both stated in
 * the header.
 */
const seedBusinesses = async (manager: EntityManager): Promise<void> => {
  for (let index = 0; index < BUSINESSES; index += 1) {
    await manager.query(
      `INSERT INTO businesses (id, slug, name, status, address_json, hours_json)
       VALUES ($1, $2, $3, 'published', $4::jsonb, '{}'::jsonb)
       ON CONFLICT (id) DO UPDATE SET status = 'published'`,
      [
        id(1, index),
        `load-fixture-${String(index)}`,
        `Load Fixture ${String(index)}`,
        JSON.stringify({
          line1: `${String(index + 1)} Fixture Street`,
          city: 'Lisbon',
          country: 'PT',
        }),
      ],
    );
  }
};

/**
 * Insert one approved, published image and one active product per index.
 *
 * Written in batches because 9 000 products is 18 000 statements, and a
 * statement per round trip turns a twenty-second seed into four minutes. The
 * batch size is a bind-parameter budget, not a tuning knob: PostgreSQL caps a
 * statement at 65 535 parameters and this uses 13 per product row.
 */
const seedProductsAndMedia = async (manager: EntityManager): Promise<void> => {
  const BATCH = 500;

  for (let start = 0; start < PRODUCTS; start += BATCH) {
    const end = Math.min(start + BATCH, PRODUCTS);

    const mediaValues: unknown[] = [];
    const mediaRows: string[] = [];
    const productValues: unknown[] = [];
    const productRows: string[] = [];

    for (let index = start; index < end; index += 1) {
      const mediaId = id(3, index);
      const productId = id(2, index);
      const businessId = id(1, index % BUSINESSES);

      const m = mediaValues.length;
      mediaRows.push(
        `($${String(m + 1)}, 'product', $${String(m + 2)}, 'image', 'approved', $${String(m + 3)}::jsonb, ` +
          `$${String(m + 4)}, 'image/webp', $${String(m + 5)}, 5242880, 2048, 2560, true, $${String(m + 6)})`,
      );
      mediaValues.push(
        mediaId,
        productId,
        variants(mediaId),
        `fixture/product/${mediaId}/original.webp`,
        `fixture-hash-${String(index)}`,
        id(1, 0), // uploaded_by: no foreign key to `users`, by design (CreateMediaTables)
      );

      const p = productValues.length;
      productRows.push(
        `($${String(p + 1)}, $${String(p + 2)}, $${String(p + 3)}, $${String(p + 4)}, ` +
          `$${String(p + 5)}, 'EUR', ARRAY[$${String(p + 6)}]::uuid[], 'active', $${String(p + 7)}, 'in_stock')`,
      );
      productValues.push(
        productId,
        businessId,
        `load-fixture-product-${String(index)}`,
        `Load Fixture Product ${String(index)}`,
        // A spread of prices, so nothing downstream can be right by accident on
        // a single value. Integer minor units — never a float (CLAUDE.md).
        350 + (index % 50) * 25,
        mediaId,
        index % FEATURED_EVERY === 0,
      );
    }

    await manager.query(
      `INSERT INTO media (id, owner_type, owner_id, kind, status, variants_json, original_key,
                          original_mime, content_hash, byte_size, width, height, published, uploaded_by)
       VALUES ${mediaRows.join(', ')}
       ON CONFLICT (id) DO UPDATE SET status = 'approved', published = true`,
      mediaValues,
    );

    await manager.query(
      `INSERT INTO products (id, business_id, slug, name, price_minor, currency, images, status,
                             featured, stock_status)
       VALUES ${productRows.join(', ')}
       ON CONFLICT (id) DO UPDATE SET status = 'active', featured = EXCLUDED.featured`,
      productValues,
    );

    console.log(`db:seed:load: ${String(end)}/${String(PRODUCTS)} products`);
  }
};

/**
 * Engagement numbers, so PDD §7's score has something to order by.
 *
 * Deterministic rather than random: a ranking that changed between two load runs
 * would make their p95s incomparable, which is the whole reason the fixture is a
 * script. The arithmetic gives a long tail — a few products with a lot of
 * engagement and most with little — which is the distribution a real catalogue
 * has and the one the seeded shuffle has to break ties within.
 */
const seedStats = async (manager: EntityManager): Promise<void> => {
  const BATCH = 500;

  for (let start = 0; start < PRODUCTS; start += BATCH) {
    const end = Math.min(start + BATCH, PRODUCTS);
    const values: unknown[] = [];
    const rows: string[] = [];

    for (let index = start; index < end; index += 1) {
      const v = values.length;
      rows.push(`($${String(v + 1)}, $${String(v + 2)}, $${String(v + 3)}, $${String(v + 4)})`);
      values.push(id(2, index), (index * 7) % 97, (index * 13) % 41, (index * 3) % 11);
    }

    await manager.query(
      `INSERT INTO product_stats (product_id, likes, wishlists, create_events)
       VALUES ${rows.join(', ')}
       ON CONFLICT (product_id) DO UPDATE
         SET likes = EXCLUDED.likes,
             wishlists = EXCLUDED.wishlists,
             create_events = EXCLUDED.create_events`,
      values,
    );
  }
};

/**
 * Remove exactly what this script wrote.
 *
 * Matched on the id prefix rather than on a slug pattern, because a slug is
 * editable and an id is not — and a `DELETE` that caught a developer's own test
 * data would be a worse bug than the one it is cleaning up.
 */
const clean = async (manager: EntityManager): Promise<void> => {
  const deleted = {
    stats: await manager.query(
      `DELETE FROM product_stats WHERE product_id::text LIKE 'f0000002-%'`,
    ),
    products: await manager.query(`DELETE FROM products WHERE id::text LIKE 'f0000002-%'`),
    media: await manager.query(`DELETE FROM media WHERE id::text LIKE 'f0000003-%'`),
    businesses: await manager.query(`DELETE FROM businesses WHERE id::text LIKE 'f0000001-%'`),
  };

  console.log('db:seed:load: removed the fixture', Object.keys(deleted).join(', '));
};

await runDatabaseCli('db:seed:load', async (dataSource: DataSource) => {
  if (CLEAN) {
    await clean(dataSource.manager);
    return;
  }

  await seedBusinesses(dataSource.manager);
  await seedProductsAndMedia(dataSource.manager);
  await seedStats(dataSource.manager);

  const [{ count }] = (await dataSource.manager.query(
    `SELECT count(*)::int AS count
       FROM products p
       JOIN businesses b ON b.id = p.business_id
       JOIN media m ON m.id = p.images[1]
      WHERE p.status = 'active' AND b.status = 'published'
        AND m.status = 'approved' AND m.published`,
  )) as [{ count: number }];

  console.log(
    `db:seed:load: ${String(BUSINESSES)} listings, ${String(PRODUCTS)} products, ` +
      `one in ${String(FEATURED_EVERY)} featured. ${String(count)} are servable by the masonry feed.`,
  );
});
