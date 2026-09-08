/**
 * `resolveLocation({gps|ip|saved})` (`GEO-2`).
 *
 * The store is faked because the *spatial* half — does `ST_Covers` find the
 * narrowest polygon, does `ST_DWithin` use the index — is a property of
 * PostgreSQL and is asserted against a real PostGIS in
 * `geo.integration.test.ts`. What is faked away here is the query; what is
 * tested is the **choice**: which source narrows how, what happens when
 * nothing matches, and the refusals that stop a caller from asserting their own
 * location.
 */

import { describe, expect, it, vi } from 'vitest';
import type { Location, LocationSummary } from '@jeiger/contracts';

import {
  LocationResolver,
  geoContextOf,
} from '../../../src/modules/geo/resolve/location-resolver.service.js';
import { RegionSettingsService } from '../../../src/modules/geo/region/region-settings.service.js';
import { IpGeolocationService } from '../../../src/modules/geo/ip/ip-geolocation.service.js';
import type { LocationStore } from '../../../src/modules/geo/locations/location.store.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import { FakeConfigStore } from './support/fakes.js';

const DE = 'bbbbbbbb-0000-4000-8000-000000000001';
const BERLIN = 'bbbbbbbb-0000-4000-8000-000000000002';
const HAMBURG = 'bbbbbbbb-0000-4000-8000-000000000003';

function location(overrides: Partial<Location> & { id: string; name: string }): Location {
  return {
    kind: 'city',
    parentId: DE,
    slug: overrides.name.toLowerCase(),
    code: null,
    centroid: null,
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

const GERMANY = location({ id: DE, name: 'Germany', kind: 'country', parentId: null, code: 'DE' });
const BERLIN_ROW = location({ id: BERLIN, name: 'Berlin' });
const HAMBURG_ROW = location({ id: HAMBURG, name: 'Hamburg' });

function summary(row: Location): LocationSummary {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    slug: row.slug,
    code: row.code,
    supported: row.supported,
  };
}

const CHAINS: Record<string, LocationSummary[]> = {
  [DE]: [summary(GERMANY)],
  [BERLIN]: [summary(GERMANY), summary(BERLIN_ROW)],
  [HAMBURG]: [summary(GERMANY), summary(HAMBURG_ROW)],
};

interface StoreBehaviour {
  containing?: Location | undefined;
  nearest?: Location | undefined;
  cities?: Location[];
}

function fakeStore(behaviour: StoreBehaviour = {}): LocationStore & { calls: string[] } {
  const calls: string[] = [];
  const rows: Record<string, Location> = {
    [DE]: GERMANY,
    [BERLIN]: BERLIN_ROW,
    [HAMBURG]: HAMBURG_ROW,
  };

  return {
    calls,
    async findById(id: string) {
      calls.push(`findById:${id}`);
      return rows[id];
    },
    async findCountryByCode(code: string) {
      calls.push(`country:${code}`);
      return code.toUpperCase() === 'DE' ? GERMANY : undefined;
    },
    async ancestors(id: string) {
      calls.push(`ancestors:${id}`);
      return CHAINS[id] ?? [];
    },
    async containingPoint() {
      calls.push('containing');
      return behaviour.containing;
    },
    async nearest() {
      calls.push('nearest');
      return behaviour.nearest;
    },
    async list() {
      calls.push('list');
      return { items: behaviour.cities ?? [], total: (behaviour.cities ?? []).length };
    },
  } as unknown as LocationStore & { calls: string[] };
}

function resolver(
  behaviour: StoreBehaviour = {},
  headers: Record<string, string> = {},
): { resolver: LocationResolver; store: LocationStore & { calls: string[] } } {
  const store = fakeStore(behaviour);
  const config = new FakeConfigStore();
  const ip = new IpGeolocationService(config as unknown as ConfigStore);
  const regions = new RegionSettingsService(store, config as unknown as ConfigStore);

  void headers;
  return {
    store,
    resolver: new LocationResolver(store, ip, regions, config as unknown as ConfigStore),
  };
}

describe('LocationResolver — gps', () => {
  it('takes the narrowest containing polygon', async () => {
    const { resolver: subject } = resolver({ containing: BERLIN_ROW });

    const resolved = await subject.resolve({
      source: 'gps',
      coordinates: { latitude: 52.52, longitude: 13.405 },
    });

    expect(resolved.location?.id).toBe(BERLIN);
    expect(resolved.path.map((node) => node.id)).toEqual([DE, BERLIN]);
    expect(resolved.country).toBe('DE');
    expect(resolved.city).toBe('Berlin');
    expect(resolved.coordinates).toEqual({ latitude: 52.52, longitude: 13.405 });
  });

  it('falls back to the nearest city when nothing has a boundary yet', async () => {
    // The GeoNames import supplies a point per city and no polygons at all, so
    // without this a fresh installation resolves every GPS fix to nothing.
    const { resolver: subject, store } = resolver({ containing: undefined, nearest: HAMBURG_ROW });

    const resolved = await subject.resolve({
      source: 'gps',
      coordinates: { latitude: 53.55, longitude: 9.99 },
    });

    expect(store.calls).toContain('nearest');
    expect(resolved.location?.id).toBe(HAMBURG);
  });

  it('resolves nothing at sea, and that is an answer rather than an error', async () => {
    const { resolver: subject } = resolver({});

    const resolved = await subject.resolve({
      source: 'gps',
      coordinates: { latitude: 0, longitude: -30 },
    });

    expect(resolved.location).toBeNull();
    expect(resolved.path).toEqual([]);
    expect(resolved.country).toBeNull();
    // The settings are still answered, so a client always has a locale.
    expect(resolved.settings.currency).toBe('USD');
    expect(resolved.coordinates).toEqual({ latitude: 0, longitude: -30 });
  });
});

describe('LocationResolver — saved', () => {
  it('resolves a location the caller already holds', async () => {
    const { resolver: subject } = resolver();

    const resolved = await subject.resolve({ source: 'saved', locationId: BERLIN });
    expect(resolved.source).toBe('saved');
    expect(resolved.location?.id).toBe(BERLIN);
  });

  it('resolves nothing for an id that names nothing', async () => {
    const { resolver: subject } = resolver();

    const resolved = await subject.resolve({
      source: 'saved',
      locationId: 'bbbbbbbb-0000-4000-8000-00000000ffff',
    });
    expect(resolved.location).toBeNull();
  });
});

describe('LocationResolver — ip', () => {
  it('prefers a coordinate the edge supplied over the country name', async () => {
    const { resolver: subject, store } = resolver({ containing: BERLIN_ROW });

    const resolved = await subject.resolve(
      { source: 'ip' },
      {
        headers: {
          'cf-ipcountry': 'de',
          'cf-ipcity': 'Berlin',
          'cf-iplatitude': '52.52',
          'cf-iplongitude': '13.405',
        },
      },
    );

    expect(store.calls).toContain('containing');
    expect(resolved.location?.id).toBe(BERLIN);
  });

  it('narrows from the country to a city the edge named', async () => {
    const { resolver: subject } = resolver({ cities: [BERLIN_ROW] });

    const resolved = await subject.resolve(
      { source: 'ip' },
      { headers: { 'cf-ipcountry': 'de', 'cf-ipcity': 'Berlin' } },
    );

    expect(resolved.location?.id).toBe(BERLIN);
    expect(resolved.city).toBe('Berlin');
  });

  it('stops at the country when the city name matches nothing', async () => {
    // A correct, coarser answer. Guessing the nearest-sounding city would put a
    // caller somewhere they are not, which is worse for a radius search, a
    // market restriction and a currency alike.
    const { resolver: subject } = resolver({ cities: [] });

    const resolved = await subject.resolve(
      { source: 'ip' },
      { headers: { 'cf-ipcountry': 'de', 'cf-ipcity': 'Atlantis' } },
    );

    expect(resolved.location?.id).toBe(DE);
    expect(resolved.city).toBe('Atlantis');
  });

  it('stops at the country when the match sits under a different one', async () => {
    // "Berlin" exists in Germany and in Maryland; only the one under the stated
    // country may be used to narrow.
    const foreignBerlin = location({
      id: 'bbbbbbbb-0000-4000-8000-0000000000ff',
      name: 'Berlin',
      parentId: 'bbbbbbbb-0000-4000-8000-0000000000fe',
    });
    const { resolver: subject } = resolver({ cities: [foreignBerlin] });

    const resolved = await subject.resolve(
      { source: 'ip' },
      { headers: { 'cf-ipcountry': 'de', 'cf-ipcity': 'Berlin' } },
    );

    expect(resolved.location?.id).toBe(DE);
  });

  it('carries a country the platform has not imported, because can() still keys off it', async () => {
    const { resolver: subject } = resolver();

    const resolved = await subject.resolve(
      { source: 'ip' },
      { headers: { 'cf-ipcountry': 'mt', 'cf-ipcity': 'Valletta' } },
    );

    expect(resolved.location).toBeNull();
    expect(resolved.country).toBe('MT');
    expect(resolved.city).toBe('Valletta');
  });

  it('resolves nothing when the edge added nothing', async () => {
    const { resolver: subject } = resolver();

    expect(await subject.resolve({ source: 'ip' })).toMatchObject({
      source: 'ip',
      location: null,
      country: null,
    });
  });

  it('reads no headers at all for a gps or saved request', async () => {
    const { resolver: subject } = resolver({ containing: BERLIN_ROW });
    const spy = vi.spyOn(IpGeolocationService.prototype, 'locate');

    await subject.resolve(
      { source: 'gps', coordinates: { latitude: 52.52, longitude: 13.405 } },
      { headers: { 'cf-ipcountry': 'fr' } },
    );

    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe('geoContextOf', () => {
  it('omits what was not established, because absent is meaningful downstream', () => {
    expect(
      geoContextOf({
        source: 'ip',
        location: null,
        path: [],
        coordinates: null,
        country: null,
        city: null,
        settings: {
          locationId: null,
          timezone: 'UTC',
          currency: 'USD',
          language: 'en',
          origins: { timezone: 'default', currency: 'default', language: 'default' },
        },
      }),
    ).toEqual({});
  });

  it('carries the two fields the can() pipeline reads', () => {
    expect(
      geoContextOf({
        source: 'ip',
        location: null,
        path: [],
        coordinates: null,
        country: 'DE',
        city: 'Berlin',
        settings: {
          locationId: null,
          timezone: 'UTC',
          currency: 'USD',
          language: 'en',
          origins: { timezone: 'default', currency: 'default', language: 'default' },
        },
      }),
    ).toEqual({ country: 'DE', city: 'Berlin' });
  });
});
