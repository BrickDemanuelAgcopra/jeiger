/**
 * Service areas: the audit, the size guard, and the SQL the three shapes
 * produce (`GEO-2`, feature map §4).
 *
 * The `covers()` predicate itself is one statement over three geometry tests
 * and is asserted against a real PostGIS in `geo.integration.test.ts` — a fake
 * `ST_DWithin` proves nothing. What is asserted here is everything around it,
 * including the shape of the statements: which columns each of the three shapes
 * binds, so a `center` written without a `radius_m` would fail here rather than
 * against a CHECK constraint in production.
 */

import { describe, expect, it } from 'vitest';
import type { DataSource, EntityManager } from 'typeorm';
import type { ServiceAreaInput } from '@jeiger/contracts';

import { GEO_AUDIT_ACTIONS } from '../../../src/modules/geo/geo.constants.js';
import { BoundaryTooLargeError } from '../../../src/modules/geo/locations/location.service.js';
import {
  ServiceAreaNotFoundError,
  ServiceAreaService,
} from '../../../src/modules/geo/service-areas/service-area.service.js';
import type { AuditService } from '../../../src/modules/config/audit.service.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import { FakeConfigStore } from './support/fakes.js';

const OWNER = '44444444-4444-4444-8444-000000000001';
const AREA = '44444444-4444-4444-8444-000000000002';
const LOCATION = '44444444-4444-4444-8444-000000000003';
const ACTOR = '44444444-4444-4444-8444-0000000000aa';

const SQUARE: [number, number][] = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
  [0, 0],
];

const ROW = {
  id: AREA,
  owner_type: 'business',
  owner_id: OWNER,
  label: 'Delivery',
  location_id: null,
  lat: 40.75,
  lon: -73.97,
  radius_m: 30_000,
  has_polygon: false,
  created_at: new Date('2026-09-08T00:00:00.000Z'),
  updated_at: new Date('2026-09-08T00:00:00.000Z'),
};

interface Harness {
  readonly service: ServiceAreaService;
  readonly queries: { sql: string; values: unknown[] }[];
  readonly audited: { action: string; entityId: string; before: unknown; after: unknown }[];
}

function harness(rows: unknown[] = [ROW], config = new FakeConfigStore()): Harness {
  const queries: Harness['queries'] = [];
  const audited: Harness['audited'] = [];

  const run = async (sql: string, values: unknown[] = []): Promise<unknown[]> => {
    queries.push({ sql, values });
    return rows;
  };

  const dataSource = {
    manager: { query: run },
    query: run,
    async transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
      return work({ query: run } as unknown as EntityManager);
    },
  } as unknown as DataSource;

  const audit = {
    async record(entry: Harness['audited'][number]) {
      audited.push(entry);
    },
  } as unknown as AuditService;

  return {
    queries,
    audited,
    service: new ServiceAreaService(dataSource, config as unknown as ConfigStore, audit),
  };
}

describe('ServiceAreaService — reads', () => {
  it('lists one owner’s areas and maps the point back to named fields', async () => {
    const { service, queries } = harness();

    expect(await service.listFor('business', OWNER)).toEqual([
      {
        id: AREA,
        ownerType: 'business',
        ownerId: OWNER,
        label: 'Delivery',
        locationId: null,
        center: { latitude: 40.75, longitude: -73.97 },
        radiusM: 30_000,
        hasPolygon: false,
        createdAt: '2026-09-08T00:00:00.000Z',
        updatedAt: '2026-09-08T00:00:00.000Z',
      },
    ]);
    expect(queries[0]?.values).toEqual(['business', OWNER]);
  });

  it('raises a named failure for an id that names nothing', async () => {
    const { service } = harness([]);

    await expect(service.get(AREA)).rejects.toThrow(ServiceAreaNotFoundError);
  });

  it('asks one statement whether an owner covers a point', async () => {
    // Three shapes ORed in a single pass, rather than three round-trips and a
    // "which shape is this?" branch at every call site.
    const { service, queries } = harness([{ covered: true }]);

    expect(await service.covers('business', OWNER, { latitude: 40.75, longitude: -73.97 })).toBe(
      true,
    );
    expect(queries).toHaveLength(1);
    expect(queries[0]?.sql).toContain('ST_Covers(location.geom');
    expect(queries[0]?.sql).toContain('ST_DWithin');
    expect(queries[0]?.sql).toContain('ST_Covers(area.geom');
    expect(queries[0]?.values).toEqual(['business', OWNER, -73.97, 40.75]);
  });

  it('reads no coverage as false rather than as an error', async () => {
    const { service } = harness([]);

    expect(await service.covers('business', OWNER, { latitude: 0, longitude: 0 })).toBe(false);
  });
});

describe('ServiceAreaService — writes', () => {
  const radiusInput: ServiceAreaInput = {
    ownerType: 'business',
    ownerId: OWNER,
    center: { latitude: 40.75, longitude: -73.97 },
    radiusM: 30_000,
  };

  it('binds the seven write values in the order both statements expect', async () => {
    const { service, queries } = harness();

    await service.create(radiusInput, ACTOR);

    expect(queries[0]?.values).toEqual([
      'business',
      OWNER,
      null,
      null,
      // Longitude first, because that is the order `ST_MakePoint` takes.
      -73.97,
      40.75,
      30_000,
      null,
    ]);
  });

  it('serialises a boundary for ST_GeomFromGeoJSON', async () => {
    const { service, queries } = harness();

    await service.create(
      {
        ownerType: 'business',
        ownerId: OWNER,
        boundary: { type: 'Polygon', coordinates: [SQUARE] },
      },
      ACTOR,
    );

    expect(queries[0]?.sql).toContain('ST_GeomFromGeoJSON');
    expect(queries[0]?.values.at(-1)).toBe(
      JSON.stringify({ type: 'Polygon', coordinates: [SQUARE] }),
    );
  });

  it('binds a location-shaped area with no geometry at all', async () => {
    const { service, queries } = harness();

    await service.create({ ownerType: 'business', ownerId: OWNER, locationId: LOCATION }, ACTOR);

    expect(queries[0]?.values).toEqual(['business', OWNER, null, LOCATION, null, null, null, null]);
  });

  it('audits a create with no before', async () => {
    const { service, audited } = harness();

    await service.create(radiusInput, ACTOR);

    expect(audited[0]).toMatchObject({
      action: GEO_AUDIT_ACTIONS.serviceAreaCreate,
      entityId: AREA,
      before: null,
    });
  });

  it('audits an update with both sides', async () => {
    const { service, audited } = harness();

    await service.update(AREA, radiusInput, ACTOR);

    expect(audited[0]).toMatchObject({ action: GEO_AUDIT_ACTIONS.serviceAreaUpdate });
    expect(audited[0]?.before).not.toBeNull();
    expect(audited[0]?.after).not.toBeNull();
  });

  it('refuses a boundary above geo.max_polygon_points before touching the database', async () => {
    const config = new FakeConfigStore();
    config.set('geo.max_polygon_points', 4);
    const { service, queries } = harness([ROW], config);

    await expect(
      service.create(
        {
          ownerType: 'business',
          ownerId: OWNER,
          boundary: { type: 'Polygon', coordinates: [SQUARE] },
        },
        ACTOR,
      ),
    ).rejects.toThrow(BoundaryTooLargeError);
    expect(queries).toEqual([]);
  });

  it('audits a delete with no after', async () => {
    const { service, audited } = harness();

    await service.remove(AREA, ACTOR);

    expect(audited[0]).toMatchObject({ action: GEO_AUDIT_ACTIONS.serviceAreaDelete, after: null });
  });

  it('refuses to delete an area that does not exist', async () => {
    const { service } = harness([]);

    await expect(service.remove(AREA, ACTOR)).rejects.toThrow(ServiceAreaNotFoundError);
  });

  it('removes every area of one owner without an audit row each', async () => {
    // The owner's own deletion is the audited event; a row per service area
    // would bury it. Exported for P19, which has no cascade to rely on.
    const { service, audited, queries } = harness([{ id: AREA }, { id: 'x' }]);

    expect(await service.removeAllFor('business', OWNER)).toBe(2);
    expect(audited).toEqual([]);
    expect(queries[0]?.sql).toContain('DELETE FROM service_areas');
  });
});
