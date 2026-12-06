/**
 * `PRODUCT_FEED` — the three statements behind the masonry (`HOME-1`, PDD §7,
 * feature map §40).
 *
 * `product-feed.port.ts` records *why* this is a port and where the line
 * between retrieval and ranking falls. What is worth reading here is the SQL,
 * and there are four things in it that are not obvious.
 *
 * ## Eligibility is four conditions and every one of them is load-bearing
 *
 * `products.status = 'active'`, `businesses.status = 'published'`,
 * `array_length(images, 1) >= 1`, and — when the request resolved a place — a
 * `ST_DWithin` on the listing's pin. The second is the one a reader should not
 * skip: it is the same join `ProductStore.search` and `ProductSearchContributor`
 * make, and leaving it out would put a suspended listing's catalogue on the
 * home page. The third is `HOME-1` being a grid of *pictures*.
 *
 * Two more since TASK-117a: no `discontinued` product, and nothing from a
 * listing with an approved permanent closure in effect (`PERMANENTLY_CLOSED`).
 * A business that shut down keeps its page, which says so, but its catalogue
 * leaves the home feed.
 *
 * ## `ST_DWithin` filters and `ST_Distance` measures, in that order
 *
 * The `WHERE` carries the `ST_DWithin` so the GIST index answers it; the
 * `SELECT` carries the `ST_Distance` so the feed has kilometres for PDD §7's
 * proximity term. `BusinessStore.searchVenues` records the trap this avoids —
 * an `ORDER BY ST_Distance` with no `ST_DWithin` beside it sorts the whole
 * table — and the same reasoning applies to selecting one.
 *
 * ## Image width comes from the source, and that is the same number
 *
 * PDD §7's `image_quality` is how far up `media.image_variants` the pipeline
 * got. The ladder **clamps rather than upscales**, so the widest variant it
 * produced is `min(source width, top rung)` — and `min(min(w, rung), rung) /
 * rung` is `min(1, w / rung)`, which is what `masonryTerms` computes from
 * `media.width` alone. One column instead of an aggregation over
 * `variants_json` on every candidate, with the identical result.
 *
 * ## The counters are read, not pushed
 *
 * `product_stats` is joined rather than subscribed to. `ProductEvents`' header
 * states the rule: *"The counters do not publish … an event per roll-up would
 * be a reindex per minute per product for a number that changes the ranking by
 * a fraction."* The masonry reads them when it builds a pool, which is at most
 * once per `feed.order_cache_seconds` per region.
 *
 * Every value is a bind parameter, every `LEFT JOIN` is left so a product with
 * no counters and no image row still ranks (at zero on both terms) rather than
 * disappearing — the `BusinessStore` rules, unchanged.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  FEED_HIDDEN_STOCK_STATUSES,
  PUBLIC_BUSINESS_STATUSES,
  PUBLIC_PRODUCT_STATUSES,
  type CardActionColumn,
  type CardActionProduct,
  type CardActionTotals,
  type StockStatus,
} from '@jeiger/contracts';

import { GEO_SRID } from '../business.constants.js';
import type {
  CardActionQuery,
  FeaturedProductQuery,
  FeaturedProductRow,
  FeedCandidateQuery,
  FeedCandidateRow,
  FeedCardRow,
  ProductFeedPort,
} from './product-feed.port.js';
import { toMinor } from './product.store.js';

/** Metres per kilometre. `ST_Distance` on a `geography` answers in metres. */
const METRES_PER_KM = 1_000;

interface CandidateRecord {
  product_id: string;
  business_id: string;
  featured: boolean;
  created_at: Date;
  distance_m: string | number | null;
  image_width: number | null;
  engagement: string | null;
}

interface FeaturedRecord {
  product_id: string;
  name: string;
  price_minor: string | null;
  currency: string;
  status: string;
  created_at: Date;
  business_id: string;
  business_name: string;
  total: string;
}

interface CardActionTotalsRecord {
  likes: string;
  wishlists: string;
  rates: string;
  gifts: string;
  create_events: string;
  shares: string;
  visits: string;
  products: string;
}

interface CardActionRecord {
  product_id: string;
  name: string;
  status: string;
  featured: boolean;
  business_id: string;
  business_name: string;
  likes: string;
  wishlists: string;
  rates: string;
  gifts: string;
  create_events: string;
  shares: string;
  visits: string;
  last_aggregated_at: Date | null;
}

/**
 * The counter a `sortBy` names, as a column of `product_stats`.
 *
 * An allow-list keyed on the contract's own enum rather than an interpolation
 * of whatever arrived: the value reaches an `ORDER BY`, which cannot be a bind
 * parameter, and CLAUDE.md's "no string-built SQL" is absolute. `satisfies`
 * makes a new counter in `CARD_ACTION_COLUMNS` a compile error here rather than
 * a sort that silently falls back.
 */
const CARD_ACTION_SORT_COLUMNS = {
  likes: 'likes',
  wishlists: 'wishlists',
  rates: 'rates',
  gifts: 'gifts',
  createEvents: 'create_events',
  shares: 'shares',
  visits: 'visits',
} as const satisfies Record<CardActionColumn, string>;

interface CardRecord {
  product_id: string;
  product_slug: string;
  name: string;
  price_minor: string | null;
  currency: string;
  stock_status: string;
  featured: boolean;
  product_url: string | null;
  business_id: string;
  business_name: string;
  business_slug: string;
  business_website: string | null;
  image_id: string | null;
}

/**
 * "This listing has shut for good" (`BIZ-1`, feature map §7), as a predicate
 * over `b`.
 *
 * Only an `approved` closure counts, as in the hours engine
 * (`HoursService`): a `requested` one is the business asking, and a
 * `reopened` one is over. It takes effect on its first day in the listing's
 * own zone, so a shop closing "from 1 November" in Tokyo leaves the feed at
 * Tokyo midnight. In both queries: `cards` re-reads it, so a closure
 * approved while an ordering is cached removes the card from the next page.
 */
const PERMANENTLY_CLOSED = `EXISTS (
  SELECT 1 FROM business_closures bc
   WHERE bc.business_id = b.id
     AND bc.kind = 'permanent'
     AND bc.status = 'approved'
     AND bc.starts_on <= (now() AT TIME ZONE coalesce(b.timezone, 'UTC'))::date
)`;

/** The candidate query's category filter: the subtree when given, else the one id, else none. */
export function categoryFilterOf(query: FeedCandidateQuery): string[] | null {
  if (query.categoryIds !== undefined && query.categoryIds.length > 0)
    return [...query.categoryIds];
  return query.categoryId === undefined ? null : [query.categoryId];
}

@Injectable()
export class ProductFeedSource implements ProductFeedPort {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async candidates(query: FeedCandidateQuery): Promise<FeedCandidateRow[]> {
    const rows = await this.dataSource.manager.query<CandidateRecord[]>(
      `
      WITH centre AS (
        SELECT CASE
          WHEN $1::double precision IS NULL THEN NULL
          ELSE ST_SetSRID(ST_MakePoint($1::double precision, $2::double precision), ${GEO_SRID})::geography
        END AS point
      )
      SELECT p.id                                   AS product_id,
             p.business_id                          AS business_id,
             p.featured                             AS featured,
             p.created_at                           AS created_at,
             CASE
               WHEN centre.point IS NULL OR b.geom IS NULL THEN NULL
               ELSE ST_Distance(b.geom::geography, centre.point)
             END                                    AS distance_m,
             m.width                                AS image_width,
             (
               coalesce(s.likes, 0) + coalesce(s.wishlists, 0) + coalesce(s.create_events, 0)
             )::text                                AS engagement
        FROM products p
        JOIN businesses b ON b.id = p.business_id
        CROSS JOIN centre
        LEFT JOIN product_stats s ON s.product_id = p.id
        LEFT JOIN media m ON m.id = p.images[1] AND m.status = 'approved'
       WHERE p.status = ANY($3::text[])
         AND b.status = ANY($4::text[])
         AND array_length(p.images, 1) >= 1
         AND p.stock_status <> ALL($8::text[])
         AND NOT ${PERMANENTLY_CLOSED}
         AND ($5::uuid[] IS NULL OR p.category_id = ANY($5::uuid[]))
         AND (
           centre.point IS NULL
           OR (b.geom IS NOT NULL AND ST_DWithin(b.geom::geography, centre.point, $6::double precision))
         )
       ORDER BY p.featured DESC, p.created_at DESC, p.id DESC
       LIMIT $7
      `,
      [
        query.anchor?.longitude ?? null,
        query.anchor?.latitude ?? null,
        [...PUBLIC_PRODUCT_STATUSES],
        [...PUBLIC_BUSINESS_STATUSES],
        categoryFilterOf(query),
        query.anchor === null ? null : query.anchor.radiusKm * METRES_PER_KM,
        query.limit,
        [...FEED_HIDDEN_STOCK_STATUSES],
      ],
    );

    return rows.map((row) => ({
      productId: row.product_id,
      businessId: row.business_id,
      featured: row.featured,
      createdAt: row.created_at,
      distanceKm: row.distance_m === null ? null : Number(row.distance_m) / METRES_PER_KM,
      imageWidth: row.image_width,
      // `bigint` reaches the driver as a string; the sum of three counters is
      // far inside the safe range, and it is cast to `text` above so the
      // conversion is explicit rather than driver-dependent.
      engagement: Number(row.engagement ?? '0'),
    }));
  }

  async categoriesInUse(): Promise<string[]> {
    const rows = await this.dataSource.manager.query<{ category_id: string }[]>(
      `
      SELECT DISTINCT p.category_id AS category_id
        FROM products p
        JOIN businesses b ON b.id = p.business_id
       WHERE p.category_id IS NOT NULL
         AND p.status = ANY($1::text[])
         AND b.status = ANY($2::text[])
         AND array_length(p.images, 1) >= 1
         AND p.stock_status <> ALL($3::text[])
         AND NOT ${PERMANENTLY_CLOSED}
      `,
      [
        [...PUBLIC_PRODUCT_STATUSES],
        [...PUBLIC_BUSINESS_STATUSES],
        [...FEED_HIDDEN_STOCK_STATUSES],
      ],
    );
    return rows.map((row) => row.category_id);
  }

  async cards(productIds: readonly string[]): Promise<Map<string, FeedCardRow>> {
    if (productIds.length === 0) return new Map();

    const rows = await this.dataSource.manager.query<CardRecord[]>(
      `
      SELECT p.id           AS product_id,
             p.slug         AS product_slug,
             p.name         AS name,
             p.price_minor  AS price_minor,
             p.currency     AS currency,
             p.stock_status AS stock_status,
             p.featured     AS featured,
             p.url          AS product_url,
             b.id           AS business_id,
             b.name         AS business_name,
             b.slug         AS business_slug,
             b.website      AS business_website,
             p.images[1]    AS image_id
        FROM products p
        JOIN businesses b ON b.id = p.business_id
       WHERE p.id = ANY($1::uuid[])
         AND p.status = ANY($2::text[])
         AND b.status = ANY($3::text[])
         AND p.stock_status <> ALL($4::text[])
         AND NOT ${PERMANENTLY_CLOSED}
      `,
      [
        [...productIds],
        [...PUBLIC_PRODUCT_STATUSES],
        [...PUBLIC_BUSINESS_STATUSES],
        [...FEED_HIDDEN_STOCK_STATUSES],
      ],
    );

    return new Map(
      rows.map((row) => [
        row.product_id,
        {
          productId: row.product_id,
          productSlug: row.product_slug,
          name: row.name,
          priceMinor: toMinor(row.price_minor),
          currency: row.currency,
          stockStatus: row.stock_status as StockStatus,
          featured: row.featured,
          productUrl: row.product_url,
          businessId: row.business_id,
          businessName: row.business_name,
          businessSlug: row.business_slug,
          businessWebsite: row.business_website,
          imageId: row.image_id,
        },
      ]),
    );
  }

  /**
   * Every product holding paid placement — the §40 console's list.
   *
   * `count(*) OVER ()` rather than a second `SELECT`: the total and the page
   * come from one scan of the same predicate, so a product featured between two
   * statements cannot make the count disagree with the rows beneath it.
   *
   * No status filter — see the port: `products_featured_check` already makes
   * `featured` imply `active`, so there is nothing for one to exclude.
   */
  async featured(
    query: FeaturedProductQuery,
  ): Promise<{ items: FeaturedProductRow[]; total: number }> {
    const rows = await this.dataSource.manager.query<FeaturedRecord[]>(
      `
      SELECT p.id          AS product_id,
             p.name        AS name,
             p.price_minor AS price_minor,
             p.currency    AS currency,
             p.status      AS status,
             p.created_at  AS created_at,
             b.id          AS business_id,
             b.name        AS business_name,
             count(*) OVER ()::text AS total
        FROM products p
        JOIN businesses b ON b.id = p.business_id
       WHERE p.featured
         AND ($1::uuid IS NULL OR p.business_id = $1)
       ORDER BY p.created_at DESC, p.id DESC
       LIMIT $2 OFFSET $3
      `,
      [query.businessId ?? null, query.limit, query.offset],
    );

    return {
      items: rows.map((row) => ({
        productId: row.product_id,
        name: row.name,
        businessId: row.business_id,
        businessName: row.business_name,
        priceMinor: toMinor(row.price_minor),
        currency: row.currency,
        status: row.status,
        createdAt: row.created_at,
      })),
      // Zero rows means zero total: the window function produced none to read.
      total: Number(rows[0]?.total ?? '0'),
    };
  }

  async cardActions(
    query: CardActionQuery,
  ): Promise<{ totals: CardActionTotals; items: CardActionProduct[] }> {
    /*
     * The column name is looked up, never interpolated from the argument. It
     * still cannot be a bind parameter — PostgreSQL will not plan `ORDER BY $1`
     * as a column — so the lookup is the whole of the safety, and the
     * `satisfies` above is what keeps it total.
     */
    const sortColumn = CARD_ACTION_SORT_COLUMNS[query.sortBy];

    /*
     * Two statements rather than one with a window function.
     *
     * The totals are over every `product_stats` row and the leaderboard is the
     * top `limit` of them joined to two other tables; expressing both at once
     * would mean either summing after the join (wrong — a product with no
     * listing row would drop out of the total) or a CTE whose only purpose is
     * to be counted. Two reads of a small table is the cheaper and the clearer
     * of the two.
     */
    const [totals] = await this.dataSource.manager.query<CardActionTotalsRecord[]>(
      `
      SELECT coalesce(sum(likes), 0)::text         AS likes,
             coalesce(sum(wishlists), 0)::text     AS wishlists,
             coalesce(sum(rates), 0)::text         AS rates,
             coalesce(sum(gifts), 0)::text         AS gifts,
             coalesce(sum(create_events), 0)::text AS create_events,
             coalesce(sum(shares), 0)::text        AS shares,
             coalesce(sum(visits), 0)::text        AS visits,
             count(*)::text                        AS products
        FROM product_stats
      `,
    );

    const rows = await this.dataSource.manager.query<CardActionRecord[]>(
      `
      SELECT p.id                  AS product_id,
             p.name                AS name,
             p.status              AS status,
             p.featured            AS featured,
             b.id                  AS business_id,
             b.name                AS business_name,
             s.likes::text         AS likes,
             s.wishlists::text     AS wishlists,
             s.rates::text         AS rates,
             s.gifts::text         AS gifts,
             s.create_events::text AS create_events,
             s.shares::text        AS shares,
             s.visits::text        AS visits,
             s.last_aggregated_at  AS last_aggregated_at
        FROM product_stats s
        JOIN products p   ON p.id = s.product_id
        JOIN businesses b ON b.id = p.business_id
       ORDER BY s.${sortColumn} DESC, p.id DESC
       LIMIT $1
      `,
      [query.limit],
    );

    return {
      totals: {
        likes: count(totals?.likes),
        wishlists: count(totals?.wishlists),
        rates: count(totals?.rates),
        gifts: count(totals?.gifts),
        createEvents: count(totals?.create_events),
        shares: count(totals?.shares),
        visits: count(totals?.visits),
        products: count(totals?.products),
      },
      items: rows.map((row) => ({
        productId: row.product_id,
        name: row.name,
        businessId: row.business_id,
        businessName: row.business_name,
        status: row.status,
        featured: row.featured,
        likes: count(row.likes),
        wishlists: count(row.wishlists),
        rates: count(row.rates),
        gifts: count(row.gifts),
        createEvents: count(row.create_events),
        shares: count(row.shares),
        visits: count(row.visits),
        lastAggregatedAt: row.last_aggregated_at?.toISOString() ?? null,
      })),
    };
  }
}

/**
 * A `bigint` column as a number.
 *
 * `node-postgres` hands back `bigint` as a string — deliberately, because the
 * type is wider than a double — and these counters are action tallies that will
 * not approach `Number.MAX_SAFE_INTEGER` in this platform's lifetime. Absent is
 * zero, which is what an empty `sum()` means.
 */
function count(value: string | undefined): number {
  return value === undefined ? 0 : Number(value);
}
