/**
 * Service areas (`GEO-2`, feature map §4 "Search radius & distance → Service
 * areas").
 *
 * Where a business will actually travel, in one of three shapes — a named
 * location, a centre with a radius, or an uploaded boundary — and one question
 * asked of them: **does this owner cover this point?**
 *
 * That question is one SQL statement rather than three, because all three
 * shapes reduce to a geometry test and PostgreSQL can `OR` them in a single
 * pass. Doing it in TypeScript would mean three round-trips and a "which shape
 * is this?" branch at every call site that ever asks.
 *
 * Unlike `locations`, there is no separate store: the surface is four
 * statements and one predicate, and splitting it would put half a file's worth
 * of indirection between the caller and the query.
 *
 * `owner_id` has no foreign key — it points at `businesses` (P19), `groups`
 * (P42) or a network (P100) — so nothing here validates that the owner exists.
 * The module that owns the entity is what knows, and it is the same module that
 * has to delete these rows when it deletes the owner (`removeAllFor`).
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import {
  boundaryPointCount,
  type Coordinates,
  type ServiceArea,
  type ServiceAreaInput,
  type ServiceAreaOwnerType,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { AuditService } from '../../config/audit.service.js';
import { GEO_AUDIT_ACTIONS, GEO_AUDIT_ENTITY_TYPES, GEO_SRID } from '../geo.constants.js';
import { BoundaryTooLargeError } from '../locations/location.service.js';

const COLUMNS = `
  id, owner_type, owner_id, label, location_id,
  ST_Y(center) AS lat,
  ST_X(center) AS lon,
  radius_m,
  (geom IS NOT NULL) AS has_polygon,
  created_at, updated_at
`;

interface ServiceAreaSqlRow {
  id: string;
  owner_type: ServiceAreaOwnerType;
  owner_id: string;
  label: string | null;
  location_id: string | null;
  lat: number | null;
  lon: number | null;
  radius_m: number | null;
  has_polygon: boolean;
  created_at: Date;
  updated_at: Date;
}

export class ServiceAreaNotFoundError extends Error {
  constructor(id: string) {
    super(`No service area ${id}.`);
    this.name = 'ServiceAreaNotFoundError';
  }
}

@Injectable()
export class ServiceAreaService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
  ) {}

  async listFor(ownerType: ServiceAreaOwnerType, ownerId: string): Promise<ServiceArea[]> {
    const rows: ServiceAreaSqlRow[] = await this.dataSource.query(
      `SELECT ${COLUMNS} FROM service_areas
        WHERE owner_type = $1 AND owner_id = $2
        ORDER BY created_at ASC`,
      [ownerType, ownerId],
    );
    return rows.map(toServiceArea);
  }

  async get(id: string): Promise<ServiceArea> {
    const rows: ServiceAreaSqlRow[] = await this.dataSource.query(
      `SELECT ${COLUMNS} FROM service_areas WHERE id = $1`,
      [id],
    );
    const row = rows.at(0);
    if (row === undefined) throw new ServiceAreaNotFoundError(id);
    return toServiceArea(row);
  }

  /**
   * Does any of this owner's areas cover the point?
   *
   * The three shapes, ORed in one statement:
   *
   *  - **a location** — the point is inside that location's boundary
   *    (`ST_Covers`, so a point on the border counts);
   *  - **a centre and radius** — `ST_DWithin` on a `geography`, so the radius is
   *    real metres rather than degrees;
   *  - **a boundary** — `ST_Covers` again, on the row's own geometry.
   *
   * A location-shaped area whose location has no boundary yet covers nothing,
   * and that is the honest answer: "all of Brooklyn" cannot be tested against a
   * point until somebody says where Brooklyn is.
   */
  async covers(
    ownerType: ServiceAreaOwnerType,
    ownerId: string,
    point: Coordinates,
  ): Promise<boolean> {
    const rows: { covered: boolean }[] = await this.dataSource.query(
      `SELECT EXISTS (
         SELECT 1
           FROM service_areas area
           LEFT JOIN locations location ON location.id = area.location_id
          WHERE area.owner_type = $1
            AND area.owner_id = $2
            AND (
              ST_Covers(location.geom, ST_SetSRID(ST_MakePoint($3, $4), ${String(GEO_SRID)}))
              OR (area.center IS NOT NULL AND ST_DWithin(
                    area.center::geography,
                    ST_SetSRID(ST_MakePoint($3, $4), ${String(GEO_SRID)})::geography,
                    area.radius_m))
              OR ST_Covers(area.geom, ST_SetSRID(ST_MakePoint($3, $4), ${String(GEO_SRID)}))
            )
       ) AS covered`,
      [ownerType, ownerId, point.longitude, point.latitude],
    );
    return rows.at(0)?.covered === true;
  }

  async create(input: ServiceAreaInput, actorId: string | null): Promise<ServiceArea> {
    await this.assertBoundaryFits(input);

    return this.dataSource.transaction(async (manager) => {
      const created = await this.insert(input, manager);
      await this.audit.record(
        {
          actorId,
          action: GEO_AUDIT_ACTIONS.serviceAreaCreate,
          entityType: GEO_AUDIT_ENTITY_TYPES.serviceArea,
          entityId: created.id,
          before: null,
          after: created,
        },
        manager,
      );
      return created;
    });
  }

  /** A whole-row replace, for the reason `LocationService.update` is one. */
  async update(id: string, input: ServiceAreaInput, actorId: string | null): Promise<ServiceArea> {
    await this.assertBoundaryFits(input);
    const before = await this.get(id);

    return this.dataSource.transaction(async (manager) => {
      // A CTE, so the statement TypeORM sees is a SELECT — see the note in
      // `LocationStore` about `[rows, rowCount]`.
      const rows: ServiceAreaSqlRow[] = await manager.query(
        `WITH updated AS (
           UPDATE service_areas SET
             owner_type = $2, owner_id = $3, label = $4, location_id = $5,
             center = ${pointExpression(6, 7)},
             radius_m = $8,
             geom = ${boundaryExpression(9)},
             updated_at = now()
           WHERE id = $1
           RETURNING *
         )
         SELECT ${COLUMNS} FROM updated`,
        [id, ...writeValues(input)],
      );
      const row = rows.at(0);
      if (row === undefined) throw new ServiceAreaNotFoundError(id);
      const after = toServiceArea(row);

      await this.audit.record(
        {
          actorId,
          action: GEO_AUDIT_ACTIONS.serviceAreaUpdate,
          entityType: GEO_AUDIT_ENTITY_TYPES.serviceArea,
          entityId: id,
          before,
          after,
        },
        manager,
      );
      return after;
    });
  }

  async remove(id: string, actorId: string | null): Promise<void> {
    const before = await this.get(id);

    await this.dataSource.transaction(async (manager) => {
      await manager.query('DELETE FROM service_areas WHERE id = $1', [id]);
      await this.audit.record(
        {
          actorId,
          action: GEO_AUDIT_ACTIONS.serviceAreaDelete,
          entityType: GEO_AUDIT_ENTITY_TYPES.serviceArea,
          entityId: id,
          before,
          after: null,
        },
        manager,
      );
    });
  }

  /**
   * Every area of one owner, removed.
   *
   * Exported for the modules that own the entities these rows point at: with no
   * foreign key there is no cascade, so deleting a business (P19) has to say so
   * here. Unaudited on purpose — the owner's own deletion is the audited event,
   * and a second row per service area would bury it.
   */
  async removeAllFor(
    ownerType: ServiceAreaOwnerType,
    ownerId: string,
    manager?: EntityManager,
  ): Promise<number> {
    const runner = manager ?? this.dataSource.manager;
    const rows: { id: string }[] = await runner.query(
      `WITH deleted AS (
         DELETE FROM service_areas WHERE owner_type = $1 AND owner_id = $2 RETURNING id
       )
       SELECT id FROM deleted`,
      [ownerType, ownerId],
    );
    return rows.length;
  }

  /* ---------------------------------------------------------------- private */

  private async assertBoundaryFits(input: ServiceAreaInput): Promise<void> {
    if (input.boundary == null) return;

    const limit = await this.config.get('geo.max_polygon_points');
    const points = boundaryPointCount(input.boundary);
    if (points > limit) throw new BoundaryTooLargeError(points, limit);
  }

  private async insert(input: ServiceAreaInput, manager: EntityManager): Promise<ServiceArea> {
    const rows: ServiceAreaSqlRow[] = await manager.query(
      `INSERT INTO service_areas
         (owner_type, owner_id, label, location_id, center, radius_m, geom)
       VALUES ($1, $2, $3, $4, ${pointExpression(5, 6)}, $7, ${boundaryExpression(8)})
       RETURNING ${COLUMNS}`,
      writeValues(input),
    );
    const row = rows.at(0);
    if (row === undefined) throw new Error('A RETURNING clause produced no row');
    return toServiceArea(row);
  }
}

/** The seven values every write binds, in the order both statements expect. */
function writeValues(input: ServiceAreaInput): unknown[] {
  return [
    input.ownerType,
    input.ownerId,
    input.label ?? null,
    input.locationId ?? null,
    input.center?.longitude ?? null,
    input.center?.latitude ?? null,
    input.radiusM ?? null,
    input.boundary == null ? null : JSON.stringify(input.boundary),
  ];
}

function pointExpression(lonParam: number, latParam: number): string {
  return (
    `CASE WHEN $${String(lonParam)}::double precision IS NULL THEN NULL ` +
    `ELSE ST_SetSRID(ST_MakePoint($${String(lonParam)}, $${String(latParam)}), ${String(GEO_SRID)}) END`
  );
}

function boundaryExpression(param: number): string {
  return (
    `CASE WHEN $${String(param)}::text IS NULL THEN NULL ` +
    `ELSE ST_SetSRID(ST_Multi(ST_MakeValid(ST_GeomFromGeoJSON($${String(param)}))), ${String(GEO_SRID)}) END`
  );
}

function toServiceArea(row: ServiceAreaSqlRow): ServiceArea {
  return {
    id: row.id,
    ownerType: row.owner_type,
    ownerId: row.owner_id,
    label: row.label,
    locationId: row.location_id,
    center:
      row.lat === null || row.lon === null
        ? null
        : { latitude: Number(row.lat), longitude: Number(row.lon) },
    radiusM: row.radius_m === null ? null : Number(row.radius_m),
    hasPolygon: row.has_polygon,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}
