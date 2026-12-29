/**
 * Every statement that touches the nine business tables (`BIZ-*`, `VER-2`).
 *
 * The `LocationStore` and `CategoryStore` arrangement: the SQL lives in one
 * class so the services above it read as rules, audit and events. It is not
 * exported from the module — a module that could reach this would be writing
 * `businesses` from outside this folder, which is the thing CLAUDE.md's module
 * rule forbids.
 *
 * **Explicit SQL where the ORM has no expression, the repository where it
 * does.** The pin is a PostGIS `geometry` written with `ST_SetSRID(ST_MakePoint
 * (…))` and read as two floats with `ST_Y`/`ST_X`; the venue radius search is
 * `ST_DWithin` over a `::geography` cast, which is the form PostGIS can answer
 * from the GIST index. Everything else — a listing by id, a queue page, an
 * upsert of one attribute answer — is the repository, because writing it by
 * hand would buy nothing and lose the entity's column mapping.
 *
 * **Every value is a bind parameter.** CLAUDE.md: "parameterized queries only".
 * The only things interpolated into a statement here are `$n` placeholders and
 * column lists this file wrote itself.
 *
 * **Every `UPDATE`/`DELETE … RETURNING` is wrapped in a CTE**, so what TypeORM
 * executes is a `SELECT`. Its PostgreSQL driver answers `[rows, rowCount]` for
 * an `UPDATE` and bare `rows` for a `SELECT`, so an unwrapped statement hands
 * back an array whose first element is an array — which reads as a row until
 * something touches a field on it. `LocationStore`'s header records the
 * integration failure that established this.
 *
 * The store takes an `EntityManager` per call rather than holding one, so a
 * write can run inside the same transaction as its `admin_audit` row — the rule
 * CLAUDE.md states for every admin mutation.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In, type EntityManager } from 'typeorm';
import {
  PUBLIC_BUSINESS_STATUSES,
  type BusinessReportKind,
  type BusinessReportStatus,
  type BusinessStatus,
  type BusinessSubmissionKind,
  type Coordinates,
  type DatedHours,
  type HoursClosure,
  type SubmissionStatus,
  type LicenceDetails,
  type VerificationKind,
  type VerificationStatus,
  type VerificationSubjectType,
} from '@jeiger/contracts';

import { BusinessRow } from './entities/business.entity.js';
import { BusinessAttributeValueRow } from './entities/business-attribute-value.entity.js';
import { BusinessCategoryRow } from './entities/business-category.entity.js';
import { BusinessClosureRow } from './entities/business-closure.entity.js';
import { BusinessReportRow } from './entities/business-report.entity.js';
import { BusinessSpecialHoursRow } from './entities/business-special-hours.entity.js';
import { BusinessSubmissionRow } from './entities/business-submission.entity.js';
import { HolidayTemplateDateRow, HolidayTemplateRow } from './entities/holiday-template.entity.js';
import { VerificationRow } from './entities/verification.entity.js';
import { GEO_SRID } from './business.constants.js';

/** A listing plus the pin the ORM never selects. */
export interface BusinessWithPin {
  readonly row: BusinessRow;
  readonly coordinates: Coordinates | null;
}

/** What a listing search narrows by. Every field is optional and ANDed. */
export interface BusinessListFilter {
  readonly status?: BusinessStatus | undefined;
  readonly ownerUserId?: string | undefined;
  readonly locationId?: string | undefined;
  readonly categoryId?: string | undefined;
  readonly venueCapable?: boolean | undefined;
  readonly claimed?: boolean | undefined;
  /** Case-insensitive substring on the name — the trigram index answers it. */
  readonly query?: string | undefined;
  readonly limit: number;
  readonly offset: number;
}

/** One venue-search hit, before category eligibility filters it. */
export interface VenueCandidate {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly coordinates: Coordinates | null;
  readonly distanceM: number | null;
  readonly venueCapacity: number | null;
  readonly venuePricing: unknown;
  readonly priceLevel: number | null;
  readonly createdAt: Date;
  readonly claimedAt: Date | null;
  readonly verifiedAt: Date | null;
  readonly licenseVerifiedAt: Date | null;
  readonly categoryIds: string[];
  /** P44: what the availability hint is evaluated against. */
  readonly venueAvailability: unknown;
  readonly timezone: string | null;
  readonly locationId: string | null;
}

export interface VenueSearchQuery {
  readonly text?: string | undefined;
  readonly center?: Coordinates | undefined;
  readonly radiusM?: number | undefined;
  readonly minCapacity?: number | undefined;
  readonly categoryId?: string | undefined;
  /**
   * P44. Exactly these listings, in this order — the ids `business_index`
   * matched. The row filters (venue-capable, published) still apply, so an
   * index document one CDC delivery behind its row cannot resurrect a listing.
   */
  readonly ids?: readonly string[] | undefined;
  readonly limit: number;
  readonly offset: number;
}

/** The half of a listing the duplicate-detection engine compares against. */
export interface DuplicateRow {
  readonly id: string;
  readonly name: string;
  readonly coordinates: Coordinates | null;
  readonly phone: string | null;
  /** TASK-266: a `pending` listing is somebody's unreviewed add, not a public one. */
  readonly status: BusinessStatus;
}

interface PinRow {
  lat: number | null;
  lon: number | null;
}

/**
 * The ceiling on {@link BusinessStore.activityEntityIds}.
 *
 * A bound on one query's cost rather than a product rule — the same posture
 * `MAX_AUDIT_PAGE` takes — so it is a constant and not a `config` row. Sized
 * above `product.max_per_business` (500) plus every queue row a listing can
 * accumulate.
 */
export const ACTIVITY_ENTITY_LIMIT = 1_000;

/** A listing as a gated request sees it (`subjectOf`). */
export interface BusinessSubject {
  /** `null` while the listing is unclaimed. */
  readonly ownerUserId: string | null;
  readonly categoryIds: readonly string[];
}

@Injectable()
export class BusinessStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /*
   * ----------------------------------------------------------------- listings
   */

  async findById(id: string, manager?: EntityManager): Promise<BusinessRow | undefined> {
    return (
      (await this.manager(manager).getRepository(BusinessRow).findOne({ where: { id } })) ??
      undefined
    );
  }

  async findBySlug(slug: string, manager?: EntityManager): Promise<BusinessRow | undefined> {
    return (
      (await this.manager(manager).getRepository(BusinessRow).findOne({ where: { slug } })) ??
      undefined
    );
  }

  /**
   * The pin, as `{latitude, longitude}`.
   *
   * A separate read because `geom` is `select: false` on the entity: every other
   * query would otherwise carry a WKB blob it never looks at, and decoding it in
   * JavaScript is exactly what `ST_Y`/`ST_X` exist to avoid.
   */
  async coordinatesOf(id: string, manager?: EntityManager): Promise<Coordinates | null> {
    const rows = await this.manager(manager).query<PinRow[]>(
      `SELECT ST_Y(geom) AS lat, ST_X(geom) AS lon FROM businesses WHERE id = $1`,
      [id],
    );
    return toCoordinates(rows[0]);
  }

  /**
   * Several listings and their pins, in one round trip.
   *
   * The search indexer's read. `findById` per id would be five hundred queries
   * per reindex batch, and `coordinatesOf` per id would be five hundred more:
   * `geom` is `select: false` on the entity, so the pin has to be asked for
   * explicitly, and `ST_X`/`ST_Y` are what turn it into two numbers without a
   * WKB blob crossing the wire.
   *
   * Returned as a map rather than an array, because the caller has a batch of
   * ids and needs to know which of them found nothing — a positional array
   * would make a missing row a silent shift of everything after it.
   */
  async findManyWithPins(
    ids: readonly string[],
    manager?: EntityManager,
  ): Promise<Map<string, { row: BusinessRow; coordinates: Coordinates | null }>> {
    if (ids.length === 0) return new Map();

    const entityManager = this.manager(manager);
    const rows = await entityManager
      .getRepository(BusinessRow)
      .find({ where: { id: In([...ids]) } });

    const pins = await entityManager.query<(PinRow & { id: string })[]>(
      `SELECT id, ST_Y(geom) AS lat, ST_X(geom) AS lon FROM businesses WHERE id = ANY($1::uuid[])`,
      [[...ids]],
    );
    const pinById = new Map(pins.map((pin) => [pin.id, toCoordinates(pin)]));

    return new Map(rows.map((row) => [row.id, { row, coordinates: pinById.get(row.id) ?? null }]));
  }

  /**
   * TASK-321 · published, claimed listings filed under any of these categories
   * within a radius of a point, nearest first (`SERVICE_PROVIDERS.near`). The
   * GIST index on `geom` serves the radius; a listing with no pin is nowhere.
   */
  async publishedNear(input: {
    readonly point: { readonly latitude: number; readonly longitude: number };
    readonly categoryIds: readonly string[];
    readonly radiusKm: number;
    readonly limit: number;
  }): Promise<{ businessId: string; slug: string; distanceKm: number }[]> {
    if (input.categoryIds.length === 0 || input.limit <= 0) return [];
    const rows = await this.manager().query<
      { id: string; slug: string; distance_m: number | string }[]
    >(
      `SELECT b.id, b.slug,
              ST_Distance(b.geom::geography, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography) AS distance_m
         FROM businesses b
        WHERE b.status = 'published'
          AND b.owner_user_id IS NOT NULL
          AND b.geom IS NOT NULL
          AND EXISTS (SELECT 1 FROM business_categories c
                       WHERE c.business_id = b.id AND c.category_id = ANY($3::uuid[]))
          AND ST_DWithin(b.geom::geography,
                         ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography, $4)
        ORDER BY distance_m, b.id
        LIMIT $5`,
      [
        input.point.longitude,
        input.point.latitude,
        [...input.categoryIds],
        input.radiusKm * 1000,
        input.limit,
      ],
    );
    return rows.map((row) => ({
      businessId: row.id,
      slug: row.slug,
      distanceKm: Number(row.distance_m) / 1000,
    }));
  }

  /** Categories for several listings at once — the indexer's batch read. */
  async categoriesForMany(
    businessIds: readonly string[],
    manager?: EntityManager,
  ): Promise<BusinessCategoryRow[]> {
    if (businessIds.length === 0) return [];
    return (
      this.manager(manager)
        .getRepository(BusinessCategoryRow)
        // Primary first, then by id: the display order the presenter uses, and a
        // total one, so two reindex runs cannot write a listing's categories in
        // two different orders and look like a change.
        .find({
          where: { businessId: In([...businessIds]) },
          order: { isPrimary: 'DESC', categoryId: 'ASC' },
        })
    );
  }

  /** Attribute answers for several listings at once — the indexer's batch read. */
  async attributesForMany(
    businessIds: readonly string[],
    manager?: EntityManager,
  ): Promise<BusinessAttributeValueRow[]> {
    if (businessIds.length === 0) return [];
    return this.manager(manager)
      .getRepository(BusinessAttributeValueRow)
      .find({ where: { businessId: In([...businessIds]) }, order: { attributeId: 'ASC' } });
  }

  /**
   * A page of listing ids, ordered by id, for a full reindex.
   *
   * Keyset on the primary key rather than `OFFSET`: a rebuild walks the whole
   * table, and an offset re-scans everything before it on every page — so the
   * last page of a large table costs as much as the whole walk did. Ordering by
   * the primary key is also what makes the walk *stable* under concurrent
   * writes, which the reindex needs: a walk that revisited or skipped a row
   * would leave the stale sweep deleting live documents.
   *
   * Every status is returned, including `draft` and `suspended`. Deciding what
   * belongs in the index is the document builder's job, and a scan that filtered
   * would leave a listing that *left* the index with nothing to notice it —
   * `load` answering `null` is how it is removed.
   */
  async scanIds(after: string | null, limit: number, manager?: EntityManager): Promise<string[]> {
    const rows = await this.manager(manager)
      .getRepository(BusinessRow)
      .createQueryBuilder('business')
      .select('business.id', 'id')
      .where(after === null ? '1 = 1' : 'business.id > :after', { after })
      .orderBy('business.id', 'ASC')
      .limit(limit)
      .getRawMany<{ id: string }>();

    return rows.map((row) => row.id);
  }

  /**
   * P91 · `INT-1`: a page of **published** listing ids for the public Places
   * API, keyset on the primary key (the `scanIds` argument: an offset re-scans
   * everything before it, and a walk ordered by id is stable under writes).
   */
  async publicPage(
    query: {
      readonly after: string | null;
      readonly limit: number;
      readonly categoryId?: string | undefined;
      readonly locationId?: string | undefined;
    },
    manager?: EntityManager,
  ): Promise<string[]> {
    const builder = this.manager(manager)
      .getRepository(BusinessRow)
      .createQueryBuilder('b')
      .select('b.id', 'id')
      .where('b.status IN (:...statuses)', { statuses: [...PUBLIC_BUSINESS_STATUSES] })
      .orderBy('b.id', 'ASC')
      .limit(query.limit);
    if (query.after !== null) builder.andWhere('b.id > :after', { after: query.after });
    if (query.locationId !== undefined) {
      builder.andWhere('b.location_id = :locationId', { locationId: query.locationId });
    }
    if (query.categoryId !== undefined) {
      builder.andWhere(
        'EXISTS (SELECT 1 FROM business_categories bc WHERE bc.business_id = b.id AND bc.category_id = :categoryId)',
        { categoryId: query.categoryId },
      );
    }
    return (await builder.getRawMany<{ id: string }>()).map((row) => row.id);
  }

  /** Whether a slug is taken, ignoring one listing (so a rename can keep its own). */
  async slugTaken(slug: string, exceptId?: string, manager?: EntityManager): Promise<boolean> {
    const rows = await this.manager(manager).query<{ id: string }[]>(
      `SELECT id FROM businesses WHERE slug = $1 AND ($2::uuid IS NULL OR id <> $2) LIMIT 1`,
      [slug, exceptId ?? null],
    );
    return rows.length > 0;
  }

  async insert(
    row: Partial<BusinessRow> & { slug: string; name: string },
    coordinates: Coordinates | null,
    manager?: EntityManager,
  ): Promise<BusinessRow> {
    const entityManager = this.manager(manager);
    const repository = entityManager.getRepository(BusinessRow);
    const saved = await repository.save(repository.create(row));
    if (coordinates !== null) await this.setCoordinates(saved.id, coordinates, entityManager);
    return saved;
  }

  async update(
    id: string,
    patch: Partial<BusinessRow>,
    manager?: EntityManager,
  ): Promise<BusinessRow | undefined> {
    const entityManager = this.manager(manager);
    if (Object.keys(patch).length > 0) {
      await entityManager.getRepository(BusinessRow).update({ id }, patch);
    }
    return this.findById(id, entityManager);
  }

  /**
   * Write the pin.
   *
   * `null` clears it. Separate from `update` because a `geometry` cannot be
   * expressed as a TypeORM column value without either a WKT string this file
   * would have to build by hand — the injection risk `ST_MakePoint` removes —
   * or a driver extension nobody has installed.
   */
  async setCoordinates(
    id: string,
    coordinates: Coordinates | null,
    manager?: EntityManager,
  ): Promise<void> {
    if (coordinates === null) {
      await this.manager(manager).query(`UPDATE businesses SET geom = NULL WHERE id = $1`, [id]);
      return;
    }

    await this.manager(manager).query(
      `UPDATE businesses
          SET geom = ST_SetSRID(ST_MakePoint($2::double precision, $3::double precision), ${GEO_SRID})
        WHERE id = $1`,
      [id, coordinates.longitude, coordinates.latitude],
    );
  }

  /** One page of listings for the §40 console and the owner's dashboard. */
  async list(
    filter: BusinessListFilter,
    manager?: EntityManager,
  ): Promise<{ items: BusinessRow[]; total: number }> {
    const query = this.manager(manager)
      .getRepository(BusinessRow)
      .createQueryBuilder('b')
      .orderBy('b.created_at', 'DESC')
      .addOrderBy('b.id', 'DESC')
      .take(filter.limit)
      .skip(filter.offset);

    if (filter.status !== undefined)
      query.andWhere('b.status = :status', { status: filter.status });
    if (filter.ownerUserId !== undefined) {
      query.andWhere('b.owner_user_id = :ownerUserId', { ownerUserId: filter.ownerUserId });
    }
    if (filter.locationId !== undefined) {
      query.andWhere('b.location_id = :locationId', { locationId: filter.locationId });
    }
    if (filter.venueCapable !== undefined) {
      query.andWhere('b.venue_capable = :venueCapable', { venueCapable: filter.venueCapable });
    }
    if (filter.claimed === true) query.andWhere('b.claimed_at IS NOT NULL');
    if (filter.claimed === false) query.andWhere('b.claimed_at IS NULL');
    if (filter.query !== undefined) {
      query.andWhere('b.name ILIKE :pattern', { pattern: `%${filter.query}%` });
    }
    if (filter.categoryId !== undefined) {
      query.andWhere(
        'EXISTS (SELECT 1 FROM business_categories bc WHERE bc.business_id = b.id AND bc.category_id = :categoryId)',
        { categoryId: filter.categoryId },
      );
    }

    const [items, total] = await query.getManyAndCount();
    return { items, total };
  }

  /*
   * ------------------------------------------------------- duplicate detection
   */

  /**
   * The listings a submission might be a duplicate of.
   *
   * Deliberately **over-fetches and lets the pure scorer decide**: anything
   * whose name is similar *or* whose pin is close *or* whose phone matches, and
   * `scoreBusinessDuplicate` reduces that to a verdict. Encoding the rule in
   * SQL would mean the thresholds living in two places, and a trigram operator
   * disagreeing with a Levenshtein ratio about what "similar" means.
   *
   * `%` is `pg_trgm`'s similarity operator, answered from
   * `businesses_name_trgm_idx`. Its cut-off is deliberately loose —
   * `pg_trgm.similarity_threshold` defaults to 0.3 — because a candidate this
   * misses is a duplicate nobody ever sees.
   */
  async duplicateCandidates(
    candidate: { name: string; coordinates: Coordinates | null; phone: string | null },
    radiusM: number,
    limit: number,
    manager?: EntityManager,
  ): Promise<DuplicateRow[]> {
    const rows = await this.manager(manager).query<
      {
        id: string;
        name: string;
        phone: string | null;
        lat: number | null;
        lon: number | null;
        status: BusinessStatus;
      }[]
    >(
      `
      SELECT id, name, phone_e164 AS phone, ST_Y(geom) AS lat, ST_X(geom) AS lon, status
        FROM businesses
       WHERE status <> 'removed'
         AND (
           name % $1
           OR ($2::text IS NOT NULL AND phone_e164 = $2)
           OR (
             $3::double precision IS NOT NULL
             AND geom IS NOT NULL
             AND ST_DWithin(
               geom::geography,
               ST_SetSRID(ST_MakePoint($3::double precision, $4::double precision), ${GEO_SRID})::geography,
               $5::double precision
             )
           )
         )
       LIMIT $6
      `,
      [
        candidate.name,
        candidate.phone,
        candidate.coordinates?.longitude ?? null,
        candidate.coordinates?.latitude ?? null,
        radiusM,
        limit,
      ],
    );

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      phone: row.phone,
      coordinates: toCoordinates(row),
      status: row.status,
    }));
  }

  /*
   * -------------------------------------------------------------- venue search
   */

  /**
   * `GET /businesses/venues` — `BIZ-4`, `EVT-4`.
   *
   * The PostgreSQL half of the venue search. Since P44 the text, radius and
   * capacity matching is `business_index`'s, and this is called with its `ids`
   * to hydrate the authoritative rows; called without them it is the fallback
   * for an unreachable index, exactly as before. Distance is computed once in the
   * `SELECT` and reused in the `ORDER BY`, and the `ST_DWithin` in the `WHERE`
   * is what the GIST index answers — an `ORDER BY ST_Distance` with no
   * `ST_DWithin` beside it sorts the whole table.
   *
   * `category_ids` is aggregated here rather than fetched per row because the
   * caller needs every result's categories to run the eligibility filter, and a
   * query per hit would be a page of round trips to answer one question.
   */
  async searchVenues(query: VenueSearchQuery, manager?: EntityManager): Promise<VenueCandidate[]> {
    const rows = await this.manager(manager).query<
      {
        id: string;
        slug: string;
        name: string;
        lat: number | null;
        lon: number | null;
        distance_m: number | null;
        venue_capacity: number | null;
        venue_pricing_json: unknown;
        venue_availability_json: unknown;
        timezone: string | null;
        location_id: string | null;
        price_level: number | null;
        created_at: Date;
        claimed_at: Date | null;
        verified_at: Date | null;
        license_verified_at: Date | null;
        category_ids: string[] | null;
      }[]
    >(
      `
      WITH centre AS (
        SELECT CASE
          WHEN $1::double precision IS NULL THEN NULL
          ELSE ST_SetSRID(ST_MakePoint($1::double precision, $2::double precision), ${GEO_SRID})::geography
        END AS point
      )
      SELECT b.id,
             b.slug,
             b.name,
             ST_Y(b.geom) AS lat,
             ST_X(b.geom) AS lon,
             CASE
               WHEN centre.point IS NULL OR b.geom IS NULL THEN NULL
               ELSE ST_Distance(b.geom::geography, centre.point)
             END AS distance_m,
             b.venue_capacity,
             b.venue_pricing_json,
             b.venue_availability_json,
             b.timezone,
             b.location_id,
             b.price_level,
             b.created_at,
             b.claimed_at,
             b.verified_at,
             b.license_verified_at,
             ARRAY(
               SELECT bc.category_id::text FROM business_categories bc WHERE bc.business_id = b.id
             ) AS category_ids
        FROM businesses b, centre
       WHERE b.venue_capable
         AND b.status = 'published'
         AND ($3::text IS NULL OR b.name ILIKE '%' || $3 || '%')
         AND ($4::integer IS NULL OR b.venue_capacity >= $4)
         AND (
           centre.point IS NULL
           OR (b.geom IS NOT NULL AND ST_DWithin(b.geom::geography, centre.point, $5::double precision))
         )
         AND (
           $6::uuid IS NULL
           OR EXISTS (
             SELECT 1 FROM business_categories bc
              WHERE bc.business_id = b.id AND bc.category_id = $6
           )
         )
         AND ($9::uuid[] IS NULL OR b.id = ANY($9::uuid[]))
       ORDER BY CASE WHEN $9::uuid[] IS NULL THEN NULL ELSE array_position($9::uuid[], b.id) END
                  ASC NULLS LAST,
                distance_m ASC NULLS LAST, b.name ASC, b.id ASC
       LIMIT $7 OFFSET $8
      `,
      [
        query.center?.longitude ?? null,
        query.center?.latitude ?? null,
        query.text ?? null,
        query.minCapacity ?? null,
        query.radiusM ?? null,
        query.categoryId ?? null,
        query.limit,
        query.offset,
        query.ids === undefined ? null : [...query.ids],
      ],
    );

    return rows.map((row) => ({
      id: row.id,
      slug: row.slug,
      name: row.name,
      coordinates: toCoordinates(row),
      distanceM: row.distance_m === null ? null : Number(row.distance_m),
      venueCapacity: row.venue_capacity,
      venuePricing: row.venue_pricing_json,
      priceLevel: row.price_level,
      createdAt: row.created_at,
      claimedAt: row.claimed_at,
      verifiedAt: row.verified_at,
      licenseVerifiedAt: row.license_verified_at,
      categoryIds: row.category_ids ?? [],
      venueAvailability: row.venue_availability_json,
      timezone: row.timezone,
      locationId: row.location_id,
    }));
  }

  /*
   * ----------------------------------------------------------------- categories
   */

  async categoryIdsOf(businessId: string, manager?: EntityManager): Promise<string[]> {
    const rows = await this.manager(manager)
      .getRepository(BusinessCategoryRow)
      .find({ where: { businessId }, order: { isPrimary: 'DESC', categoryId: 'ASC' } });
    return rows.map((row) => row.categoryId);
  }

  /**
   * What a gated request about this listing needs, in one read: its owner and
   * its categories, primary first (ADR-176, TASK-198b). `undefined` for a
   * listing that does not exist.
   */
  async subjectOf(businessId: string): Promise<BusinessSubject | undefined> {
    const rows = (await this.manager().query(
      `SELECT b.owner_user_id,
              COALESCE(
                array_agg(c.category_id::text ORDER BY c.is_primary DESC, c.category_id)
                  FILTER (WHERE c.category_id IS NOT NULL),
                '{}'
              ) AS category_ids
         FROM businesses b
         LEFT JOIN business_categories c ON c.business_id = b.id
        WHERE b.id = $1
        GROUP BY b.id`,
      [businessId],
    )) as { owner_user_id: string | null; category_ids: string[] }[];
    const row = rows[0];
    if (row === undefined) return undefined;
    return { ownerUserId: row.owner_user_id, categoryIds: row.category_ids };
  }

  async categoriesOf(businessId: string, manager?: EntityManager): Promise<BusinessCategoryRow[]> {
    return this.manager(manager)
      .getRepository(BusinessCategoryRow)
      .find({ where: { businessId }, order: { isPrimary: 'DESC', categoryId: 'ASC' } });
  }

  /**
   * Replace a listing's categories wholesale.
   *
   * Delete-then-insert rather than a diff: the set is at most
   * `catalog.max_categories_per_business` rows, and a diff would have to
   * reason about which row currently holds `is_primary` — which the partial
   * unique index would reject halfway through if the order came out wrong.
   */
  async setCategories(
    businessId: string,
    categories: readonly { categoryId: string; isPrimary: boolean }[],
    manager?: EntityManager,
  ): Promise<void> {
    const entityManager = this.manager(manager);
    const repository = entityManager.getRepository(BusinessCategoryRow);
    await repository.delete({ businessId });
    if (categories.length === 0) return;
    await repository.insert(
      categories.map((category) => ({
        businessId,
        categoryId: category.categoryId,
        isPrimary: category.isPrimary,
      })),
    );
  }

  /*
   * ----------------------------------------------------------------- attributes
   */

  async attributesOf(
    businessId: string,
    manager?: EntityManager,
  ): Promise<BusinessAttributeValueRow[]> {
    return this.manager(manager)
      .getRepository(BusinessAttributeValueRow)
      .find({ where: { businessId }, order: { attributeId: 'ASC' } });
  }

  /**
   * Upsert one answer. The primary key is what makes it one row per attribute.
   *
   * Explicit SQL rather than `Repository.upsert`, for the reason
   * `AuditService` uses `save` rather than `insert`: `value_json` is typed
   * `unknown` — it holds whatever shape the attribute's `TAX-3` type calls for
   * — and TypeORM's `QueryDeepPartialEntity` cannot express that. Casting it
   * away would hide the next mistake as well as this one.
   */
  async putAttribute(
    businessId: string,
    attributeId: string,
    value: unknown,
    manager?: EntityManager,
  ): Promise<void> {
    await this.manager(manager).query(
      `INSERT INTO business_attribute_values (business_id, attribute_id, value_json)
            VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (business_id, attribute_id)
         DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = now()`,
      [businessId, attributeId, JSON.stringify(value)],
    );
  }

  async deleteAttribute(
    businessId: string,
    attributeId: string,
    manager?: EntityManager,
  ): Promise<boolean> {
    const result = await this.manager(manager)
      .getRepository(BusinessAttributeValueRow)
      .delete({ businessId, attributeId });
    return (result.affected ?? 0) > 0;
  }

  async countAttributes(businessId: string, manager?: EntityManager): Promise<number> {
    return this.manager(manager)
      .getRepository(BusinessAttributeValueRow)
      .count({ where: { businessId } });
  }

  /*
   * ---------------------------------------------------------------------- hours
   */

  async specialHoursOf(
    businessId: string,
    manager?: EntityManager,
  ): Promise<BusinessSpecialHoursRow[]> {
    return this.manager(manager)
      .getRepository(BusinessSpecialHoursRow)
      .find({ where: { businessId }, order: { date: 'ASC' } });
  }

  async putSpecialHours(
    businessId: string,
    row: DatedHours,
    manager?: EntityManager,
  ): Promise<void> {
    await this.manager(manager)
      .getRepository(BusinessSpecialHoursRow)
      .upsert(
        {
          businessId,
          date: row.date,
          closed: row.closed,
          intervals: [...row.intervals],
          label: row.label,
        },
        ['businessId', 'date'],
      );
  }

  async deleteSpecialHours(
    businessId: string,
    date: string,
    manager?: EntityManager,
  ): Promise<boolean> {
    const result = await this.manager(manager)
      .getRepository(BusinessSpecialHoursRow)
      .delete({ businessId, date });
    return (result.affected ?? 0) > 0;
  }

  /** The closures the hours engine reads: approved only. */
  async approvedClosuresOf(businessId: string, manager?: EntityManager): Promise<HoursClosure[]> {
    const rows = await this.manager(manager)
      .getRepository(BusinessClosureRow)
      .find({ where: { businessId, status: 'approved' }, order: { startsOn: 'ASC' } });

    return rows.map((row) => ({ kind: row.kind, startsOn: row.startsOn, endsOn: row.endsOn }));
  }

  async closuresOf(businessId: string, manager?: EntityManager): Promise<BusinessClosureRow[]> {
    return this.manager(manager)
      .getRepository(BusinessClosureRow)
      .find({ where: { businessId }, order: { createdAt: 'DESC' } });
  }

  async findClosure(id: string, manager?: EntityManager): Promise<BusinessClosureRow | undefined> {
    return (
      (await this.manager(manager).getRepository(BusinessClosureRow).findOne({ where: { id } })) ??
      undefined
    );
  }

  async insertClosure(
    row: Partial<BusinessClosureRow> & { businessId: string; kind: HoursClosure['kind'] },
    manager?: EntityManager,
  ): Promise<BusinessClosureRow> {
    const repository = this.manager(manager).getRepository(BusinessClosureRow);
    return repository.save(repository.create(row));
  }

  async updateClosure(
    id: string,
    patch: Partial<BusinessClosureRow>,
    manager?: EntityManager,
  ): Promise<BusinessClosureRow | undefined> {
    const entityManager = this.manager(manager);
    await entityManager.getRepository(BusinessClosureRow).update({ id }, patch);
    return this.findClosure(id, entityManager);
  }

  async listClosures(
    status: string | undefined,
    limit: number,
    offset: number,
    manager?: EntityManager,
  ): Promise<{ items: BusinessClosureRow[]; total: number }> {
    const [items, total] = await this.manager(manager)
      .getRepository(BusinessClosureRow)
      .findAndCount({
        ...(status === undefined ? {} : { where: { status: status as never } }),
        order: { createdAt: 'ASC' },
        take: limit,
        skip: offset,
      });
    return { items, total };
  }

  /*
   * ------------------------------------------------------------ holiday templates
   */

  async findTemplate(id: string, manager?: EntityManager): Promise<HolidayTemplateRow | undefined> {
    return (
      (await this.manager(manager).getRepository(HolidayTemplateRow).findOne({ where: { id } })) ??
      undefined
    );
  }

  async findTemplateByKey(
    key: string,
    manager?: EntityManager,
  ): Promise<HolidayTemplateRow | undefined> {
    return (
      (await this.manager(manager).getRepository(HolidayTemplateRow).findOne({ where: { key } })) ??
      undefined
    );
  }

  async listTemplates(manager?: EntityManager): Promise<HolidayTemplateRow[]> {
    return this.manager(manager)
      .getRepository(HolidayTemplateRow)
      .find({ order: { name: 'ASC' } });
  }

  async insertTemplate(
    row: Partial<HolidayTemplateRow> & { key: string; name: string },
    manager?: EntityManager,
  ): Promise<HolidayTemplateRow> {
    const repository = this.manager(manager).getRepository(HolidayTemplateRow);
    return repository.save(repository.create(row));
  }

  async updateTemplate(
    id: string,
    patch: Partial<HolidayTemplateRow>,
    manager?: EntityManager,
  ): Promise<HolidayTemplateRow | undefined> {
    const entityManager = this.manager(manager);
    await entityManager.getRepository(HolidayTemplateRow).update({ id }, patch);
    return this.findTemplate(id, entityManager);
  }

  async deleteTemplate(id: string, manager?: EntityManager): Promise<boolean> {
    const result = await this.manager(manager).getRepository(HolidayTemplateRow).delete({ id });
    return (result.affected ?? 0) > 0;
  }

  async templateDates(
    templateId: string,
    manager?: EntityManager,
  ): Promise<HolidayTemplateDateRow[]> {
    return this.manager(manager)
      .getRepository(HolidayTemplateDateRow)
      .find({ where: { templateId }, order: { date: 'ASC' } });
  }

  /** Replace a template's whole calendar. A template is edited as a set. */
  async setTemplateDates(
    templateId: string,
    dates: readonly DatedHours[],
    manager?: EntityManager,
  ): Promise<void> {
    const repository = this.manager(manager).getRepository(HolidayTemplateDateRow);
    await repository.delete({ templateId });
    if (dates.length === 0) return;
    await repository.insert(
      dates.map((row) => ({
        templateId,
        date: row.date,
        closed: row.closed,
        intervals: [...row.intervals],
        label: row.label,
      })),
    );
  }

  /*
   * -------------------------------------------------------------- submissions
   */

  async findSubmission(
    id: string,
    manager?: EntityManager,
  ): Promise<BusinessSubmissionRow | undefined> {
    return (
      (await this.manager(manager)
        .getRepository(BusinessSubmissionRow)
        .findOne({ where: { id } })) ?? undefined
    );
  }

  async findSubmissionByTokenHash(
    hash: string,
    manager?: EntityManager,
  ): Promise<BusinessSubmissionRow | undefined> {
    return (
      (await this.manager(manager)
        .getRepository(BusinessSubmissionRow)
        .findOne({ where: { verifyTokenHash: hash } })) ?? undefined
    );
  }

  async insertSubmission(
    row: Partial<BusinessSubmissionRow> & { kind: BusinessSubmissionKind; payload: unknown },
    manager?: EntityManager,
  ): Promise<BusinessSubmissionRow> {
    const repository = this.manager(manager).getRepository(BusinessSubmissionRow);
    return repository.save(repository.create(row));
  }

  /**
   * `payload` is deliberately not patchable.
   *
   * It is what the submitter said, typed `unknown` because its shape is decided
   * by `kind` — and a queue in which an administrator can edit the request they
   * are deciding is a queue whose audit trail means nothing. Excluding it from
   * the parameter type is also what keeps TypeORM's `QueryDeepPartialEntity`
   * satisfiable without a cast.
   */
  async updateSubmission(
    id: string,
    patch: Omit<Partial<BusinessSubmissionRow>, 'payload'>,
    manager?: EntityManager,
  ): Promise<BusinessSubmissionRow | undefined> {
    const entityManager = this.manager(manager);
    await entityManager.getRepository(BusinessSubmissionRow).update({ id }, patch);
    return this.findSubmission(id, entityManager);
  }

  async listSubmissions(
    filter: {
      status?: SubmissionStatus | undefined;
      kind?: BusinessSubmissionKind | undefined;
      submittedBy?: string | undefined;
      businessId?: string | undefined;
      limit: number;
      offset: number;
    },
    manager?: EntityManager,
  ): Promise<{ items: BusinessSubmissionRow[]; total: number }> {
    const query = this.manager(manager)
      .getRepository(BusinessSubmissionRow)
      .createQueryBuilder('s')
      .orderBy('s.created_at', 'ASC')
      .addOrderBy('s.id', 'ASC')
      .take(filter.limit)
      .skip(filter.offset);

    if (filter.status !== undefined)
      query.andWhere('s.status = :status', { status: filter.status });
    if (filter.kind !== undefined) query.andWhere('s.kind = :kind', { kind: filter.kind });
    if (filter.submittedBy !== undefined) {
      query.andWhere('s.submitted_by = :submittedBy', { submittedBy: filter.submittedBy });
    }
    if (filter.businessId !== undefined) {
      query.andWhere('s.business_id = :businessId', { businessId: filter.businessId });
    }

    const [items, total] = await query.getManyAndCount();
    return { items, total };
  }

  /** Whether this listing already has an undecided submission of a kind. */
  async hasOpenSubmission(
    businessId: string,
    kinds: readonly BusinessSubmissionKind[],
    manager?: EntityManager,
  ): Promise<boolean> {
    const count = await this.manager(manager)
      .getRepository(BusinessSubmissionRow)
      .count({
        where: { businessId, kind: In([...kinds]), status: In(['pending', 'needs_info']) },
      });
    return count > 0;
  }

  /*
   * ------------------------------------------------------------------ reports
   */

  async findReport(id: string, manager?: EntityManager): Promise<BusinessReportRow | undefined> {
    return (
      (await this.manager(manager).getRepository(BusinessReportRow).findOne({ where: { id } })) ??
      undefined
    );
  }

  async insertReport(
    row: Partial<BusinessReportRow> & {
      businessId: string;
      kind: BusinessReportKind;
      payload: unknown;
    },
    manager?: EntityManager,
  ): Promise<BusinessReportRow> {
    const repository = this.manager(manager).getRepository(BusinessReportRow);
    return repository.save(repository.create(row));
  }

  /** `payload` is not patchable, for the reason `updateSubmission` gives. */
  async updateReport(
    id: string,
    patch: Omit<Partial<BusinessReportRow>, 'payload'>,
    manager?: EntityManager,
  ): Promise<BusinessReportRow | undefined> {
    const entityManager = this.manager(manager);
    await entityManager.getRepository(BusinessReportRow).update({ id }, patch);
    return this.findReport(id, entityManager);
  }

  async listReports(
    filter: {
      status?: BusinessReportStatus | undefined;
      kind?: BusinessReportKind | undefined;
      businessId?: string | undefined;
      limit: number;
      offset: number;
    },
    manager?: EntityManager,
  ): Promise<{ items: BusinessReportRow[]; total: number }> {
    const query = this.manager(manager)
      .getRepository(BusinessReportRow)
      .createQueryBuilder('r')
      .orderBy('r.created_at', 'ASC')
      .addOrderBy('r.id', 'ASC')
      .take(filter.limit)
      .skip(filter.offset);

    if (filter.status !== undefined)
      query.andWhere('r.status = :status', { status: filter.status });
    if (filter.kind !== undefined) query.andWhere('r.kind = :kind', { kind: filter.kind });
    if (filter.businessId !== undefined) {
      query.andWhere('r.business_id = :businessId', { businessId: filter.businessId });
    }

    const [items, total] = await query.getManyAndCount();
    return { items, total };
  }

  /** Anti-spam: how many reports this account filed since a moment. */
  async countReportsBy(
    reporterUserId: string,
    since: Date,
    manager?: EntityManager,
  ): Promise<number> {
    const rows = await this.manager(manager).query<{ count: string }[]>(
      `SELECT count(*)::text AS count FROM business_reports
        WHERE reporter_user_id = $1 AND created_at >= $2`,
      [reporterUserId, since],
    );
    return Number(rows[0]?.count ?? '0');
  }

  /*
   * ------------------------------------------------------------ verifications
   */

  async findVerification(
    id: string,
    manager?: EntityManager,
  ): Promise<VerificationRow | undefined> {
    return (
      (await this.manager(manager).getRepository(VerificationRow).findOne({ where: { id } })) ??
      undefined
    );
  }

  async insertVerification(
    row: Partial<VerificationRow> & {
      subjectType: VerificationSubjectType;
      subjectId: string;
      kind: VerificationKind;
    },
    manager?: EntityManager,
  ): Promise<VerificationRow> {
    const repository = this.manager(manager).getRepository(VerificationRow);
    return repository.save(repository.create(row));
  }

  async updateVerification(
    id: string,
    patch: Partial<VerificationRow>,
    manager?: EntityManager,
  ): Promise<VerificationRow | undefined> {
    const entityManager = this.manager(manager);
    await entityManager.getRepository(VerificationRow).update({ id }, patch);
    return this.findVerification(id, entityManager);
  }

  async verificationsFor(
    subjectType: VerificationSubjectType,
    subjectId: string,
    manager?: EntityManager,
  ): Promise<VerificationRow[]> {
    return this.manager(manager)
      .getRepository(VerificationRow)
      .find({ where: { subjectType, subjectId }, order: { createdAt: 'DESC' } });
  }

  async listVerifications(
    filter: {
      status?: VerificationStatus | undefined;
      kind?: VerificationKind | undefined;
      limit: number;
      offset: number;
    },
    manager?: EntityManager,
  ): Promise<{ items: VerificationRow[]; total: number }> {
    const query = this.manager(manager)
      .getRepository(VerificationRow)
      .createQueryBuilder('v')
      .orderBy('v.created_at', 'ASC')
      .addOrderBy('v.id', 'ASC')
      .take(filter.limit)
      .skip(filter.offset);

    if (filter.status !== undefined)
      query.andWhere('v.status = :status', { status: filter.status });
    if (filter.kind !== undefined) query.andWhere('v.kind = :kind', { kind: filter.kind });

    const [items, total] = await query.getManyAndCount();
    return { items, total };
  }

  /**
   * Expire every approved verification whose document has passed its date, and
   * clear the badge column it stood behind — **unless a newer approval of the
   * same kind is still live**.
   *
   * One statement rather than a read-then-write loop: the sweep runs on a
   * schedule over rows nobody is looking at, and a loop would race with an
   * administrator approving a renewal.
   *
   * TASK-327 · the renewal defect. A listing that renewed its licence holds two
   * approved rows for a while: the old one about to lapse and the new one. The
   * old row expiring used to clear the badge the new row had just earned. The
   * badge is now cleared only when no other approved row of that kind for that
   * listing is unexpired at `now`. `badgeCleared` says which expiries took a
   * badge with them, so only those are announced.
   */
  async expireVerificationRows(
    now: Date,
    manager?: EntityManager,
  ): Promise<
    {
      id: string;
      subjectType: VerificationSubjectType;
      subjectId: string;
      kind: VerificationKind;
      badgeCleared: boolean;
    }[]
  > {
    return this.manager(manager).query(
      `
      WITH expired AS (
        UPDATE verifications
           SET status = 'expired', updated_at = now()
         WHERE status = 'approved' AND expires_at IS NOT NULL AND expires_at <= $1
        RETURNING id, subject_type, subject_id, kind
      ), lapsed AS (
        -- The (listing, kind) pairs no other approved, unexpired row still stands behind.
        -- The rows this statement is expiring are still 'approved' in its snapshot, so
        -- they are excluded by their own date rather than by their status.
        SELECT DISTINCT e.subject_id, e.kind
          FROM expired e
         WHERE e.subject_type = 'business'
           AND NOT EXISTS (
             SELECT 1 FROM verifications live
              WHERE live.subject_type = 'business'
                AND live.subject_id = e.subject_id
                AND live.kind = e.kind
                AND live.status = 'approved'
                AND (live.expires_at IS NULL OR live.expires_at > $1)
           )
      ), cleared AS (
        UPDATE businesses b
           SET verified_at = CASE
                 WHEN EXISTS (SELECT 1 FROM lapsed l WHERE l.subject_id = b.id AND l.kind = 'business')
                 THEN NULL ELSE b.verified_at END,
               license_verified_at = CASE
                 WHEN EXISTS (SELECT 1 FROM lapsed l WHERE l.subject_id = b.id AND l.kind = 'license')
                 THEN NULL ELSE b.license_verified_at END,
               updated_at = now()
         WHERE b.id IN (SELECT subject_id FROM lapsed)
        RETURNING b.id
      )
      SELECT e.id,
             e.subject_type AS "subjectType",
             e.subject_id   AS "subjectId",
             e.kind,
             EXISTS (
               SELECT 1 FROM lapsed l WHERE l.subject_id = e.subject_id AND l.kind = e.kind
             ) AS "badgeCleared"
        FROM expired e
      `,
      [now],
    );
  }

  /** The ids the sweep expired — `expireVerificationRows` for a caller that only counts. */
  async expireVerifications(now: Date, manager?: EntityManager): Promise<string[]> {
    return (await this.expireVerificationRows(now, manager)).map((row) => row.id);
  }

  /* ------------------------------------------- TASK-327 · a licence's own fields */

  async insertLicenceDetails(
    verificationId: string,
    details: LicenceDetails,
    manager?: EntityManager,
  ): Promise<void> {
    await this.manager(manager).query(
      `INSERT INTO verification_licences (verification_id, trade, issuing_authority, region)
       VALUES ($1, $2, $3, $4)`,
      [verificationId, details.trade, details.issuingAuthority, details.region],
    );
  }

  /** The details of some verifications, by id. One with none (an older request) is absent. */
  async licenceDetailsOf(verificationIds: readonly string[]): Promise<Map<string, LicenceDetails>> {
    if (verificationIds.length === 0) return new Map();
    const rows = await this.manager().query<
      { id: string; trade: string; issuingAuthority: string; region: string }[]
    >(
      `SELECT verification_id AS id, trade, issuing_authority AS "issuingAuthority", region
         FROM verification_licences WHERE verification_id = ANY($1::uuid[])`,
      [[...verificationIds]],
    );
    return new Map(
      rows.map((row) => [
        row.id,
        { trade: row.trade, issuingAuthority: row.issuingAuthority, region: row.region },
      ]),
    );
  }

  /* ------------------------------ TASK-327 · a badge withheld while its paid right is gone */

  /** Listings holding a Verified License badge, by id, a page at a time. */
  async licenceBadgeHolders(afterId: string | null, limit: number): Promise<BusinessRow[]> {
    const query = this.manager()
      .getRepository(BusinessRow)
      .createQueryBuilder('b')
      .where('b.license_verified_at IS NOT NULL');
    if (afterId !== null) query.andWhere('b.id > :afterId', { afterId });
    return query.orderBy('b.id', 'ASC').limit(limit).getMany();
  }

  /** Listings whose badge is being withheld (`licence_badge_suspensions`), by id, a page at a time. */
  async licenceBadgesSuspended(afterId: string | null, limit: number): Promise<BusinessRow[]> {
    const query = this.manager()
      .getRepository(BusinessRow)
      .createQueryBuilder('b')
      .where('b.id IN (SELECT s.business_id FROM licence_badge_suspensions s)');
    if (afterId !== null) query.andWhere('b.id > :afterId', { afterId });
    return query.orderBy('b.id', 'ASC').limit(limit).getMany();
  }

  /**
   * Withhold a listing's licence badge: clear the column and remember the
   * instant it held, in one statement. The verification is not touched.
   * `false` when there was no badge to withhold (somebody else already did).
   */
  async suspendLicenceBadge(businessId: string, now: Date): Promise<boolean> {
    const rows = await this.manager().query<{ id: string }[]>(
      `
      WITH held AS (
        SELECT id, license_verified_at
          FROM businesses
         WHERE id = $1 AND license_verified_at IS NOT NULL
           FOR UPDATE
      ), cleared AS (
        UPDATE businesses b
           SET license_verified_at = NULL, updated_at = now()
          FROM held h
         WHERE b.id = h.id
        RETURNING b.id
      ), kept AS (
        INSERT INTO licence_badge_suspensions (business_id, badge_verified_at, suspended_at)
        SELECT h.id, h.license_verified_at, $2 FROM held h
        ON CONFLICT (business_id) DO UPDATE
          SET badge_verified_at = EXCLUDED.badge_verified_at,
              suspended_at = EXCLUDED.suspended_at
        RETURNING business_id
      )
      SELECT k.business_id AS id
        FROM kept k
       WHERE EXISTS (SELECT 1 FROM cleared c WHERE c.id = k.business_id)
      `,
      [businessId, now],
    );
    return rows.length > 0;
  }

  /**
   * Stop withholding a listing's licence badge. The remembered instant goes
   * back only when the column is still empty and an approved, unexpired
   * licence still stands; either way the suspension row is deleted, so a badge
   * whose licence lapsed meanwhile is earned again by a new approval. `true`
   * when the badge came back.
   */
  async restoreLicenceBadge(businessId: string, now: Date): Promise<boolean> {
    const rows = await this.manager().query<{ id: string }[]>(
      `
      WITH gone AS (
        DELETE FROM licence_badge_suspensions
         WHERE business_id = $1
        RETURNING business_id, badge_verified_at
      ), back AS (
        UPDATE businesses b
           SET license_verified_at = g.badge_verified_at, updated_at = now()
          FROM gone g
         WHERE b.id = g.business_id
           AND b.license_verified_at IS NULL
           AND EXISTS (
             SELECT 1 FROM verifications v
              WHERE v.subject_type = 'business' AND v.subject_id = b.id
                AND v.kind = 'license' AND v.status = 'approved'
                AND (v.expires_at IS NULL OR v.expires_at > $2)
           )
        RETURNING b.id
      )
      SELECT id FROM back
      `,
      [businessId, now],
    );
    return rows.length > 0;
  }

  /**
   * The licence a listing's badge stands on: its approved, unexpired `license`
   * verification with the latest expiry (no expiry counts as latest).
   */
  async liveLicenceOf(businessId: string, now: Date): Promise<VerificationRow | undefined> {
    const row = await this.manager()
      .getRepository(VerificationRow)
      .createQueryBuilder('v')
      .where('v.subject_type = :type', { type: 'business' })
      .andWhere('v.subject_id = :businessId', { businessId })
      .andWhere(`v.kind = 'license' AND v.status = 'approved'`)
      .andWhere('(v.expires_at IS NULL OR v.expires_at > :now)', { now })
      .orderBy('v.expires_at', 'DESC', 'NULLS FIRST')
      .addOrderBy('v.decided_at', 'DESC')
      .getOne();
    return row ?? undefined;
  }

  /**
   * Approved licences that run out on one UTC day **and are the last thing
   * their badge stands on** — a listing that already holds a later approval is
   * not warned about the old one.
   */
  async licencesExpiringOn(day: string, limit: number): Promise<VerificationRow[]> {
    return this.manager()
      .getRepository(VerificationRow)
      .createQueryBuilder('v')
      .where(`v.subject_type = 'business' AND v.kind = 'license' AND v.status = 'approved'`)
      .andWhere(`v.expires_at >= CAST(:day AS date) AND v.expires_at < CAST(:day AS date) + 1`, {
        day,
      })
      .andWhere(
        `NOT EXISTS (
           SELECT 1 FROM verifications later
            WHERE later.subject_type = 'business' AND later.subject_id = v.subject_id
              AND later.kind = 'license' AND later.status = 'approved'
              AND later.id <> v.id
              AND (later.expires_at IS NULL OR later.expires_at > v.expires_at)
         )`,
      )
      .orderBy('v.id', 'ASC')
      .take(limit)
      .getMany();
  }

  /*
   * ------------------------------------------------------------------ activity
   */

  /**
   * Every `(entity_type, entity_id)` pair `admin_audit` could hold for one
   * listing, other than the listing row itself and its role grants.
   *
   * `TASK-033`'s activity log is the caller. "What has happened to this
   * business" is not one entity: a product edit, a verification decision, a
   * closure request and a name-change submission are four entity types, and the
   * log is keyed on `(entity_type, entity_id)` because that is the index it
   * ships with.
   *
   * One `UNION ALL` rather than five round trips, and **ids only** — the rows
   * themselves are not wanted, just the keys to ask the audit log with.
   *
   * `LIMIT` is a bound on the query's cost, not a product rule: a listing at
   * `product.max_per_business` (500) plus its queues fits comfortably, and a
   * listing that somehow exceeded it would page the audit log from a truncated
   * key set rather than building an unbounded `IN` list. Products first so the
   * truncation, if it ever happened, would drop the oldest queue rows rather
   * than the catalogue.
   */
  async activityEntityIds(
    businessId: string,
    limit = ACTIVITY_ENTITY_LIMIT,
    manager?: EntityManager,
  ): Promise<{ entityType: string; entityId: string }[]> {
    return this.manager(manager).query<{ entityType: string; entityId: string }[]>(
      `SELECT * FROM (
           SELECT 'product'              AS "entityType", id::text AS "entityId"
             FROM products              WHERE business_id = $1
            UNION ALL
           SELECT 'business_submission', id::text
             FROM business_submissions  WHERE business_id = $1
            UNION ALL
           SELECT 'verification',        id::text
             FROM verifications         WHERE subject_type = 'business' AND subject_id = $1
            UNION ALL
           SELECT 'business_closure',    id::text
             FROM business_closures     WHERE business_id = $1
            UNION ALL
           SELECT 'business_report',     id::text
             FROM business_reports      WHERE business_id = $1
       ) refs
        LIMIT $2`,
      [businessId, limit],
    );
  }

  /*
   * -------------------------------------------------------------- data rights
   */

  /** Every listing this account owns — what erasure unclaims and export lists. */
  async businessesOwnedBy(userId: string, manager?: EntityManager): Promise<BusinessRow[]> {
    return this.manager(manager)
      .getRepository(BusinessRow)
      .find({ where: { ownerUserId: userId } });
  }

  async submissionsBy(userId: string, manager?: EntityManager): Promise<BusinessSubmissionRow[]> {
    return this.manager(manager)
      .getRepository(BusinessSubmissionRow)
      .find({ where: { submittedBy: userId }, order: { createdAt: 'ASC' } });
  }

  async reportsBy(userId: string, manager?: EntityManager): Promise<BusinessReportRow[]> {
    return this.manager(manager)
      .getRepository(BusinessReportRow)
      .find({ where: { reporterUserId: userId }, order: { createdAt: 'ASC' } });
  }

  /**
   * `AUTH-6` erasure, as three statements.
   *
   * The listing is **unclaimed, not deleted** — ADR-026: a directory entry
   * belongs to the business, not to the person who happened to claim it, and
   * deleting it would remove a public record other people review and book on
   * one individual's request. What *is* deleted is the personal half: the
   * contact addresses, evidence and statements the person typed into their own
   * submissions and reports.
   */
  async eraseUser(userId: string, manager?: EntityManager): Promise<void> {
    const entityManager = this.manager(manager);

    await entityManager.query(
      `UPDATE businesses
          SET owner_user_id = NULL, claimed_at = NULL, updated_at = now()
        WHERE owner_user_id = $1`,
      [userId],
    );
    await entityManager.query(`DELETE FROM business_submissions WHERE submitted_by = $1`, [userId]);
    await entityManager.query(`DELETE FROM business_reports WHERE reporter_user_id = $1`, [userId]);
    await entityManager.query(`DELETE FROM verifications WHERE submitted_by = $1`, [userId]);
  }
}

/** `{lat, lon}` from a projection, or `null` when the row dropped no pin. */
function toCoordinates(row: PinRow | undefined): Coordinates | null {
  if (row?.lat == null || row.lon == null) return null;
  return { latitude: Number(row.lat), longitude: Number(row.lon) };
}
