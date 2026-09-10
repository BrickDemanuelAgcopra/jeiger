/**
 * The product catalogue and its counters — `BIZ-3`, and the Postgres half of
 * `HOME-3` and `HOME-6` (P20 · TASK-020).
 *
 * Three tables. `products` is PDD §5.2's row; the two `product_stats*` tables
 * are PDD §7 step 4's "aggregate counters in Postgres via a debounced job",
 * and the reason there are two of them is the whole design of that job.
 *
 * ## Why the counters are split into a daily table and a total
 *
 * The action log itself lives in Cassandra, partitioned by `(product_id, day)`.
 * The debounced job recomputes **one day's** counts from one partition and
 * upserts them into `product_stats_daily`; the same statement moves
 * `product_stats` by the *delta* between that row's previous value and its new
 * one. So running the job twice for the same day is a no-op rather than a
 * doubled counter — which is not a theoretical concern: `standardJobOptions`
 * gives every job five attempts, and BullMQ redelivers a job whose worker died
 * mid-run. A single totals table incremented by "the counts I just read" would
 * be wrong the first time that happened, and wrong in a way nothing detects.
 *
 * The daily rows are also `HOME-6`'s "visualizations by … time" without a
 * Cassandra scan per chart.
 *
 * ## Eight properties the database establishes
 *
 * 1. **A price is an integer, in minor units.** `bigint`, never `numeric` and
 *    never a float — CLAUDE.md's absolute prohibition. `bigint` rather than
 *    `integer` because a currency with no minor unit (JPY, KRW) puts the whole
 *    price in it, and an `int4` ceiling near 21 million yen is a limit nobody
 *    chose. `CHECK (price_minor >= 0)`: a negative price is a refund, not a
 *    product.
 *
 * 2. **A featured product is a live one.** `CHECK (NOT featured OR status =
 *    'active')`. The masonry interleaves featured cards at
 *    `masonry_featured_ratio`, and an archived or rejected product sitting in
 *    that pool would be paid placement pointing at a 404.
 *
 * 3. **A slug is unique within its business, not across the platform.** Unlike
 *    `businesses.slug`: two shops may both sell a "house-blend", and the
 *    product URL is `/businesses/:slug/products/:productSlug`. A platform-wide
 *    unique index would make the second shop's name a race.
 *
 * 4. **Currency is three upper-case letters**, matching `CurrencyCodeSchema`,
 *    so `fee_schedule` and `transactions` (P26) can join on it later without a
 *    normalisation pass.
 *
 * 5. **Every closed vocabulary is a CHECK written from the contracts
 *    constants** — the arrangement `businesses`, `media`, `profile_fields` and
 *    `user_badges` already have. The table and `@jeiger/contracts` cannot
 *    drift, because the list is interpolated from the imported array.
 *
 * 6. **Deleting a business deletes its products** (`ON DELETE CASCADE`),
 *    unlike the listing's own erasure rule. A product is not a directory entry
 *    that outlives its owner: it is one business's catalogue, and a listing
 *    that is truly deleted takes it. `AUTH-6` erasure never reaches here —
 *    it *unclaims* a listing (`owner_user_id` to null) and the products stay
 *    with the listing, which is right: they are the business's, not the
 *    erased person's.
 *
 * 7. **A merged-away category nulls the reference**, never cascades — the same
 *    rule `businesses.location_id` has, for the same reason: `TAX-1` lets an
 *    administrator merge a category, and that must not delete the products
 *    filed under it.
 *
 * 8. **Counters cannot go negative.** The delta update is arithmetic on a
 *    shared row, and a bug that subtracted more than it added would otherwise
 *    be invisible until a card showed −3 likes.
 *
 * **Nothing is seeded.** There is no product until a business writes one. The
 * seven `product.*` config rows arrive through `insertConfigDefaults`, which
 * `pnpm db:seed` applies — no migration of their own, as with every other key.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import { PRODUCT_STATUSES, STOCK_STATUSES } from '@jeiger/contracts';

/** `'draft', 'pending', …` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

/** The seven counters, in one place: three tables and two statements read it. */
const COUNTERS = [
  'likes',
  'wishlists',
  'rates',
  'gifts',
  'create_events',
  'shares',
  'visits',
] as const;

const counterColumns = (): string =>
  COUNTERS.map((counter) => `        ${counter.padEnd(15)} bigint NOT NULL DEFAULT 0,`).join('\n');

const counterChecks = (table: string): string =>
  COUNTERS.map(
    (counter) => `        CONSTRAINT ${table}_${counter}_check CHECK (${counter} >= 0)`,
  ).join(',\n');

export class CreateProductTables1789001300000 implements MigrationInterface {
  name = 'CreateProductTables1789001300000';

  async up(queryRunner: QueryRunner): Promise<void> {
    /* -------------------------------------------------------------- products */

    await queryRunner.query(`
      CREATE TABLE products (
        id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id     uuid        NOT NULL,
        slug            text        NOT NULL,
        name            text        NOT NULL,
        description     text,
        price_minor     bigint,
        currency        text        NOT NULL,
        category_id     uuid,
        tags            text[]      NOT NULL DEFAULT '{}'::text[],
        images          uuid[]      NOT NULL DEFAULT '{}'::uuid[],
        stock_status    text        NOT NULL DEFAULT 'in_stock',
        url             text,
        featured        boolean     NOT NULL DEFAULT false,
        status          text        NOT NULL DEFAULT 'draft',
        moderation_note text,
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        -- Property 3.
        CONSTRAINT products_business_slug_key UNIQUE (business_id, slug),
        -- Property 1. No float reaches this column, and no negative price.
        CONSTRAINT products_price_check CHECK (price_minor IS NULL OR price_minor >= 0),
        -- Property 4.
        CONSTRAINT products_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
        -- Property 5.
        CONSTRAINT products_status_check CHECK (status IN (${list(PRODUCT_STATUSES)})),
        CONSTRAINT products_stock_status_check
          CHECK (stock_status IN (${list(STOCK_STATUSES)})),
        -- Property 2. Paid placement can only point at something live.
        CONSTRAINT products_featured_check CHECK (NOT featured OR status = 'active'),
        -- Property 6.
        CONSTRAINT products_business_fkey FOREIGN KEY (business_id)
          REFERENCES businesses (id) ON DELETE CASCADE,
        -- Property 7.
        CONSTRAINT products_category_fkey FOREIGN KEY (category_id)
          REFERENCES categories (id) ON DELETE SET NULL
      )
    `);

    // The dashboard read, and the per-business ceiling check.
    await queryRunner.query(
      `CREATE INDEX products_business_status_idx ON products (business_id, status)`,
    );
    // The §40 Products queue: one status, oldest first.
    await queryRunner.query(
      `CREATE INDEX products_status_created_idx ON products (status, created_at)`,
    );
    // The featured pool the masonry interleaves, and the count `setFeatured`
    // measures against the plan's limit. Partial, because it is a small slice.
    await queryRunner.query(
      `CREATE INDEX products_featured_idx ON products (business_id) WHERE featured`,
    );
    // "Every product in this category" — the Theme search's category filter and
    // P21's reindex when a category moves.
    await queryRunner.query(
      `CREATE INDEX products_category_idx ON products (category_id) WHERE category_id IS NOT NULL`,
    );
    // `GET /products/search?q=` — the Theme search. `pg_trgm` already exists
    // from the business migration; `IF NOT EXISTS` keeps this runnable alone.
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS pg_trgm`);
    await queryRunner.query(
      `CREATE INDEX products_name_trgm_idx ON products USING GIN (name gin_trgm_ops)`,
    );
    // The same search's tag filter: `tags && ARRAY[…]` is an index scan here
    // and a sequential one without it.
    await queryRunner.query(`CREATE INDEX products_tags_idx ON products USING GIN (tags)`);

    await queryRunner.query(
      `COMMENT ON COLUMN products.price_minor IS 'BIZ-3 price in integer minor units of the currency column. bigint because a currency with no minor unit puts the whole price here. Never a float — CLAUDE.md.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN products.images IS 'MED-1 media ids, in card order. The media rows are owned by (owner_type, owner_id) = (product, products.id); this column is the selection and the ordering, not the ownership.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN products.url IS 'HOME-2 Visit Site target, moderated against product.url_policy on write. Null falls back to the listing website.'`,
    );
    await queryRunner.query(
      `COMMENT ON TABLE products IS 'BIZ-3 product catalogue. Feeds the HOME-1 masonry and the EVT-5 Theme search.'`,
    );

    /* --------------------------------------------------------- product_stats */

    await queryRunner.query(`
      CREATE TABLE product_stats (
        product_id         uuid        PRIMARY KEY,
${counterColumns()}
        last_aggregated_at timestamptz,
        -- Property 8.
${counterChecks('product_stats')},
        CONSTRAINT product_stats_product_fkey FOREIGN KEY (product_id)
          REFERENCES products (id) ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `COMMENT ON TABLE product_stats IS 'HOME-6 totals per product, and PDD §7''s engagement term. Written only by the debounced product-stats job, as the delta between two product_stats_daily values — never incremented per action.'`,
    );

    /* --------------------------------------------------- product_stats_daily */

    await queryRunner.query(`
      CREATE TABLE product_stats_daily (
        product_id  uuid        NOT NULL,
        day         date        NOT NULL,
${counterColumns()}
        updated_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT product_stats_daily_pkey PRIMARY KEY (product_id, day),
${counterChecks('product_stats_daily')},
        CONSTRAINT product_stats_daily_product_fkey FOREIGN KEY (product_id)
          REFERENCES products (id) ON DELETE CASCADE
      )
    `);
    // "Every product's numbers for this week" — the §40 and dashboard charts.
    await queryRunner.query(
      `CREATE INDEX product_stats_daily_day_idx ON product_stats_daily (day)`,
    );
    await queryRunner.query(
      `COMMENT ON TABLE product_stats_daily IS 'HOME-6 per-day counts, recomputed idempotently from one Cassandra product_action_log partition. Re-running a day rewrites the row rather than adding to it, which is what makes the totals in product_stats safe to move by the delta.'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Newest first, and everything that references `products` before it.
    await queryRunner.query(`DROP TABLE IF EXISTS product_stats_daily`);
    await queryRunner.query(`DROP TABLE IF EXISTS product_stats`);
    await queryRunner.query(`DROP TABLE IF EXISTS products`);

    // `pg_trgm` is deliberately not dropped, for the reason the business
    // migration records: it is database-wide and an earlier migration already
    // depends on it.
  }
}
