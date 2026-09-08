/**
 * The location hierarchy as a service (`GEO-1`, `GEO-2`).
 *
 * `LocationStore` owns the SQL; this owns the rules around it — the audit row
 * every admin mutation writes inside its own transaction, the config-derived
 * radius bounds, the polygon size guard, and the translation of PostgreSQL's
 * constraint violations into failures a console can render.
 *
 * **Why constraint violations are caught rather than pre-checked.** The
 * hierarchy rule, the slug uniqueness and the "a country has no parent"
 * equivalence are all enforced by the database, and a service that re-checked
 * them first would be writing the rule twice and racing on both. Reading the
 * error code back is the version that cannot disagree with the schema.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  boundaryPointCount,
  type Coordinates,
  type DistanceAlgorithm,
  type GeoJsonMultiPolygon,
  type Location,
  type LocationBoundary,
  type LocationInput,
  type LocationKind,
  type LocationSummary,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { AuditService } from '../../config/audit.service.js';
import { GEO_AUDIT_ACTIONS, GEO_AUDIT_ENTITY_TYPES } from '../geo.constants.js';
import { GeoFeatureRuleService } from '../rules/geo-feature-rule.service.js';
import { LocationStore, type LocationDistance, type LocationFilter } from './location.store.js';

const METRES_PER_KM = 1000;

/** PostgreSQL SQLSTATEs this service reads back. */
const UNIQUE_VIOLATION = '23505';
const CHECK_VIOLATION = '23514';
const FOREIGN_KEY_VIOLATION = '23503';

export class LocationNotFoundError extends Error {
  constructor(id: string) {
    super(`No location ${id}.`);
    this.name = 'LocationNotFoundError';
  }
}

/** A slug already taken under the same parent, or an `external_ref` collision. */
export class LocationConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LocationConflictError';
  }
}

/** A parent that is not broader, a country with a parent, a bad slug. */
export class LocationHierarchyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LocationHierarchyError';
  }
}

/** A boundary above `geo.max_polygon_points`. */
export class BoundaryTooLargeError extends Error {
  constructor(
    readonly points: number,
    readonly limit: number,
  ) {
    super(
      `The boundary has ${String(points)} coordinate positions; the limit is ${String(limit)}. ` +
        'Simplify it before uploading.',
    );
    this.name = 'BoundaryTooLargeError';
  }
}

/** A delete refused because the node still has children. */
export class LocationHasChildrenError extends Error {
  constructor(id: string) {
    super(
      `Location ${id} still has children. Remove or re-parent them first — deleting a node ` +
        'with descendants would silently take everything below it.',
    );
    this.name = 'LocationHasChildrenError';
  }
}

/** What a radius search is asked for. */
export interface RadiusSearch {
  readonly center: Coordinates;
  /** Absent means "the applicable default" — see `resolveRadiusKm`. */
  readonly radiusKm?: number | undefined;
  readonly kind?: LocationKind | undefined;
  readonly includeUnsupported?: boolean | undefined;
  readonly limit?: number | undefined;
}

/** A radius search's answer, with the radius that was actually applied. */
export interface RadiusResult {
  readonly radiusKm: number;
  readonly algorithm: DistanceAlgorithm;
  readonly results: readonly LocationDistance[];
}

@Injectable()
export class LocationService {
  private readonly logger = new Logger(LocationService.name);

  constructor(
    private readonly store: LocationStore,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
    private readonly rules: GeoFeatureRuleService,
  ) {}

  /* ------------------------------------------------------------------ reads */

  async list(filter: LocationFilter): Promise<{ items: Location[]; total: number }> {
    return this.store.list(filter);
  }

  async get(id: string): Promise<Location> {
    const location = await this.store.findById(id);
    if (location === undefined) throw new LocationNotFoundError(id);
    return location;
  }

  async ancestors(id: string): Promise<LocationSummary[]> {
    const path = await this.store.ancestors(id);
    if (path.length === 0) throw new LocationNotFoundError(id);
    return path;
  }

  async boundary(id: string): Promise<GeoJsonMultiPolygon | undefined> {
    await this.get(id);
    return this.store.boundary(id);
  }

  /** Which location contains this point — the narrowest whose boundary does. */
  async containing(point: Coordinates): Promise<Location | undefined> {
    return this.store.containingPoint(point);
  }

  /**
   * `GEO-2`'s radius search.
   *
   * The radius, its ceiling and the distance algorithm are all configuration
   * (feature map §4 "Radius values, distance algorithm"), and all three can be
   * overridden per region. A caller may ask for a radius but never for one
   * above the ceiling — clamped rather than refused, because a client asking
   * for 500km on a platform capped at 160 wants "as far as you go", not a 400.
   */
  async search(query: RadiusSearch): Promise<RadiusResult> {
    const containing =
      query.radiusKm === undefined ? await this.store.containingPoint(query.center) : undefined;
    const context = await this.regionContext(containing);

    const maxRadiusKm =
      containing?.overrides.maxRadiusKm ?? (await this.config.get('search.max_radius_km', context));
    const requested =
      query.radiusKm ??
      containing?.overrides.defaultRadiusKm ??
      (await this.config.get('search.default_radius_km', context));

    const radiusKm = Math.min(Math.max(requested, 1), maxRadiusKm);
    const algorithm = await this.config.get('geo.distance_algorithm', context);
    const maxResults = await this.config.get('search.max_result_count');
    const defaultResults = await this.config.get('search.default_result_count');

    const results = await this.store.withinRadius({
      center: query.center,
      radiusM: radiusKm * METRES_PER_KM,
      kind: query.kind,
      supportedOnly: query.includeUnsupported !== true,
      algorithm,
      limit: Math.min(query.limit ?? defaultResults, maxResults),
    });

    return { radiusKm, algorithm, results };
  }

  /* ----------------------------------------------------------------- writes */

  async create(input: LocationInput, actorId: string | null): Promise<Location> {
    return this.translating(async () =>
      this.dataSource.transaction(async (manager) => {
        const created = await this.store.create(input, manager);
        await this.audit.record(
          {
            actorId,
            action: GEO_AUDIT_ACTIONS.locationCreate,
            entityType: GEO_AUDIT_ENTITY_TYPES.location,
            entityId: created.id,
            before: null,
            after: created,
          },
          manager,
        );
        return created;
      }),
    );
  }

  /**
   * A whole-row replace, like `/admin/eligibility-rules`' PUT: a location is
   * read as a whole, and a partial update of one dimension is how a hierarchy
   * comes to mean something nobody intended. The boundary has its own endpoint.
   */
  async update(id: string, input: LocationInput, actorId: string | null): Promise<Location> {
    return this.translating(async () =>
      this.dataSource.transaction(async (manager) => {
        const before = await this.store.findById(id, manager);
        if (before === undefined) throw new LocationNotFoundError(id);

        const after = await this.store.update(id, input, manager);
        if (after === undefined) throw new LocationNotFoundError(id);

        await this.audit.record(
          {
            actorId,
            action: GEO_AUDIT_ACTIONS.locationUpdate,
            entityType: GEO_AUDIT_ENTITY_TYPES.location,
            entityId: id,
            before,
            after,
          },
          manager,
        );
        return after;
      }),
    );
  }

  /**
   * Upload, replace or clear a boundary (feature map §4 "neighborhood
   * polygons").
   *
   * The audit row records *that* a boundary changed and how many positions it
   * has — never the polygon. An `admin_audit` entry holding two megabytes of
   * coordinates would make the append-only log unreadable and unqueryable, and
   * the useful fact for an auditor is "who replaced Brooklyn's outline, when".
   */
  async setBoundary(
    id: string,
    boundary: LocationBoundary | null,
    actorId: string | null,
  ): Promise<Location> {
    if (boundary !== null) {
      const limit = await this.config.get('geo.max_polygon_points');
      const points = boundaryPointCount(boundary);
      if (points > limit) throw new BoundaryTooLargeError(points, limit);
    }

    return this.translating(async () =>
      this.dataSource.transaction(async (manager) => {
        const before = await this.store.findById(id, manager);
        if (before === undefined) throw new LocationNotFoundError(id);

        const after = await this.store.setBoundary(id, boundary, manager);
        if (after === undefined) throw new LocationNotFoundError(id);

        await this.audit.record(
          {
            actorId,
            action: GEO_AUDIT_ACTIONS.locationBoundary,
            entityType: GEO_AUDIT_ENTITY_TYPES.location,
            entityId: id,
            before: { hasPolygon: before.hasPolygon },
            after: {
              hasPolygon: after.hasPolygon,
              points: boundary === null ? 0 : boundaryPointCount(boundary),
            },
          },
          manager,
        );
        return after;
      }),
    );
  }

  /**
   * Remove a location.
   *
   * Refused while it has children — the foreign key says `RESTRICT` and this
   * says why. Its `geo_feature_rules` cascade away with it, so the rule cache is
   * dropped afterwards: a cached rule pointing at a location nobody can see
   * would keep denying a capability with nothing to explain it.
   */
  async remove(id: string, actorId: string | null): Promise<void> {
    await this.translating(async () =>
      this.dataSource.transaction(async (manager) => {
        const before = await this.store.findById(id, manager);
        if (before === undefined) throw new LocationNotFoundError(id);
        if (await this.store.hasChildren(id, manager)) throw new LocationHasChildrenError(id);

        await this.store.remove(id, manager);
        await this.audit.record(
          {
            actorId,
            action: GEO_AUDIT_ACTIONS.locationDelete,
            entityType: GEO_AUDIT_ENTITY_TYPES.location,
            entityId: id,
            before,
            after: null,
          },
          manager,
        );
      }),
    );

    await this.rules.invalidate();
  }

  /* ---------------------------------------------------------------- private */

  /** The config scope a location's settings resolve at: its country. */
  private async regionContext(location: Location | undefined): Promise<{ region?: string }> {
    if (location === undefined) return {};

    const path = await this.store.ancestors(location.id);
    const code = path.find((node) => node.kind === 'country')?.code;
    return code === null || code === undefined ? {} : { region: code.toUpperCase() };
  }

  /**
   * Turn a constraint violation into a failure with a sentence in it.
   *
   * Without this an administrator naming two neighbourhoods `downtown` under
   * one city gets a 500 and a stack trace, and the console has nothing to show
   * them. Anything unrecognised is re-thrown untouched — swallowing an unknown
   * database error would be worse than the 500.
   */
  private async translating<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      const detail = messageOf(error);

      if (code === UNIQUE_VIOLATION) throw new LocationConflictError(detail);
      if (code === CHECK_VIOLATION) throw new LocationHierarchyError(detail);
      if (code === FOREIGN_KEY_VIOLATION) {
        // Either the parent does not exist, or something still references this
        // row. Both are "the hierarchy will not accept that", which is what the
        // console needs to say.
        this.logger.debug(`a locations foreign key refused the write: ${detail}`);
        throw new LocationHierarchyError(detail);
      }

      throw error;
    }
  }
}

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message;
  return 'The database refused the write.';
}
