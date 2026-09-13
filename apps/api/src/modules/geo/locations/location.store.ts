/**
 * Every statement that touches `locations`, in one place (`GEO-1`, `GEO-2`).
 *
 * A store rather than a repository, and explicit SQL rather than the query
 * builder, because the queries this module exists for have no ORM expression:
 * `ST_Covers` for point-in-polygon, `ST_DWithin` over a `::geography` cast for
 * radius, `ST_GeomFromGeoJSON` for an upload, and a `WITH RECURSIVE` walk for
 * the ancestor chain. Half of it would be raw anyway, and one access path is
 * easier to reason about — and to audit for injection — than two.
 *
 * **Every value is a bind parameter.** CLAUDE.md: "parameterized queries only".
 * The one thing interpolated into a statement is `$${n}` placeholders and the
 * boolean `use_spheroid` argument, which comes from a closed enum
 * (`DistanceAlgorithm`) and is mapped to a literal `true`/`false` here rather
 * than bound, because PostgreSQL will not plan an index-assisted `ST_DWithin`
 * against a parameterised spheroid flag.
 *
 * The store takes an `EntityManager` per call rather than holding one, so a
 * write can run inside the same transaction as its `admin_audit` row — the rule
 * CLAUDE.md states for every admin mutation.
 *
 * **Every `UPDATE` and `DELETE` that returns rows is wrapped in a CTE**, so the
 * statement TypeORM executes is a `SELECT`. That is not decoration: its
 * PostgreSQL driver answers `[rows, rowCount]` for an `UPDATE` or a `DELETE` and
 * bare `rows` for everything else, so an un-wrapped `UPDATE … RETURNING` hands
 * back an array whose first element is an *array* — which reads as a row until
 * something touches a field on it. The integration suite caught exactly that.
 * Sniffing the shape at runtime would work and would depend on a driver detail;
 * a CTE removes the ambiguity instead.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import type {
  Coordinates,
  DistanceAlgorithm,
  GeoJsonMultiPolygon,
  Location,
  LocationBoundary,
  LocationInput,
  LocationKind,
  LocationOverrides,
  LocationSummary,
} from '@jeiger/contracts';

import { GEO_SRID } from '../geo.constants.js';

/**
 * The projection every read shares.
 *
 * `centroid` is decomposed into two floats rather than returned as GeoJSON: it
 * is always a single point, `{latitude, longitude}` is the shape the contract
 * uses, and `ST_AsGeoJSON` on a point would cost a JSON parse per row for no
 * information. `geom` is never selected at all — only whether there is one.
 */
const COLUMNS = `
  id, kind, parent_id, name, slug, code,
  ST_Y(centroid) AS lat,
  ST_X(centroid) AS lon,
  (geom IS NOT NULL) AS has_polygon,
  timezone, currency, language, featured, supported,
  override_json, external_ref, population, created_at, updated_at
`;

/** One row as PostgreSQL hands it back. */
interface LocationSqlRow {
  id: string;
  kind: LocationKind;
  parent_id: string | null;
  name: string;
  slug: string;
  code: string | null;
  lat: number | null;
  lon: number | null;
  has_polygon: boolean;
  timezone: string | null;
  currency: string | null;
  language: string | null;
  featured: boolean;
  supported: boolean;
  override_json: LocationOverrides;
  external_ref: string | null;
  population: number | null;
  created_at: Date;
  updated_at: Date;
}

/** A radius hit and how far away it is, in metres. */
export interface LocationDistance {
  readonly location: Location;
  readonly distanceM: number;
}

/** What `list()` narrows by. Every field is optional and ANDed. */
export interface LocationFilter {
  readonly kind?: LocationKind | undefined;
  /** `null` means "the roots"; `undefined` means "any parent". */
  readonly parentId?: string | null | undefined;
  readonly featured?: boolean | undefined;
  readonly supported?: boolean | undefined;
  /** Prefix match on the name, case-insensitive. */
  readonly query?: string | undefined;
  readonly limit: number;
  readonly offset: number;
}

export interface RadiusQuery {
  readonly center: Coordinates;
  readonly radiusM: number;
  readonly kind?: LocationKind | undefined;
  readonly supportedOnly: boolean;
  readonly algorithm: DistanceAlgorithm;
  readonly limit: number;
}

/** One GeoNames row on its way into the table. */
export interface ImportedLocation {
  readonly externalRef: string;
  readonly kind: LocationKind;
  readonly parentExternalRef: string | null;
  readonly name: string;
  readonly slug: string;
  readonly code: string | null;
  readonly centroid: Coordinates | null;
  readonly timezone: string | null;
  readonly currency: string | null;
  readonly language: string | null;
  readonly population: number | null;
}

@Injectable()
export class LocationStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** The manager a read uses when the caller is not in a transaction. */
  private get reader(): EntityManager {
    return this.dataSource.manager;
  }

  async findById(id: string, manager: EntityManager = this.reader): Promise<Location | undefined> {
    const rows: LocationSqlRow[] = await manager.query(
      `SELECT ${COLUMNS} FROM locations WHERE id = $1`,
      [id],
    );
    const row = rows.at(0);
    return row === undefined ? undefined : toLocation(row);
  }

  /**
   * A country by its ISO-3166-1 alpha-2 code.
   *
   * The entry point for everything the `can()` pipeline does: a request carries
   * a country code, and the rules engine needs the node it names.
   */
  async findCountryByCode(
    code: string,
    manager: EntityManager = this.reader,
  ): Promise<Location | undefined> {
    const rows: LocationSqlRow[] = await manager.query(
      `SELECT ${COLUMNS} FROM locations WHERE kind = 'country' AND code = $1`,
      [code.toUpperCase()],
    );
    const row = rows.at(0);
    return row === undefined ? undefined : toLocation(row);
  }

  /**
   * A node by the external identifier it was imported or seeded under.
   *
   * `external_ref` is the import's idempotency key (see `upsertImported`), and
   * `upsertImported` answers with a count rather than with rows — which is
   * right for a batch of twenty-five thousand cities and useless to a caller
   * that needs the surrogate key of the three it just wrote. P41's staging seed
   * is that caller: it publishes the pilot region's ids for the business
   * fixture to hang off.
   */
  async findByExternalRef(
    externalRef: string,
    manager: EntityManager = this.reader,
  ): Promise<Location | undefined> {
    const rows: LocationSqlRow[] = await manager.query(
      `SELECT ${COLUMNS} FROM locations WHERE external_ref = $1`,
      [externalRef],
    );
    const row = rows.at(0);
    return row === undefined ? undefined : toLocation(row);
  }

  async list(
    filter: LocationFilter,
    manager: EntityManager = this.reader,
  ): Promise<{ items: Location[]; total: number }> {
    const where: string[] = [];
    const values: unknown[] = [];

    if (filter.kind !== undefined) {
      values.push(filter.kind);
      where.push(`kind = $${String(values.length)}`);
    }
    if (filter.parentId === null) {
      where.push('parent_id IS NULL');
    } else if (filter.parentId !== undefined) {
      values.push(filter.parentId);
      where.push(`parent_id = $${String(values.length)}`);
    }
    if (filter.featured !== undefined) {
      values.push(filter.featured);
      where.push(`featured = $${String(values.length)}`);
    }
    if (filter.supported !== undefined) {
      values.push(filter.supported);
      where.push(`supported = $${String(values.length)}`);
    }
    if (filter.query !== undefined && filter.query.length > 0) {
      // A prefix match rather than `%q%`: this is a type-ahead over a table with
      // hundreds of thousands of rows, and a leading wildcard cannot use an
      // index. Full-text and typo tolerance belong to OpenSearch (P21).
      values.push(`${escapeLikePrefix(filter.query)}%`);
      where.push(`name ILIKE $${String(values.length)}`);
    }

    const clause = where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`;

    const counted: { count: string }[] = await manager.query(
      `SELECT count(*)::text AS count FROM locations ${clause}`,
      values,
    );

    // A new array rather than pushing onto `values`: the count above already
    // holds a reference to it, and a shared bind list that grows after the
    // statement using it has run is the kind of aliasing that reads as harmless
    // until somebody logs the queries.
    const paged = [...values, filter.limit, filter.offset];
    const rows: LocationSqlRow[] = await manager.query(
      `SELECT ${COLUMNS} FROM locations ${clause}
       ORDER BY featured DESC, population DESC NULLS LAST, name ASC
       LIMIT $${String(paged.length - 1)} OFFSET $${String(paged.length)}`,
      paged,
    );

    return { items: rows.map(toLocation), total: Number(counted.at(0)?.count ?? '0') };
  }

  /**
   * A location and every ancestor, **broadest first**, including the location
   * itself.
   *
   * The order a breadcrumb renders and the order `evaluateGeoFeatureRules`
   * expects. Bounded without a depth limit: the hierarchy trigger makes a
   * parent strictly broader than its child, so the chain can be at most as long
   * as `LOCATION_KINDS` and a cycle cannot exist.
   */
  async ancestors(id: string, manager: EntityManager = this.reader): Promise<LocationSummary[]> {
    const rows: (LocationSqlRow & { depth: number })[] = await manager.query(
      `WITH RECURSIVE chain AS (
         SELECT l.*, 0 AS depth FROM locations l WHERE l.id = $1
         UNION ALL
         SELECT parent.*, chain.depth + 1
           FROM locations parent
           JOIN chain ON parent.id = chain.parent_id
       )
       SELECT id, kind, name, slug, code, supported, depth FROM chain ORDER BY depth DESC`,
      [id],
    );
    return rows.map(toSummary);
  }

  /**
   * Which location contains this point — the narrowest one whose boundary does.
   *
   * `ST_Covers` rather than `ST_Contains`, deliberately: `ST_Contains` is false
   * for a point lying exactly *on* the boundary, so a GPS fix on a city limit
   * would resolve to nothing rather than to the city. `ST_Covers` includes the
   * boundary and uses the same GIST index (verified in the P15 integration
   * suite's query plan).
   *
   * Ordering by `location_kind_rank(kind) DESC` is what makes "narrowest" mean
   * something: a point in Brooklyn is inside the United States, New York, New
   * York City *and* Brooklyn, and the useful answer is the last of those. The
   * function is the migration's, so the ranking here and the hierarchy rule the
   * trigger enforces cannot disagree.
   */
  async containingPoint(
    point: Coordinates,
    manager: EntityManager = this.reader,
  ): Promise<Location | undefined> {
    const rows: LocationSqlRow[] = await manager.query(
      `SELECT ${COLUMNS} FROM locations
        WHERE geom IS NOT NULL
          AND ST_Covers(geom, ST_SetSRID(ST_MakePoint($1, $2), ${String(GEO_SRID)}))
        ORDER BY location_kind_rank(kind) DESC, id ASC
        LIMIT 1`,
      [point.longitude, point.latitude],
    );
    const row = rows.at(0);
    return row === undefined ? undefined : toLocation(row);
  }

  /**
   * The nearest location of a given kind, for the very common case of a
   * hierarchy that has centroids and no boundaries yet.
   *
   * The GeoNames import supplies a point per city and no polygons at all, so
   * without this a fresh installation would resolve every GPS fix to nothing.
   * Bounded by a radius so a fix in the middle of the Pacific does not resolve
   * to Honolulu.
   */
  async nearest(
    point: Coordinates,
    kind: LocationKind,
    withinM: number,
    manager: EntityManager = this.reader,
  ): Promise<Location | undefined> {
    const rows: LocationSqlRow[] = await manager.query(
      `SELECT ${COLUMNS} FROM locations
        WHERE centroid IS NOT NULL AND kind = $3
          AND ST_DWithin(
                centroid::geography,
                ST_SetSRID(ST_MakePoint($1, $2), ${String(GEO_SRID)})::geography,
                $4)
        ORDER BY centroid <-> ST_SetSRID(ST_MakePoint($1, $2), ${String(GEO_SRID)})
        LIMIT 1`,
      [point.longitude, point.latitude, kind, withinM],
    );
    const row = rows.at(0);
    return row === undefined ? undefined : toLocation(row);
  }

  /**
   * `GEO-2`'s radius search, over centroids.
   *
   * `ST_DWithin` on a `::geography` is the indexable form — it rewrites to a
   * bounding-box `&&` against the GIST index and then filters — which is why
   * the radius is metres and why the filter is `ST_DWithin` rather than
   * `ST_Distance(...) < r`. The distance in the projection is the exact one, so
   * the order is right even where the two disagree at the margin.
   */
  async withinRadius(
    query: RadiusQuery,
    manager: EntityManager = this.reader,
  ): Promise<LocationDistance[]> {
    const spheroid = query.algorithm === 'geodesic' ? 'true' : 'false';
    const values: unknown[] = [query.center.longitude, query.center.latitude, query.radiusM];
    const conditions = [
      'centroid IS NOT NULL',
      `ST_DWithin(centroid::geography, ST_SetSRID(ST_MakePoint($1, $2), ${String(GEO_SRID)})::geography, $3)`,
    ];

    if (query.kind !== undefined) {
      values.push(query.kind);
      conditions.push(`kind = $${String(values.length)}`);
    }
    if (query.supportedOnly) conditions.push('supported');

    values.push(query.limit);

    const rows: (LocationSqlRow & { distance_m: number })[] = await manager.query(
      `SELECT ${COLUMNS},
              ST_Distance(
                centroid::geography,
                ST_SetSRID(ST_MakePoint($1, $2), ${String(GEO_SRID)})::geography,
                ${spheroid}) AS distance_m
         FROM locations
        WHERE ${conditions.join(' AND ')}
        ORDER BY distance_m ASC
        LIMIT $${String(values.length)}`,
      values,
    );

    return rows.map((row) => ({ location: toLocation(row), distanceM: Number(row.distance_m) }));
  }

  /** The stored boundary as GeoJSON, or `undefined` when there is none. */
  async boundary(
    id: string,
    manager: EntityManager = this.reader,
  ): Promise<GeoJsonMultiPolygon | undefined> {
    const rows: { boundary: GeoJsonMultiPolygon | null }[] = await manager.query(
      `SELECT ST_AsGeoJSON(geom)::json AS boundary FROM locations WHERE id = $1`,
      [id],
    );
    return rows.at(0)?.boundary ?? undefined;
  }

  async create(input: LocationInput, manager: EntityManager): Promise<Location> {
    const rows: LocationSqlRow[] = await manager.query(
      `INSERT INTO locations
         (kind, parent_id, name, slug, code, centroid, timezone, currency, language,
          featured, supported, override_json, population)
       VALUES ($1, $2, $3, $4, $5, ${pointExpression(6, 7)}, $8, $9, $10, $11, $12, $13, $14)
       RETURNING ${COLUMNS}`,
      [
        input.kind,
        input.parentId ?? null,
        input.name,
        input.slug,
        input.code ?? null,
        input.centroid?.longitude ?? null,
        input.centroid?.latitude ?? null,
        input.timezone ?? null,
        input.currency ?? null,
        input.language ?? null,
        input.featured,
        input.supported,
        JSON.stringify(input.overrides),
        input.population ?? null,
      ],
    );
    return toLocation(required(rows.at(0)));
  }

  /**
   * A whole-row replace, like `/admin/eligibility-rules`' PUT and for the same
   * reason: a location is read as a whole — this parent, this name, these
   * regional settings — and a partial update of one dimension is how a
   * hierarchy comes to mean something nobody intended. The boundary is the one
   * thing not replaced here, because it has its own endpoint.
   */
  async update(
    id: string,
    input: LocationInput,
    manager: EntityManager,
  ): Promise<Location | undefined> {
    const rows: LocationSqlRow[] = await manager.query(
      `WITH updated AS (
         UPDATE locations SET
           kind = $2, parent_id = $3, name = $4, slug = $5, code = $6,
           centroid = ${pointExpression(7, 8)},
           timezone = $9, currency = $10, language = $11,
           featured = $12, supported = $13, override_json = $14, population = $15,
           updated_at = now()
         WHERE id = $1
         RETURNING *
       )
       SELECT ${COLUMNS} FROM updated`,
      [
        id,
        input.kind,
        input.parentId ?? null,
        input.name,
        input.slug,
        input.code ?? null,
        input.centroid?.longitude ?? null,
        input.centroid?.latitude ?? null,
        input.timezone ?? null,
        input.currency ?? null,
        input.language ?? null,
        input.featured,
        input.supported,
        JSON.stringify(input.overrides),
        input.population ?? null,
      ],
    );
    const row = rows.at(0);
    return row === undefined ? undefined : toLocation(row);
  }

  /**
   * Store or clear a boundary.
   *
   * `ST_Multi` promotes a `Polygon`, `ST_MakeValid` repairs the
   * self-intersections almost every hand-drawn and simplified boundary has —
   * an invalid geometry makes `ST_Covers` return nonsense rather than an error,
   * which is the worst of both — and `ST_SetSRID` is belt and braces:
   * `ST_GeomFromGeoJSON` already returns 4326 (RFC 7946 fixes the CRS), but the
   * column's typmod would reject anything else and a clear error beats a
   * confusing one.
   *
   * The centroid is recomputed here when the row has none, using
   * `ST_PointOnSurface` rather than `ST_Centroid`: the centroid of a crescent —
   * a coastal city, a country with a bay — can fall outside the shape, and a
   * map pin outside its own boundary is a visible bug.
   */
  async setBoundary(
    id: string,
    boundary: LocationBoundary | null,
    manager: EntityManager,
  ): Promise<Location | undefined> {
    const rows: LocationSqlRow[] =
      boundary === null
        ? await manager.query(
            `WITH updated AS (
               UPDATE locations SET geom = NULL, updated_at = now() WHERE id = $1 RETURNING *
             )
             SELECT ${COLUMNS} FROM updated`,
            [id],
          )
        : await manager.query(
            `WITH updated AS (
               UPDATE locations SET
                 geom = ST_SetSRID(ST_Multi(ST_MakeValid(ST_GeomFromGeoJSON($2))), ${String(GEO_SRID)}),
                 centroid = COALESCE(
                   centroid,
                   ST_SetSRID(ST_PointOnSurface(ST_MakeValid(ST_GeomFromGeoJSON($2))), ${String(GEO_SRID)})),
                 updated_at = now()
               WHERE id = $1
               RETURNING *
             )
             SELECT ${COLUMNS} FROM updated`,
            [id, JSON.stringify(boundary)],
          );

    const row = rows.at(0);
    return row === undefined ? undefined : toLocation(row);
  }

  /**
   * Remove a location.
   *
   * The foreign key is `ON DELETE RESTRICT`, so a node with children refuses —
   * which is the behaviour worth having: deleting a country should not silently
   * take four thousand cities and every business that referenced them.
   */
  async remove(id: string, manager: EntityManager): Promise<boolean> {
    const rows: { id: string }[] = await manager.query(
      'WITH deleted AS (DELETE FROM locations WHERE id = $1 RETURNING id) SELECT id FROM deleted',
      [id],
    );
    return rows.length > 0;
  }

  /** Does this node have children? Asked before a delete, to explain the refusal. */
  async hasChildren(id: string, manager: EntityManager = this.reader): Promise<boolean> {
    const rows: { exists: boolean }[] = await manager.query(
      'SELECT EXISTS (SELECT 1 FROM locations WHERE parent_id = $1) AS exists',
      [id],
    );
    return rows.at(0)?.exists === true;
  }

  /**
   * Insert or refresh one batch of imported rows.
   *
   * `ON CONFLICT (external_ref)` is what makes the import idempotent — the
   * property that lets an operator re-run it after a partial failure without
   * doubling the hierarchy. An administrator's own edits are preserved on
   * purpose: `featured`, `supported` and `override_json` are never written by
   * an update, because the whole point of marking a city featured is that it
   * survives the next dump refresh.
   *
   * Parents are resolved by `external_ref` in the same statement, so a batch
   * does not need its parents' surrogate keys in hand — but it *does* need the
   * parents already inserted, which is why the importer runs countries, then
   * admin1, then admin2, then cities.
   */
  async upsertImported(rows: readonly ImportedLocation[], manager: EntityManager): Promise<number> {
    if (rows.length === 0) return 0;

    const values: unknown[] = [];
    const tuples = rows.map((row) => {
      const base = values.length;
      values.push(
        row.externalRef,
        row.kind,
        row.parentExternalRef,
        row.name,
        row.slug,
        row.code,
        row.centroid?.longitude ?? null,
        row.centroid?.latitude ?? null,
        row.timezone,
        row.currency,
        row.language,
        row.population,
      );
      // Every column is cast explicitly. A bare `$n` inside a `VALUES` list
      // used as a `FROM` item has no context to infer a type from, and
      // PostgreSQL answers "could not determine data type of parameter" —
      // which is a boot-time failure of the import and nothing else.
      const p = (offset: number, type: string): string => `$${String(base + offset)}::${type}`;
      return (
        `(${p(1, 'text')}, ${p(2, 'text')}, ${p(3, 'text')}, ${p(4, 'text')}, ` +
        `${p(5, 'text')}, ${p(6, 'text')}, ${p(7, 'double precision')}, ` +
        `${p(8, 'double precision')}, ${p(9, 'text')}, ${p(10, 'text')}, ` +
        `${p(11, 'text')}, ${p(12, 'integer')})`
      );
    });

    const written: { id: string }[] = await manager.query(
      `INSERT INTO locations (external_ref, kind, parent_id, name, slug, code, centroid,
                              timezone, currency, language, population)
       SELECT incoming.external_ref,
              incoming.kind,
              parent.id,
              incoming.name,
              incoming.slug,
              incoming.code,
              CASE WHEN incoming.lon IS NULL OR incoming.lat IS NULL THEN NULL
                   ELSE ST_SetSRID(ST_MakePoint(incoming.lon, incoming.lat), ${String(GEO_SRID)}) END,
              incoming.timezone,
              incoming.currency,
              incoming.language,
              incoming.population
         FROM (VALUES ${tuples.join(', ')}) AS incoming
              (external_ref, kind, parent_ref, name, slug, code, lon, lat,
               timezone, currency, language, population)
         LEFT JOIN locations parent ON parent.external_ref = incoming.parent_ref
        WHERE incoming.parent_ref IS NULL OR parent.id IS NOT NULL
       ON CONFLICT (external_ref) WHERE external_ref IS NOT NULL DO UPDATE SET
         name       = EXCLUDED.name,
         code       = EXCLUDED.code,
         centroid   = COALESCE(EXCLUDED.centroid, locations.centroid),
         timezone   = COALESCE(EXCLUDED.timezone, locations.timezone),
         currency   = COALESCE(EXCLUDED.currency, locations.currency),
         language   = COALESCE(EXCLUDED.language, locations.language),
         population = COALESCE(EXCLUDED.population, locations.population),
         updated_at = now()
       RETURNING id`,
      values,
    );

    return written.length;
  }
}

/**
 * `ST_MakePoint` from two bind parameters, or NULL when either is.
 *
 * The two placeholder numbers are the *only* thing interpolated, and they are
 * computed here rather than written by hand at four call sites where an
 * off-by-one would silently swap latitude and longitude.
 */
function pointExpression(lonParam: number, latParam: number): string {
  return (
    `CASE WHEN $${String(lonParam)}::double precision IS NULL ` +
    `OR $${String(latParam)}::double precision IS NULL THEN NULL ` +
    `ELSE ST_SetSRID(ST_MakePoint($${String(lonParam)}, $${String(latParam)}), ${String(GEO_SRID)}) END`
  );
}

/** `%`, `_` and `\` are LIKE metacharacters; a city called `St_Ives` is not a pattern. */
function escapeLikePrefix(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');
}

function required(row: LocationSqlRow | undefined): LocationSqlRow {
  if (row === undefined) {
    // Unreachable: every caller uses `RETURNING` on a statement that either
    // inserted a row or raised. Throwing beats a non-null assertion, which
    // would turn a genuine driver change into a confusing `undefined` later.
    throw new Error('A RETURNING clause produced no row');
  }
  return row;
}

function toLocation(row: LocationSqlRow): Location {
  return {
    id: row.id,
    kind: row.kind,
    parentId: row.parent_id,
    name: row.name,
    slug: row.slug,
    code: row.code,
    centroid:
      row.lat === null || row.lon === null
        ? null
        : { latitude: Number(row.lat), longitude: Number(row.lon) },
    hasPolygon: row.has_polygon,
    timezone: row.timezone,
    currency: row.currency,
    language: row.language,
    featured: row.featured,
    supported: row.supported,
    overrides: row.override_json ?? {},
    externalRef: row.external_ref,
    population: row.population === null ? null : Number(row.population),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

/** The five fields a resolution or a breadcrumb needs; never the whole row. */
export function summaryOf(location: Location): LocationSummary {
  return {
    id: location.id,
    kind: location.kind,
    name: location.name,
    slug: location.slug,
    code: location.code,
    supported: location.supported,
  };
}

function toSummary(
  row: Pick<LocationSqlRow, 'id' | 'kind' | 'name' | 'slug' | 'code' | 'supported'>,
): LocationSummary {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    slug: row.slug,
    code: row.code,
    supported: row.supported,
  };
}
