/**
 * Every statement that touches the three product tables (`BIZ-3`, `HOME-6`).
 *
 * The `BusinessStore` arrangement, and its four rules hold here unchanged:
 * explicit SQL only where the ORM has no expression, every value a bind
 * parameter, every `UPDATE … RETURNING` wrapped in a CTE so what TypeORM
 * executes is a `SELECT`, and an `EntityManager` per call so a write can share
 * a transaction with its `admin_audit` row.
 *
 * Two things are specific to this table and worth reading before changing
 * anything.
 *
 * ## `bigint` is a string on the way out, and that is not a nuisance to paper over
 *
 * `price_minor` and all seven counters are `int8`, which `node-postgres` hands
 * back as a `string` because a JavaScript `number` cannot hold every one of
 * them. A TypeORM transformer returning `number` would be a silent precision
 * loss on exactly the currencies the `bigint` was chosen for. So the entity
 * keeps `string`, this file is the only place it becomes a number, and
 * {@link toMinor} refuses anything outside the safe integer range rather than
 * rounding it — CLAUDE.md's "float money" prohibition, enforced on the read
 * path as well as the write one.
 *
 * ## The aggregate moves the totals by a delta, not by what it just counted
 *
 * {@link applyDailyCounts} overwrites one day's row with the recomputed counts
 * and moves `product_stats` by the *difference* between that row's old and new
 * values — so running it twice for the same day moves the totals by zero. A
 * totals row incremented by "the counts I just read" would double every time a
 * worker died mid-run, and BullMQ gives every job five attempts.
 *
 * Both halves are one `UPDATE … FROM` statement so no window opens between
 * reading the old day and writing the new one. The row it targets is created
 * by a separate statement first, and that separation is **not** tidiness: CTEs
 * in one statement all see the same snapshot, so a `product_stats` row inserted
 * in a CTE is invisible to an `UPDATE` in the same statement, and the update
 * would silently affect nothing on a product's very first roll-up.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In, type EntityManager } from 'typeorm';
import {
  PUBLIC_BUSINESS_STATUSES,
  PUBLIC_PRODUCT_STATUSES,
  type ProductSearchQuery,
  type ProductStatField,
  type ProductStats,
  type ProductStatus,
} from '@jeiger/contracts';

import { PRODUCT_COUNTER_FIELDS, PRODUCT_COUNTERS } from './product.constants.js';
import { ProductStatsDailyRow, ProductStatsRow } from './entities/product-stats.entity.js';
import { ProductRow } from './entities/product.entity.js';

/** What a catalogue listing narrows by. Every field optional and ANDed. */
export interface ProductListFilter {
  readonly businessId?: string | undefined;
  readonly status?: ProductStatus | undefined;
  readonly featured?: boolean | undefined;
  readonly categoryId?: string | undefined;
  /** Case-insensitive substring on the name — the trigram index answers it. */
  readonly query?: string | undefined;
  readonly limit: number;
  readonly offset: number;
}

/** One Theme-search hit, before the controller shapes it into a `ProductSummary`. */
export interface ProductSearchRow {
  readonly id: string;
  readonly businessId: string;
  readonly businessName: string;
  readonly slug: string;
  readonly name: string;
  readonly priceMinor: string | null;
  readonly currency: string;
  readonly images: string[];
  readonly stockStatus: string;
  readonly featured: boolean;
}

/**
 * One day's counts, as the aggregate job recomputed them from Cassandra.
 *
 * Keyed by the contracts field name (`createEvents`), never by the SQL column
 * (`create_events`); `PRODUCT_COUNTERS` is the one place the two are mapped.
 */
export type DailyCounts = Readonly<Record<ProductStatField, number>>;

export const ZERO_COUNTS: DailyCounts = Object.freeze(
  Object.fromEntries(PRODUCT_COUNTER_FIELDS.map((field) => [field, 0])) as Record<
    ProductStatField,
    number
  >,
);

@Injectable()
export class ProductStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /*
   * ----------------------------------------------------------------- products
   */

  async findById(id: string, manager?: EntityManager): Promise<ProductRow | undefined> {
    return (
      (await this.manager(manager).getRepository(ProductRow).findOne({ where: { id } })) ??
      undefined
    );
  }

  async findBySlug(
    businessId: string,
    slug: string,
    manager?: EntityManager,
  ): Promise<ProductRow | undefined> {
    return (
      (await this.manager(manager)
        .getRepository(ProductRow)
        .findOne({ where: { businessId, slug } })) ?? undefined
    );
  }

  /** Whether a slug is taken *within this business*, ignoring one product. */
  async slugTaken(
    businessId: string,
    slug: string,
    exceptId?: string,
    manager?: EntityManager,
  ): Promise<boolean> {
    const rows = await this.manager(manager).query<{ id: string }[]>(
      `SELECT id FROM products
        WHERE business_id = $1 AND slug = $2 AND ($3::uuid IS NULL OR id <> $3)
        LIMIT 1`,
      [businessId, slug, exceptId ?? null],
    );
    return rows.length > 0;
  }

  /**
   * Several products at once — the search indexer's read.
   *
   * A map rather than an array, for the reason `BusinessStore.findManyWithPins`
   * returns one: the caller has a batch of ids and has to know which found
   * nothing, and a positional array makes a missing row a silent shift.
   */
  async findManyByIds(
    ids: readonly string[],
    manager?: EntityManager,
  ): Promise<Map<string, ProductRow>> {
    if (ids.length === 0) return new Map();
    const rows = await this.manager(manager)
      .getRepository(ProductRow)
      .find({ where: { id: In([...ids]) } });
    return new Map(rows.map((row) => [row.id, row]));
  }

  /**
   * A page of product ids, ordered by id, for a full reindex.
   *
   * Keyset on the primary key, for the reasons `BusinessStore.scanIds` records:
   * an `OFFSET` walk re-scans its own prefix on every page, and a walk that is
   * not stable under concurrent writes would leave the reindex's stale sweep
   * deleting live documents.
   *
   * Every status is returned. What belongs in the index is `load`'s decision,
   * and a scan that filtered would leave an archived product with nothing to
   * notice that it should be removed.
   */
  async scanIds(after: string | null, limit: number, manager?: EntityManager): Promise<string[]> {
    const rows = await this.manager(manager)
      .getRepository(ProductRow)
      .createQueryBuilder('product')
      .select('product.id', 'id')
      .where(after === null ? '1 = 1' : 'product.id > :after', { after })
      .orderBy('product.id', 'ASC')
      .limit(limit)
      .getRawMany<{ id: string }>();

    return rows.map((row) => row.id);
  }

  /**
   * Every product id of one listing, any status, for search's fan-out when the
   * listing itself changes (PRD §12 q69, TASK-257). Bounded by
   * `product.max_per_business` plus the archived rows.
   */
  async idsForBusiness(businessId: string, manager?: EntityManager): Promise<string[]> {
    const rows = await this.manager(manager).query<{ id: string }[]>(
      `SELECT id FROM products WHERE business_id = $1 ORDER BY id`,
      [businessId],
    );
    return rows.map((row) => row.id);
  }

  /**
   * How many products this business holds, against `product.max_per_business`.
   *
   * `archived` is excluded: a business that retires a product should not be
   * permanently poorer for having sold it, and the row survives only because
   * events, gifts and wishlists point at it.
   */
  async countForBusiness(businessId: string, manager?: EntityManager): Promise<number> {
    const rows = await this.manager(manager).query<{ count: string }[]>(
      `SELECT count(*)::text AS count FROM products
        WHERE business_id = $1 AND status <> 'archived'`,
      [businessId],
    );
    return Number(rows[0]?.count ?? '0');
  }

  /** How many of this business's products are featured right now. */
  async countFeatured(
    businessId: string,
    exceptId?: string,
    manager?: EntityManager,
  ): Promise<number> {
    const rows = await this.manager(manager).query<{ count: string }[]>(
      `SELECT count(*)::text AS count FROM products
        WHERE business_id = $1 AND featured AND ($2::uuid IS NULL OR id <> $2)`,
      [businessId, exceptId ?? null],
    );
    return Number(rows[0]?.count ?? '0');
  }

  async insert(
    row: Partial<ProductRow> & { businessId: string; slug: string; name: string; currency: string },
    manager?: EntityManager,
  ): Promise<ProductRow> {
    const repository = this.manager(manager).getRepository(ProductRow);
    return repository.save(repository.create(row));
  }

  /**
   * Patch a product.
   *
   * The repository rather than explicit SQL: there is no expression here the
   * ORM cannot write, and hand-rolling it would lose the entity's column
   * mapping for eleven columns.
   */
  async update(
    id: string,
    patch: Partial<ProductRow>,
    manager?: EntityManager,
  ): Promise<ProductRow | undefined> {
    const repository = this.manager(manager).getRepository(ProductRow);
    await repository.update({ id }, patch);
    return (await repository.findOne({ where: { id } })) ?? undefined;
  }

  /**
   * Un-feature every product of a business.
   *
   * Not reachable from a route: it is what the `masonry.featured.buy` grant
   * going away would need, and what an administrator suspending a listing runs.
   * Returns the count so the caller can audit it.
   */
  async clearFeatured(businessId: string, manager?: EntityManager): Promise<number> {
    const rows = await this.manager(manager).query<{ id: string }[]>(
      `WITH updated AS (
         UPDATE products SET featured = false, updated_at = now()
          WHERE business_id = $1 AND featured
          RETURNING id
       ) SELECT id FROM updated`,
      [businessId],
    );
    return rows.length;
  }

  /** One page of products for the dashboard and the §40 queue. */
  /**
   * P91 · `INT-1`: active products on **published** listings, keyset on the
   * primary key — the public Products API's page (or, with `ids`, one row).
   */
  async publicPage(
    query: {
      readonly after: string | null;
      readonly limit: number;
      readonly ids?: readonly string[] | undefined;
      readonly businessId?: string | undefined;
      readonly categoryId?: string | undefined;
    },
    manager?: EntityManager,
  ): Promise<ProductRow[]> {
    const builder = this.manager(manager)
      .getRepository(ProductRow)
      .createQueryBuilder('p')
      .innerJoin('businesses', 'b', 'b.id = p.business_id AND b.status IN (:...businessStatuses)', {
        businessStatuses: [...PUBLIC_BUSINESS_STATUSES],
      })
      .where('p.status IN (:...statuses)', { statuses: [...PUBLIC_PRODUCT_STATUSES] })
      .orderBy('p.id', 'ASC')
      .take(query.limit);
    if (query.ids !== undefined) builder.andWhere('p.id IN (:...ids)', { ids: [...query.ids] });
    if (query.after !== null) builder.andWhere('p.id > :after', { after: query.after });
    if (query.businessId !== undefined) {
      builder.andWhere('p.business_id = :businessId', { businessId: query.businessId });
    }
    if (query.categoryId !== undefined) {
      builder.andWhere('p.category_id = :categoryId', { categoryId: query.categoryId });
    }
    return builder.getMany();
  }

  async list(
    filter: ProductListFilter,
    manager?: EntityManager,
  ): Promise<{ items: ProductRow[]; total: number }> {
    const query = this.manager(manager)
      .getRepository(ProductRow)
      .createQueryBuilder('p')
      .orderBy('p.created_at', 'DESC')
      .addOrderBy('p.id', 'DESC')
      .take(filter.limit)
      .skip(filter.offset);

    if (filter.businessId !== undefined) {
      query.andWhere('p.business_id = :businessId', { businessId: filter.businessId });
    }
    if (filter.status !== undefined)
      query.andWhere('p.status = :status', { status: filter.status });
    if (filter.featured !== undefined) {
      query.andWhere('p.featured = :featured', { featured: filter.featured });
    }
    if (filter.categoryId !== undefined) {
      query.andWhere('p.category_id = :categoryId', { categoryId: filter.categoryId });
    }
    if (filter.query !== undefined) {
      query.andWhere('p.name ILIKE :pattern', { pattern: `%${escapeLike(filter.query)}%` });
    }

    const [items, total] = await query.getManyAndCount();
    return { items, total };
  }

  /*
   * ------------------------------------------------------------- Theme search
   */

  /**
   * `BIZ-3`'s "feeds … Theme search", and `EVT-5`'s product picker.
   *
   * **Postgres today, `product_index` at P21.** `ProductSearchQuery` is fixed in
   * `@jeiger/contracts` so neither the caller nor the response shape changes
   * when it moves.
   *
   * Three properties of the `WHERE` clause matter more than the ranking:
   *
   * - **Only `active` products of `published` businesses.** A draft product, a
   *   product awaiting moderation and every product of a listing that has not
   *   cleared the §8 queue are absent — not merely unranked. The join to
   *   `businesses` is what enforces the second half, and leaving it out would
   *   surface an unapproved listing's catalogue through a search box.
   * - **Text matches the name, the description or a tag**, because a Theme is
   *   usually remembered by a word on the card rather than by its exact name.
   * - **Featured first, then similarity, then recency.** A stable, explainable
   *   order. The masonry's *own* ranking is P23's and is a different question
   *   with a per-region seed; this is a search result list.
   */
  async search(
    query: ProductSearchQuery,
    limit: number,
    offset: number,
    manager?: EntityManager,
  ): Promise<ProductSearchRow[]> {
    const text = query.q ?? null;
    const tags = query.tags === undefined || query.tags.length === 0 ? null : [...query.tags];

    return this.manager(manager).query<ProductSearchRow[]>(
      `
      SELECT p.id                AS "id",
             p.business_id       AS "businessId",
             b.name              AS "businessName",
             p.slug              AS "slug",
             p.name              AS "name",
             p.price_minor       AS "priceMinor",
             p.currency          AS "currency",
             p.images            AS "images",
             p.stock_status      AS "stockStatus",
             p.featured          AS "featured"
        FROM products p
        JOIN businesses b ON b.id = p.business_id
       WHERE p.status = ANY($1::text[])
         AND b.status = ANY($2::text[])
         AND ($3::uuid IS NULL OR p.business_id = $3)
         AND ($4::uuid IS NULL OR p.category_id = $4)
         AND ($5::text[] IS NULL OR p.tags && $5::text[])
         AND ($6::boolean IS NOT TRUE OR p.featured)
         AND (
           $7::text IS NULL
           OR p.name ILIKE '%' || $7 || '%'
           OR p.description ILIKE '%' || $7 || '%'
           OR EXISTS (SELECT 1 FROM unnest(p.tags) AS tag WHERE tag ILIKE '%' || $7 || '%')
         )
       ORDER BY p.featured DESC,
                CASE WHEN $7::text IS NULL THEN 0 ELSE similarity(p.name, $7) END DESC,
                p.created_at DESC,
                p.id DESC
       LIMIT $8 OFFSET $9
      `,
      [
        [...PUBLIC_PRODUCT_STATUSES],
        [...PUBLIC_BUSINESS_STATUSES],
        query.businessId ?? null,
        query.categoryId ?? null,
        tags,
        query.featuredOnly ?? false,
        text === null ? null : escapeLike(text),
        limit,
        offset,
      ],
    );
  }

  /*
   * ------------------------------------------------------------------- counters
   */

  async statsFor(productId: string, manager?: EntityManager): Promise<ProductStats | undefined> {
    const row = await this.manager(manager)
      .getRepository(ProductStatsRow)
      .findOne({ where: { productId } });
    return row === null ? undefined : toStats(row);
  }

  async dailyFor(
    productId: string,
    day: string,
    manager?: EntityManager,
  ): Promise<DailyCounts | undefined> {
    const row = await this.manager(manager)
      .getRepository(ProductStatsDailyRow)
      .findOne({ where: { productId, day } });
    return row === null ? undefined : toCounts(row);
  }

  /**
   * Write one day's recomputed counts and move the totals by the difference.
   *
   * Two statements, deliberately, and the caller runs them in one transaction.
   *
   *  1. Make sure the product has a `product_stats` row. `ON CONFLICT DO
   *     NOTHING`, so this is a no-op every time but the first. It cannot be a
   *     CTE of the statement below — every CTE in one statement reads the same
   *     snapshot, so the row would not exist as far as that `UPDATE` is
   *     concerned and the very first roll-up of every product would update
   *     nothing at all.
   *  2. Upsert the day (an **overwrite**, so a re-run recomputes to the same
   *     numbers) and move each total by `new − previous` in the same statement.
   *     `previous` reads the pre-statement snapshot, which is exactly what makes
   *     the delta right: a data-modifying CTE never sees its own effects.
   *
   * `GREATEST(…, 0)` on the totals is the last line of defence for the
   * migration's property 8. A total is only ever the sum of days, but this is
   * the one place arithmetic touches a shared row, and a negative counter would
   * surface as a card showing −3 likes rather than as an error.
   *
   * Column names come from {@link PRODUCT_COUNTERS} — a list this codebase
   * wrote. Every *value* is a bind parameter.
   */
  async applyDailyCounts(
    productId: string,
    day: string,
    counts: DailyCounts,
    manager?: EntityManager,
  ): Promise<void> {
    const run = this.manager(manager);
    const columns = PRODUCT_COUNTER_FIELDS.map((field) => PRODUCT_COUNTERS[field]);

    await run.query(
      `INSERT INTO product_stats (product_id) VALUES ($1) ON CONFLICT (product_id) DO NOTHING`,
      [productId],
    );

    // $1 product_id, $2 day, then one parameter per counter, in field order.
    const values = columns.map((_column, index) => `$${index + 3}::bigint`).join(', ');

    await run.query(
      `
      WITH previous AS (
        SELECT ${columns.map((column) => `coalesce(d.${column}, 0) AS ${column}`).join(', ')}
          FROM (SELECT 1) AS anchor
          LEFT JOIN product_stats_daily d ON d.product_id = $1 AND d.day = $2::date
      ),
      written AS (
        INSERT INTO product_stats_daily (product_id, day, ${columns.join(', ')}, updated_at)
        VALUES ($1, $2::date, ${values}, now())
        ON CONFLICT (product_id, day) DO UPDATE
           SET ${columns.map((column) => `${column} = EXCLUDED.${column}`).join(', ')},
               updated_at = now()
        RETURNING ${columns.join(', ')}
      )
      UPDATE product_stats s
         SET ${columns
           .map((column) => `${column} = GREATEST(s.${column} + w.${column} - p.${column}, 0)`)
           .join(', ')},
             last_aggregated_at = now()
        FROM written w CROSS JOIN previous p
       WHERE s.product_id = $1
      `,
      [productId, day, ...PRODUCT_COUNTER_FIELDS.map((field) => counts[field])],
    );
  }
}

/*
 * ---------------------------------------------------------------------------
 * Conversions at the edge
 * ---------------------------------------------------------------------------
 */

/**
 * An `int8` string as a number, or a throw.
 *
 * Not a bare `Number(value)`, which turns `9007199254740993` into
 * `9007199254740992` without a word. A price or a counter beyond the safe range
 * is a bug upstream, and reporting it is better than serving a number that is
 * quietly wrong — money in particular (CLAUDE.md, "float money").
 */
export function toMinor(value: string | null): number | null {
  if (value === null) return null;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new RangeError(`${value} is outside the range this API can represent exactly.`);
  }
  return parsed;
}

/** The seven counters of a stats row, as numbers keyed by contract field. */
function toCounts(row: ProductStatsRow | ProductStatsDailyRow): DailyCounts {
  return Object.fromEntries(
    PRODUCT_COUNTER_FIELDS.map((field) => [field, Number(row[field] ?? '0')]),
  ) as unknown as DailyCounts;
}

function toStats(row: ProductStatsRow): ProductStats {
  return {
    productId: row.productId,
    ...toCounts(row),
    lastAggregatedAt: row.lastAggregatedAt?.toISOString() ?? null,
  };
}

/**
 * Neutralise `LIKE`'s wildcards in caller-supplied text.
 *
 * The value is a bind parameter, so this is not an injection guard — it is a
 * *correctness* one. Without it a search for `50%` matches every product on the
 * platform, and one for `_` matches every product with at least one character.
 */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/gu, (character) => `\\${character}`);
}
