/**
 * The GeoNames import's orchestration (`GEO-1`).
 *
 * The store is faked, because what is worth asserting here is not the SQL — the
 * upsert is exercised against a real PostgreSQL in `geo.integration.test.ts` —
 * but the two decisions this file makes on real data:
 *
 * 1. **Which parent a city gets** when the administrative division it names is
 *    not in the dumps. Routine, and dropping the city over it would lose the
 *    city.
 * 2. **What happens when two places share a slug under one parent.** The unique
 *    index refuses and takes the whole batch with it, so the batch is replayed
 *    one row at a time with the geoname id appended. This is the difference
 *    between an import that works on the real dataset and one that dies
 *    somewhere in the United States.
 */

import { describe, expect, it } from 'vitest';
import type { DataSource, EntityManager } from 'typeorm';

import { LocationImportService } from '../../../src/modules/geo/import/location-import.service.js';
import { GEONAMES_REF } from '../../../src/modules/geo/import/geonames.parser.js';
import type { GeoNamesSource } from '../../../src/modules/geo/import/geonames.types.js';
import type {
  ImportedLocation,
  LocationStore,
} from '../../../src/modules/geo/locations/location.store.js';
import { ADMIN1, ADMIN2, CITIES, COUNTRY_INFO } from './fixtures/geonames.js';

/** A source backed by the fixtures, so the whole pipeline runs on real rows. */
function fixtureSource(overrides: Record<string, string> = {}): GeoNamesSource {
  const files: Record<string, string> = {
    'countryInfo.txt': COUNTRY_INFO,
    'admin1CodesASCII.txt': ADMIN1,
    'admin2Codes.txt': ADMIN2,
    'cities15000.zip': CITIES,
    ...overrides,
  };

  return {
    describe: 'fixtures',
    async read(fileName: string) {
      const text = files[fileName];
      if (text === undefined) throw new Error(`no fixture for ${fileName}`);
      return text;
    },
  };
}

interface FakeStore extends LocationStore {
  readonly written: ImportedLocation[];
  /** `parentRef|slug` pairs already taken, to make a collision happen. */
  readonly taken: Set<string>;
}

/**
 * A store that records what it was asked to write, and refuses a duplicate
 * `(parent, slug)` the way `locations_parent_slug_key` does.
 */
function fakeStore(taken: Iterable<string> = []): FakeStore {
  const written: ImportedLocation[] = [];
  const claimed = new Set(taken);

  const store = {
    written,
    taken: claimed,
    async upsertImported(rows: readonly ImportedLocation[]) {
      for (const row of rows) {
        const key = `${row.parentExternalRef ?? 'root'}|${row.slug}`;
        if (claimed.has(key)) {
          const error = new Error('duplicate key value violates unique constraint');
          (error as { code?: string }).code = '23505';
          throw error;
        }
        claimed.add(key);
        written.push(row);
      }
      return rows.length;
    },
  } as unknown as FakeStore;

  return store;
}

/** A DataSource whose `transaction` just runs the callback. */
function fakeDataSource(refs: readonly string[] = []): DataSource {
  return {
    async transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
      return work({} as EntityManager);
    },
    async query() {
      return refs.map((ref) => ({ external_ref: ref }));
    },
  } as unknown as DataSource;
}

describe('LocationImportService', () => {
  it('runs the four phases and reports each tier', async () => {
    const store = fakeStore();
    // The known refs the city phase resolves parents against: everything the
    // administrative phases would have written.
    const known = [
      GEONAMES_REF.country('US'),
      GEONAMES_REF.country('CH'),
      GEONAMES_REF.country('MC'),
      GEONAMES_REF.country('JP'),
      GEONAMES_REF.admin1('US.NY'),
      GEONAMES_REF.admin1('US.CA'),
      GEONAMES_REF.admin1('CH.ZH'),
      GEONAMES_REF.admin2('US.NY.061'),
    ];
    const service = new LocationImportService(store, fakeDataSource(known));

    const summary = await service.run(fixtureSource());

    expect(summary).toMatchObject({
      source: 'fixtures',
      countries: 4,
      states: 4,
      counties: 2,
      cities: 5,
      skipped: 0,
    });
  });

  it('gives a city the narrowest parent that actually exists', async () => {
    const store = fakeStore();
    const service = new LocationImportService(
      store,
      // `US.CA.075` (San Francisco's county) is deliberately absent, as it is
      // in the real `admin2Codes.txt` fixture.
      fakeDataSource([
        GEONAMES_REF.country('US'),
        GEONAMES_REF.admin1('US.NY'),
        GEONAMES_REF.admin1('US.CA'),
        GEONAMES_REF.admin2('US.NY.061'),
      ]),
    );

    await service.run(fixtureSource(), {
      includeAdmin1: false,
      includeAdmin2: false,
    });

    const byName = new Map(store.written.map((row) => [row.name, row.parentExternalRef]));
    expect(byName.get('New York City')).toBe(GEONAMES_REF.admin2('US.NY.061'));
    expect(byName.get('San Francisco')).toBe(GEONAMES_REF.admin1('US.CA'));
  });

  it('drops a city whose country was never imported, and counts it', async () => {
    const store = fakeStore();
    const service = new LocationImportService(store, fakeDataSource([GEONAMES_REF.country('US')]));

    const summary = await service.run(fixtureSource(), {
      includeAdmin1: false,
      includeAdmin2: false,
    });

    // Zürich, Monaco and Tokyo have no imported country in this run.
    expect(summary.cities).toBe(2);
    expect(summary.skipped).toBe(3);
  });

  it('suffixes a colliding slug rather than losing the row', async () => {
    // Two Springfields under one parent: the batch fails, and the row-by-row
    // replay appends the geoname id.
    const store = fakeStore([`${GEONAMES_REF.country('US')}|springfield`]);
    const service = new LocationImportService(store, fakeDataSource([GEONAMES_REF.country('US')]));

    const springfield = [
      '5130081\tSpringfield\tSpringfield\t\t42.10148\t-72.58981\tP\tPPL\tUS\t\t\t\t\t\t155929\t\t31\tAmerica/New_York\t2023-03-02',
    ].join('\n');

    const summary = await service.run(fixtureSource({ 'cities15000.zip': springfield }), {
      includeAdmin1: false,
      includeAdmin2: false,
    });

    expect(summary.cities).toBe(1);
    expect(summary.skipped).toBe(0);
    expect(store.written.at(-1)?.slug).toBe('springfield-5130081');
  });

  it('skips a row whose suffixed slug is also taken, and says so', async () => {
    const store = fakeStore([
      `${GEONAMES_REF.country('US')}|springfield`,
      `${GEONAMES_REF.country('US')}|springfield-5130081`,
    ]);
    const service = new LocationImportService(store, fakeDataSource([GEONAMES_REF.country('US')]));

    const springfield =
      '5130081\tSpringfield\tSpringfield\t\t42.10148\t-72.58981\tP\tPPL\tUS\t\t\t\t\t\t155929\t\t31\tAmerica/New_York\t2023-03-02';

    const summary = await service.run(fixtureSource({ 'cities15000.zip': springfield }), {
      includeAdmin1: false,
      includeAdmin2: false,
    });

    expect(summary.cities).toBe(0);
    expect(summary.skipped).toBe(1);
  });

  it('re-throws anything that is not a slug collision', async () => {
    const store = {
      async upsertImported(): Promise<never> {
        const error = new Error('connection terminated');
        (error as { code?: string }).code = '08006';
        throw error;
      },
    } as unknown as LocationStore;
    const service = new LocationImportService(store, fakeDataSource());

    await expect(service.run(fixtureSource())).rejects.toThrow(/connection terminated/u);
  });

  it('skips the tiers the caller switched off', async () => {
    const store = fakeStore();
    const service = new LocationImportService(store, fakeDataSource());

    const summary = await service.run(fixtureSource(), {
      includeAdmin1: false,
      includeAdmin2: false,
      includeCities: false,
    });

    expect(summary).toMatchObject({ countries: 4, states: 0, counties: 0, cities: 0 });
  });

  it('reads the city dump the caller names', async () => {
    const store = fakeStore();
    const service = new LocationImportService(store, fakeDataSource([GEONAMES_REF.country('US')]));

    const summary = await service.run(fixtureSource({ 'cities5000.zip': CITIES }), {
      includeAdmin1: false,
      includeAdmin2: false,
      citiesFile: 'cities5000.zip',
    });

    expect(summary.cities).toBe(2);
  });

  it('writes one row per external_ref, because ON CONFLICT cannot touch one twice', async () => {
    const store = fakeStore();
    const service = new LocationImportService(store, fakeDataSource());

    const doubled = [COUNTRY_INFO, COUNTRY_INFO].join('\n');
    await service.run(fixtureSource({ 'countryInfo.txt': doubled }), {
      includeAdmin1: false,
      includeAdmin2: false,
      includeCities: false,
    });

    expect(store.written).toHaveLength(4);
  });
});
