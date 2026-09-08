/**
 * `LocationStore` — the statements it builds and the rows it maps back
 * (`GEO-1`, `GEO-2`).
 *
 * The SQL is executed against a real PostGIS in `geo.integration.test.ts`;
 * this file asserts the half a database cannot: **which values are bound, in
 * which order, and what comes back**. Three of those are worth the file on
 * their own:
 *
 * 1. **Longitude before latitude.** `ST_MakePoint` takes them in that order and
 *    the contract uses `{latitude, longitude}`, so every write transposes them.
 *    Getting it wrong puts New York in the Indian Ocean and no type catches it.
 * 2. **Every value is a bind parameter.** CLAUDE.md: "parameterized queries
 *    only". The filter builder is where an interpolated value would creep in.
 * 3. **`%`, `_` and `\` are escaped in a prefix search.** A city called
 *    `St_Ives` is a name, not a pattern.
 */

import { describe, expect, it } from 'vitest';
import type { DataSource, EntityManager } from 'typeorm';
import type { LocationInput } from '@jeiger/contracts';

import { LocationStore, summaryOf } from '../../../src/modules/geo/locations/location.store.js';

const NYC = '55555555-5555-4555-8555-000000000001';
const US = '55555555-5555-4555-8555-000000000002';

const ROW = {
  id: NYC,
  kind: 'city',
  parent_id: US,
  name: 'New York City',
  slug: 'new-york-city',
  code: null,
  lat: 40.75,
  lon: -73.97,
  has_polygon: true,
  timezone: 'America/New_York',
  currency: 'USD',
  language: 'en',
  featured: true,
  supported: true,
  override_json: { defaultRadiusKm: 10 },
  external_ref: 'geonames:city:5128581',
  population: 8_804_190,
  created_at: new Date('2026-09-08T00:00:00.000Z'),
  updated_at: new Date('2026-09-08T01:00:00.000Z'),
};

interface Harness {
  readonly store: LocationStore;
  readonly queries: { sql: string; values: unknown[] }[];
  readonly manager: EntityManager;
}

/** A DataSource whose `query` records what it was asked and answers from a list. */
function harness(answers: unknown[][] = [[ROW]]): Harness {
  const queries: Harness['queries'] = [];
  let call = 0;

  const query = async (sql: string, values: unknown[] = []): Promise<unknown> => {
    queries.push({ sql, values });
    const answer = answers[Math.min(call, answers.length - 1)];
    call += 1;
    return answer ?? [];
  };

  const manager = { query } as unknown as EntityManager;
  const dataSource = { manager } as unknown as DataSource;

  return { queries, manager, store: new LocationStore(dataSource) };
}

const INPUT: LocationInput = {
  kind: 'city',
  parentId: US,
  name: 'New York City',
  slug: 'new-york-city',
  code: 'NYC',
  centroid: { latitude: 40.75, longitude: -73.97 },
  timezone: 'America/New_York',
  currency: 'USD',
  language: 'en',
  featured: true,
  supported: true,
  overrides: { defaultRadiusKm: 10 },
  population: 8_804_190,
};

describe('LocationStore — row mapping', () => {
  it('turns two floats back into named coordinates and dates into ISO strings', async () => {
    const { store } = harness();

    expect(await store.findById(NYC)).toEqual({
      id: NYC,
      kind: 'city',
      parentId: US,
      name: 'New York City',
      slug: 'new-york-city',
      code: null,
      centroid: { latitude: 40.75, longitude: -73.97 },
      hasPolygon: true,
      timezone: 'America/New_York',
      currency: 'USD',
      language: 'en',
      featured: true,
      supported: true,
      overrides: { defaultRadiusKm: 10 },
      externalRef: 'geonames:city:5128581',
      population: 8_804_190,
      createdAt: '2026-09-08T00:00:00.000Z',
      updatedAt: '2026-09-08T01:00:00.000Z',
    });
  });

  it('reads a row with no centroid as a null coordinate, not as 0,0', async () => {
    const { store } = harness([[{ ...ROW, lat: null, lon: null }]]);

    expect((await store.findById(NYC))?.centroid).toBeNull();
  });

  it('defaults a missing override_json to an empty object', async () => {
    const { store } = harness([[{ ...ROW, override_json: null }]]);

    expect((await store.findById(NYC))?.overrides).toEqual({});
  });

  it('answers undefined rather than throwing for an id that names nothing', async () => {
    const { store } = harness([[]]);

    expect(await store.findById(NYC)).toBeUndefined();
  });

  it('never selects the polygon, only whether there is one', async () => {
    const { store, queries } = harness();

    await store.findById(NYC);
    expect(queries[0]?.sql).toContain('(geom IS NOT NULL) AS has_polygon');
    expect(queries[0]?.sql).not.toMatch(/\bgeom\b(?!\s+IS)/u);
  });
});

describe('LocationStore.findCountryByCode', () => {
  it('upper-cases the code and pins the kind', async () => {
    const { store, queries } = harness();

    await store.findCountryByCode('de');
    expect(queries[0]?.sql).toContain("kind = 'country'");
    expect(queries[0]?.values).toEqual(['DE']);
  });
});

describe('LocationStore.list', () => {
  it('binds every filter as a parameter, in order', async () => {
    const { store, queries } = harness([[{ count: '1' }], [ROW]]);

    await store.list({
      kind: 'city',
      parentId: US,
      featured: true,
      supported: false,
      query: 'New',
      limit: 10,
      offset: 20,
    });

    const [counted, page] = queries;
    expect(counted?.values).toEqual(['city', US, true, false, 'New%']);
    expect(page?.values).toEqual(['city', US, true, false, 'New%', 10, 20]);
    expect(page?.sql).toContain('$6 OFFSET $7');
  });

  it('asks for the roots with an IS NULL rather than a bound null', async () => {
    const { store, queries } = harness([[{ count: '0' }], []]);

    await store.list({ parentId: null, limit: 5, offset: 0 });
    expect(queries[0]?.sql).toContain('parent_id IS NULL');
    expect(queries[0]?.values).toEqual([]);
  });

  it('omits the WHERE clause entirely when nothing is filtered', async () => {
    const { store, queries } = harness([[{ count: '0' }], []]);

    await store.list({ limit: 5, offset: 0 });
    expect(queries[0]?.sql).not.toContain('WHERE');
  });

  it('escapes LIKE metacharacters, because St_Ives is a name and not a pattern', async () => {
    const { store, queries } = harness([[{ count: '0' }], []]);

    await store.list({ query: 'St_Ives 100%', limit: 5, offset: 0 });
    expect(queries[0]?.values).toEqual(['St\\_Ives 100\\%%']);
  });

  it('ignores an empty search string rather than matching everything twice', async () => {
    const { store, queries } = harness([[{ count: '0' }], []]);

    await store.list({ query: '', limit: 5, offset: 0 });
    expect(queries[0]?.values).toEqual([]);
  });

  it('reads the total back from a text-cast count', async () => {
    const { store } = harness([[{ count: '42' }], [ROW]]);

    expect((await store.list({ limit: 5, offset: 0 })).total).toBe(42);
  });
});

describe('LocationStore — spatial reads', () => {
  it('orders point-in-polygon by tier so the narrowest match wins', async () => {
    const { store, queries } = harness();

    await store.containingPoint({ latitude: 40.72, longitude: -73.99 });

    expect(queries[0]?.sql).toContain('ST_Covers(geom');
    expect(queries[0]?.sql).toContain('ORDER BY location_kind_rank(kind) DESC');
    // Longitude first — the order `ST_MakePoint` takes.
    expect(queries[0]?.values).toEqual([-73.99, 40.72]);
  });

  it('bounds the nearest-centroid fallback by a radius', async () => {
    const { store, queries } = harness();

    await store.nearest({ latitude: 53.55, longitude: 9.99 }, 'city', 160_000);

    expect(queries[0]?.sql).toContain('ST_DWithin');
    expect(queries[0]?.values).toEqual([9.99, 53.55, 'city', 160_000]);
  });

  it('uses ST_DWithin over a geography for the radius filter', async () => {
    const { store, queries } = harness([[{ ...ROW, distance_m: 1234.5 }]]);

    const hits = await store.withinRadius({
      center: { latitude: 40.75, longitude: -73.97 },
      radiusM: 50_000,
      supportedOnly: true,
      algorithm: 'geodesic',
      limit: 20,
    });

    expect(queries[0]?.sql).toContain('ST_DWithin(centroid::geography');
    expect(queries[0]?.sql).toContain('supported');
    expect(queries[0]?.values).toEqual([-73.97, 40.75, 50_000, 20]);
    expect(hits[0]?.distanceM).toBe(1234.5);
  });

  it('writes the spheroid flag as a literal, so the index can still be used', async () => {
    // A parameterised `use_spheroid` is not something PostgreSQL will plan an
    // index-assisted `ST_DWithin` against; the value comes from a closed enum.
    const geodesic = harness();
    await geodesic.store.withinRadius({
      center: { latitude: 0, longitude: 0 },
      radiusM: 1000,
      supportedOnly: false,
      algorithm: 'geodesic',
      limit: 1,
    });
    expect(geodesic.queries[0]?.sql).toContain('true) AS distance_m');

    const spherical = harness();
    await spherical.store.withinRadius({
      center: { latitude: 0, longitude: 0 },
      radiusM: 1000,
      supportedOnly: false,
      algorithm: 'spherical',
      limit: 1,
    });
    expect(spherical.queries[0]?.sql).toContain('false) AS distance_m');
  });

  it('adds the kind filter as a parameter when one is asked for', async () => {
    const { store, queries } = harness([[]]);

    await store.withinRadius({
      center: { latitude: 0, longitude: 0 },
      radiusM: 1000,
      kind: 'city',
      supportedOnly: false,
      algorithm: 'geodesic',
      limit: 5,
    });

    expect(queries[0]?.values).toEqual([0, 0, 1000, 'city', 5]);
  });

  it('reads the boundary as GeoJSON, and undefined when there is none', async () => {
    const present = harness([[{ boundary: { type: 'MultiPolygon', coordinates: [] } }]]);
    expect(await present.store.boundary(NYC)).toEqual({ type: 'MultiPolygon', coordinates: [] });
    expect(present.queries[0]?.sql).toContain('ST_AsGeoJSON(geom)::json');

    const absent = harness([[{ boundary: null }]]);
    expect(await absent.store.boundary(NYC)).toBeUndefined();
  });

  it('walks the ancestor chain broadest first', async () => {
    const { store, queries } = harness([
      [
        { id: US, kind: 'country', name: 'United States', slug: 'us', code: 'US', supported: true },
        { id: NYC, kind: 'city', name: 'NYC', slug: 'nyc', code: null, supported: true },
      ],
    ]);

    expect(await store.ancestors(NYC)).toEqual([
      { id: US, kind: 'country', name: 'United States', slug: 'us', code: 'US', supported: true },
      { id: NYC, kind: 'city', name: 'NYC', slug: 'nyc', code: null, supported: true },
    ]);
    expect(queries[0]?.sql).toContain('WITH RECURSIVE');
    expect(queries[0]?.sql).toContain('ORDER BY depth DESC');
  });
});

describe('LocationStore — writes', () => {
  it('binds an insert with longitude before latitude', async () => {
    const { store, manager, queries } = harness();

    await store.create(INPUT, manager);

    expect(queries[0]?.values).toEqual([
      'city',
      US,
      'New York City',
      'new-york-city',
      'NYC',
      -73.97,
      40.75,
      'America/New_York',
      'USD',
      'en',
      true,
      true,
      JSON.stringify({ defaultRadiusKm: 10 }),
      8_804_190,
    ]);
  });

  it('writes a null point when there is no centroid', async () => {
    const { store, manager, queries } = harness();

    await store.create({ ...INPUT, centroid: null }, manager);
    expect(queries[0]?.values.slice(5, 7)).toEqual([null, null]);
    expect(queries[0]?.sql).toContain('IS NULL THEN NULL');
  });

  it('replaces the whole row on an update, with the id first', async () => {
    const { store, manager, queries } = harness();

    await store.update(NYC, INPUT, manager);
    expect(queries[0]?.values[0]).toBe(NYC);
    expect(queries[0]?.sql).toContain('updated_at = now()');
  });

  it('answers undefined when an update matched nothing', async () => {
    const { store, manager } = harness([[]]);

    expect(await store.update(NYC, INPUT, manager)).toBeUndefined();
  });

  it('repairs, promotes and pins the SRID of an uploaded boundary', async () => {
    const { store, manager, queries } = harness();
    const boundary = {
      type: 'Polygon' as const,
      coordinates: [
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 1],
          [0, 0],
        ] as [number, number][],
      ],
    };

    await store.setBoundary(NYC, boundary, manager);

    expect(queries[0]?.sql).toContain('ST_Multi(ST_MakeValid(ST_GeomFromGeoJSON($2)))');
    // `ST_PointOnSurface`, not `ST_Centroid`: the centroid of a crescent can
    // fall outside the shape, and a pin outside its own boundary is visible.
    expect(queries[0]?.sql).toContain('ST_PointOnSurface');
    expect(queries[0]?.sql).toContain('COALESCE');
    expect(queries[0]?.values).toEqual([NYC, JSON.stringify(boundary)]);
  });

  it('clears a boundary with a statement that binds only the id', async () => {
    const { store, manager, queries } = harness();

    await store.setBoundary(NYC, null, manager);
    expect(queries[0]?.sql).toContain('geom = NULL');
    expect(queries[0]?.values).toEqual([NYC]);
  });

  it('answers undefined when a boundary write matched nothing', async () => {
    const { store, manager } = harness([[]]);

    expect(await store.setBoundary(NYC, null, manager)).toBeUndefined();
  });

  it('reads a delete through RETURNING rather than a driver row count', async () => {
    const present = harness([[{ id: NYC }]]);
    expect(await present.store.remove(NYC, present.manager)).toBe(true);
    expect(present.queries[0]?.sql).toContain('RETURNING id');

    const absent = harness([[]]);
    expect(await absent.store.remove(NYC, absent.manager)).toBe(false);
  });

  it('asks whether a node has children before a delete explains itself', async () => {
    const { store, manager } = harness([[{ exists: true }]]);

    expect(await store.hasChildren(NYC, manager)).toBe(true);
  });
});

describe('LocationStore.upsertImported', () => {
  const imported = {
    externalRef: 'geonames:city:5128581',
    kind: 'city' as const,
    parentExternalRef: 'geonames:country:US',
    name: 'New York City',
    slug: 'new-york-city',
    code: null,
    centroid: { latitude: 40.712_78, longitude: -74.006 },
    timezone: 'America/New_York',
    currency: null,
    language: null,
    population: 8_804_190,
  };

  it('does nothing at all for an empty batch', async () => {
    const { store, manager, queries } = harness();

    expect(await store.upsertImported([], manager)).toBe(0);
    expect(queries).toEqual([]);
  });

  it('casts every VALUES parameter, because a bare $n there has no type context', async () => {
    const { store, manager, queries } = harness([[{ id: NYC }]]);

    await store.upsertImported([imported], manager);

    expect(queries[0]?.sql).toContain('$7::double precision');
    expect(queries[0]?.sql).toContain('$12::integer');
    expect(queries[0]?.values).toEqual([
      'geonames:city:5128581',
      'city',
      'geonames:country:US',
      'New York City',
      'new-york-city',
      null,
      -74.006,
      40.712_78,
      'America/New_York',
      null,
      null,
      8_804_190,
    ]);
  });

  it('resolves the parent by external_ref and drops a row whose parent is missing', async () => {
    const { store, manager, queries } = harness([[{ id: NYC }]]);

    await store.upsertImported([imported], manager);

    expect(queries[0]?.sql).toContain('LEFT JOIN locations parent ON parent.external_ref');
    expect(queries[0]?.sql).toContain('WHERE incoming.parent_ref IS NULL OR parent.id IS NOT NULL');
  });

  it('never overwrites an administrator’s featured, supported or override edits', async () => {
    // Marking a city featured has to survive the next dump refresh.
    const { store, manager, queries } = harness([[{ id: NYC }]]);

    await store.upsertImported([imported], manager);
    const update = queries[0]?.sql.slice(queries[0].sql.indexOf('DO UPDATE')) ?? '';

    expect(update).toContain('name       = EXCLUDED.name');
    expect(update).not.toContain('featured');
    expect(update).not.toContain('supported');
    expect(update).not.toContain('override_json');
  });

  it('counts what it wrote through RETURNING', async () => {
    const { store, manager } = harness([[{ id: NYC }, { id: US }]]);

    expect(await store.upsertImported([imported, imported], manager)).toBe(2);
  });

  it('offsets the placeholders per row, so a batch binds each row’s own values', async () => {
    const { store, manager, queries } = harness([[{ id: NYC }]]);

    await store.upsertImported(
      [imported, { ...imported, externalRef: 'geonames:city:2' }],
      manager,
    );

    expect(queries[0]?.sql).toContain('$13::text');
    expect(queries[0]?.values).toHaveLength(24);
  });
});

describe('summaryOf', () => {
  it('keeps the five fields a breadcrumb needs and nothing else', async () => {
    const { store } = harness();
    const location = await store.findById(NYC);

    expect(summaryOf(location!)).toEqual({
      id: NYC,
      kind: 'city',
      name: 'New York City',
      slug: 'new-york-city',
      code: null,
      supported: true,
    });
  });
});
