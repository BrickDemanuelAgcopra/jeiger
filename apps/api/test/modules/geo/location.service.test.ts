/**
 * `LocationService` — the rules around the SQL (`GEO-1`, `GEO-2`).
 *
 * The store is faked; the statements themselves are exercised against a real
 * PostGIS in `geo.integration.test.ts`. What is here is everything the service
 * adds and the store does not: the radius bounds, the polygon size guard, the
 * audit row inside the transaction, and the translation of a PostgreSQL
 * constraint violation into a failure a console can render.
 *
 * That last one is worth a note. The hierarchy rule, the slug uniqueness and
 * "only a country may have no parent" are all enforced by the database, and a
 * service that pre-checked them would be writing each rule twice and racing on
 * both. Reading the SQLSTATE back is the version that cannot disagree with the
 * schema — and these tests are what make sure it produces a sentence rather
 * than a 500.
 */

import { describe, expect, it } from 'vitest';
import type { DataSource, EntityManager } from 'typeorm';
import type { Location, LocationInput } from '@jeiger/contracts';

import {
  BoundaryTooLargeError,
  LocationConflictError,
  LocationHasChildrenError,
  LocationHierarchyError,
  LocationNotFoundError,
  LocationService,
} from '../../../src/modules/geo/locations/location.service.js';
import { GEO_AUDIT_ACTIONS } from '../../../src/modules/geo/geo.constants.js';
import type { LocationStore } from '../../../src/modules/geo/locations/location.store.js';
import type { AuditService } from '../../../src/modules/config/audit.service.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import type { GeoFeatureRuleService } from '../../../src/modules/geo/rules/geo-feature-rule.service.js';
import { FakeConfigStore } from './support/fakes.js';

const US = 'eeeeeeee-0000-4000-8000-000000000001';
const NYC = 'eeeeeeee-0000-4000-8000-000000000002';
const ACTOR = 'eeeeeeee-0000-4000-8000-0000000000aa';

const SQUARE: [number, number][] = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
  [0, 0],
];

function location(overrides: Partial<Location> = {}): Location {
  return {
    id: NYC,
    kind: 'city',
    parentId: US,
    name: 'New York City',
    slug: 'new-york-city',
    code: null,
    centroid: { latitude: 40.75, longitude: -73.97 },
    hasPolygon: false,
    timezone: null,
    currency: null,
    language: null,
    featured: false,
    supported: true,
    overrides: {},
    externalRef: null,
    population: null,
    createdAt: '2026-09-08T00:00:00.000Z',
    updatedAt: '2026-09-08T00:00:00.000Z',
    ...overrides,
  };
}

const INPUT: LocationInput = {
  kind: 'city',
  parentId: US,
  name: 'New York City',
  slug: 'new-york-city',
  featured: false,
  supported: true,
  overrides: {},
};

interface StoreBehaviour {
  row?: Location | undefined;
  containing?: Location | undefined;
  children?: boolean;
  radiusRows?: { location: Location; distanceM: number }[];
  throwOnWrite?: { code?: string; message: string } | undefined;
}

interface Harness {
  readonly service: LocationService;
  readonly config: FakeConfigStore;
  readonly audited: { action: string; entityId: string; before: unknown; after: unknown }[];
  readonly store: { radiusQueries: unknown[]; boundaries: unknown[] };
  readonly containingLookups: { count: number };
  readonly invalidated: { count: number };
}

function harness(behaviour: StoreBehaviour = {}, config = new FakeConfigStore()): Harness {
  const radiusQueries: unknown[] = [];
  const boundaries: unknown[] = [];
  const containingLookups = { count: 0 };
  const audited: Harness['audited'] = [];
  const invalidated = { count: 0 };

  const raise = (): never => {
    const error = new Error(behaviour.throwOnWrite?.message ?? 'refused');
    (error as { code?: string }).code = behaviour.throwOnWrite?.code;
    throw error;
  };

  const store = {
    radiusQueries,
    boundaries,
    async findById() {
      return behaviour.row;
    },
    async ancestors(id: string) {
      return behaviour.row !== undefined && id === NYC
        ? [
            {
              id: US,
              kind: 'country',
              name: 'United States',
              slug: 'us',
              code: 'US',
              supported: true,
            },
            { id: NYC, kind: 'city', name: 'NYC', slug: 'nyc', code: null, supported: true },
          ]
        : [];
    },
    async containingPoint() {
      containingLookups.count += 1;
      return behaviour.containing;
    },
    async withinRadius(query: unknown) {
      radiusQueries.push(query);
      return behaviour.radiusRows ?? [];
    },
    async hasChildren() {
      return behaviour.children === true;
    },
    async boundary() {
      return undefined;
    },
    async create() {
      if (behaviour.throwOnWrite !== undefined) raise();
      return location();
    },
    async update() {
      if (behaviour.throwOnWrite !== undefined) raise();
      return location({ name: 'Renamed' });
    },
    async setBoundary(_id: string, boundary: unknown) {
      boundaries.push(boundary);
      return location({ hasPolygon: boundary !== null });
    },
    async remove() {
      return true;
    },
  } as unknown as LocationStore;

  const dataSource = {
    async transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
      return work({} as EntityManager);
    },
  } as unknown as DataSource;

  const audit = {
    async record(entry: { action: string; entityId: string; before: unknown; after: unknown }) {
      audited.push(entry);
    },
  } as unknown as AuditService;

  const rules = {
    async invalidate() {
      invalidated.count += 1;
    },
  } as unknown as GeoFeatureRuleService;

  return {
    config,
    audited,
    invalidated,
    containingLookups,
    store: store as unknown as Harness['store'],
    service: new LocationService(store, dataSource, config as unknown as ConfigStore, audit, rules),
  };
}

describe('LocationService — reads', () => {
  it('raises a named failure for an id that names nothing', async () => {
    const { service } = harness();

    await expect(service.get(NYC)).rejects.toThrow(LocationNotFoundError);
    await expect(service.ancestors(NYC)).rejects.toThrow(LocationNotFoundError);
    await expect(service.boundary(NYC)).rejects.toThrow(LocationNotFoundError);
  });
});

describe('LocationService.search', () => {
  it('applies the configured default radius and algorithm', async () => {
    const { service, store } = harness();

    const result = await service.search({ center: { latitude: 40.75, longitude: -73.97 } });

    expect(result.radiusKm).toBe(25);
    expect(result.algorithm).toBe('geodesic');
    expect(store.radiusQueries[0]).toMatchObject({ radiusM: 25_000, supportedOnly: true });
  });

  it('clamps rather than refuses a radius above the ceiling', async () => {
    // A client asking for 500km on a platform capped at 160 means "as far as
    // you go", not "give me a 400".
    const { service } = harness();

    expect(
      (await service.search({ center: { latitude: 0, longitude: 0 }, radiusKm: 500 })).radiusKm,
    ).toBe(160);
  });

  it('honours a location’s own radius overrides over the config row', async () => {
    const { service } = harness({
      containing: location({ overrides: { defaultRadiusKm: 5, maxRadiusKm: 10 } }),
    });

    expect((await service.search({ center: { latitude: 0, longitude: 0 } })).radiusKm).toBe(5);
  });

  it('does not look up the containing location when the caller states a radius', async () => {
    // The override lookup is a second spatial query; it is only worth paying
    // when a default actually has to be resolved.
    const { service, containingLookups } = harness({
      containing: location({ overrides: { defaultRadiusKm: 5 } }),
    });

    const stated = await service.search({ center: { latitude: 0, longitude: 0 }, radiusKm: 10 });
    expect(stated.radiusKm).toBe(10);
    expect(containingLookups.count).toBe(0);

    await service.search({ center: { latitude: 0, longitude: 0 } });
    expect(containingLookups.count).toBe(1);
  });

  it('honours the spherical algorithm when the region asks for it', async () => {
    const config = new FakeConfigStore();
    config.set('geo.distance_algorithm', 'spherical');
    const { service, store } = harness({}, config);

    expect((await service.search({ center: { latitude: 0, longitude: 0 } })).algorithm).toBe(
      'spherical',
    );
    expect(store.radiusQueries[0]).toMatchObject({ algorithm: 'spherical' });
  });

  it('excludes unsupported locations unless asked for them', async () => {
    const { service, store } = harness();

    await service.search({ center: { latitude: 0, longitude: 0 }, includeUnsupported: true });
    expect(store.radiusQueries[0]).toMatchObject({ supportedOnly: false });
  });

  it('caps the page at search.max_result_count', async () => {
    const { service, store } = harness();

    await service.search({ center: { latitude: 0, longitude: 0 }, limit: 100_000 });
    expect((store.radiusQueries[0] as { limit: number }).limit).toBe(100);
  });
});

describe('LocationService — writes and audit', () => {
  it('audits a create inside the transaction', async () => {
    const { service, audited } = harness();

    await service.create(INPUT, ACTOR);

    expect(audited).toHaveLength(1);
    expect(audited[0]).toMatchObject({
      action: GEO_AUDIT_ACTIONS.locationCreate,
      entityId: NYC,
      before: null,
    });
  });

  it('audits an update with both sides of the change', async () => {
    const { service, audited } = harness({ row: location() });

    await service.update(NYC, INPUT, ACTOR);

    expect(audited[0]).toMatchObject({ action: GEO_AUDIT_ACTIONS.locationUpdate });
    const entry = audited[0];
    expect((entry?.before as Location | undefined)?.name).toBe('New York City');
    expect((entry?.after as Location | undefined)?.name).toBe('Renamed');
  });

  it('records that a boundary changed and how big it was, never the polygon', async () => {
    // Two megabytes of coordinates in an append-only log would make it
    // unreadable and unqueryable; the useful fact is who replaced the outline.
    const { service, audited } = harness({ row: location() });

    await service.setBoundary(NYC, { type: 'Polygon', coordinates: [SQUARE] }, ACTOR);

    expect(audited[0]).toMatchObject({
      action: GEO_AUDIT_ACTIONS.locationBoundary,
      before: { hasPolygon: false },
      after: { hasPolygon: true, points: 5 },
    });
  });

  it('refuses a boundary above geo.max_polygon_points before touching the database', async () => {
    const config = new FakeConfigStore();
    config.set('geo.max_polygon_points', 4);
    const { service, store } = harness({ row: location() }, config);

    await expect(
      service.setBoundary(NYC, { type: 'Polygon', coordinates: [SQUARE] }, ACTOR),
    ).rejects.toThrow(BoundaryTooLargeError);
    expect(store.boundaries).toEqual([]);
  });

  it('clears a boundary', async () => {
    const { service, store, audited } = harness({ row: location({ hasPolygon: true }) });

    await service.setBoundary(NYC, null, ACTOR);

    expect(store.boundaries).toEqual([null]);
    expect(audited[0]?.after).toEqual({ hasPolygon: false, points: 0 });
  });

  it('refuses to delete a node that still has children', async () => {
    const { service, audited } = harness({ row: location(), children: true });

    await expect(service.remove(NYC, ACTOR)).rejects.toThrow(LocationHasChildrenError);
    expect(audited).toEqual([]);
  });

  it('drops the rule cache after a delete, because the rules cascaded away', async () => {
    const { service, invalidated, audited } = harness({ row: location() });

    await service.remove(NYC, ACTOR);

    expect(audited[0]).toMatchObject({ action: GEO_AUDIT_ACTIONS.locationDelete, after: null });
    expect(invalidated.count).toBe(1);
  });
});

describe('LocationService — constraint translation', () => {
  it('turns a unique violation into a conflict with the database’s own sentence', async () => {
    const { service } = harness({
      throwOnWrite: {
        code: '23505',
        message: 'duplicate key value violates locations_parent_slug_key',
      },
    });

    await expect(service.create(INPUT, ACTOR)).rejects.toThrow(LocationConflictError);
    await expect(service.create(INPUT, ACTOR)).rejects.toThrow(/locations_parent_slug_key/u);
  });

  it('turns the hierarchy trigger into a bad request', async () => {
    const { service } = harness({
      throwOnWrite: { code: '23514', message: 'A city may not be the parent of a state' },
    });

    await expect(service.create(INPUT, ACTOR)).rejects.toThrow(LocationHierarchyError);
  });

  it('turns a foreign-key refusal into a hierarchy failure', async () => {
    const { service } = harness({
      throwOnWrite: { code: '23503', message: 'violates foreign key constraint' },
    });

    await expect(service.create(INPUT, ACTOR)).rejects.toThrow(LocationHierarchyError);
  });

  it('re-throws anything it does not recognise, rather than swallowing it', async () => {
    const { service } = harness({ throwOnWrite: { code: '08006', message: 'connection lost' } });

    await expect(service.create(INPUT, ACTOR)).rejects.toThrow(/connection lost/u);
  });

  it('lets its own not-found failure through untouched', async () => {
    const { service } = harness();

    await expect(service.update(NYC, INPUT, ACTOR)).rejects.toThrow(LocationNotFoundError);
  });
});
