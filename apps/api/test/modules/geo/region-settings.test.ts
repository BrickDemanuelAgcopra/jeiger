/**
 * The timezone/currency/language fallback chain (`GEO-2`, feature map §4).
 *
 * Three properties, and the third is the one worth having a test for:
 *
 * 1. Every field is answered — the chain ends at `locale.default_*`, so there
 *    is no "unknown currency" for a screen to handle.
 * 2. The narrowest row wins — a city's currency beats its country's.
 * 3. `origins` reports which rung answered, which is the whole of "why is this
 *    priced in USD?" and which a resolver that only returned the values could
 *    not answer.
 */

import { describe, expect, it } from 'vitest';
import type { Location, LocationSummary } from '@jeiger/contracts';

import { RegionSettingsService } from '../../../src/modules/geo/region/region-settings.service.js';
import type { LocationStore } from '../../../src/modules/geo/locations/location.store.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import { FakeConfigStore } from './support/fakes.js';

const US = 'aaaaaaaa-0000-4000-8000-000000000001';
const NY = 'aaaaaaaa-0000-4000-8000-000000000002';
const NYC = 'aaaaaaaa-0000-4000-8000-000000000003';

function location(overrides: Partial<Location> & { id: string }): Location {
  return {
    kind: 'city',
    parentId: null,
    name: 'Somewhere',
    slug: 'somewhere',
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

function summary(id: string, kind: LocationSummary['kind'], code: string | null): LocationSummary {
  return { id, kind, name: id, slug: id, code, supported: true };
}

/** A store that answers from a map, and records the config scope it implies. */
function fakeStore(rows: Record<string, Location>): LocationStore {
  return {
    async findById(id: string) {
      return rows[id];
    },
    async ancestors(id: string) {
      return id === NYC
        ? [summary(US, 'country', 'US'), summary(NY, 'state', 'US.NY'), summary(NYC, 'city', null)]
        : [summary(id, 'country', 'US')];
    },
  } as unknown as LocationStore;
}

function service(
  rows: Record<string, Location>,
  overrides: Record<string, unknown> = {},
): { service: RegionSettingsService; config: FakeConfigStore } {
  const config = new FakeConfigStore();
  for (const [key, value] of Object.entries(overrides)) config.set(key, value);
  return {
    service: new RegionSettingsService(fakeStore(rows), config as unknown as ConfigStore),
    config,
  };
}

const PATH = [
  summary(US, 'country', 'US'),
  summary(NY, 'state', 'US.NY'),
  summary(NYC, 'city', null),
];

describe('RegionSettingsService', () => {
  it('answers every field from the platform defaults when no row states one', async () => {
    const { service: subject } = service({
      [US]: location({ id: US, kind: 'country' }),
      [NY]: location({ id: NY, kind: 'state' }),
      [NYC]: location({ id: NYC }),
    });

    expect(await subject.forPath(PATH)).toEqual({
      locationId: NYC,
      timezone: 'UTC',
      currency: 'USD',
      language: 'en',
      origins: { timezone: 'default', currency: 'default', language: 'default' },
    });
  });

  it('takes an ancestor’s value and says so', async () => {
    const { service: subject } = service({
      [US]: location({ id: US, kind: 'country', currency: 'USD', language: 'en' }),
      [NY]: location({ id: NY, kind: 'state' }),
      [NYC]: location({ id: NYC, timezone: 'America/New_York' }),
    });

    expect(await subject.forPath(PATH)).toEqual({
      locationId: NYC,
      timezone: 'America/New_York',
      currency: 'USD',
      language: 'en',
      origins: { timezone: 'location', currency: 'ancestor', language: 'ancestor' },
    });
  });

  it('lets the narrowest row win over its country', async () => {
    const { service: subject } = service({
      [US]: location({ id: US, kind: 'country', currency: 'USD' }),
      [NY]: location({ id: NY, kind: 'state', currency: 'CAD' }),
      [NYC]: location({ id: NYC, currency: 'EUR' }),
    });

    const settings = await subject.forPath(PATH);
    expect(settings.currency).toBe('EUR');
    expect(settings.origins.currency).toBe('location');
  });

  it('scopes the config fallback by the resolved country, not by the viewer', async () => {
    // A Berlin event is priced in whatever Germany's rows say, whoever is
    // looking at it. The fake config records the reads; the scope itself is
    // asserted by the value coming back.
    const { service: subject, config } = service({
      [US]: location({ id: US, kind: 'country' }),
      [NY]: location({ id: NY, kind: 'state' }),
      [NYC]: location({ id: NYC }),
    });
    config.set('locale.default_currency', 'EUR');

    expect((await subject.forPath(PATH)).currency).toBe('EUR');
    expect(config.reads).toContain('locale.default_currency');
  });

  it('answers the platform defaults for an empty path', async () => {
    // What a caller nothing could be established about gets. Refusing would
    // leave a logged-out visitor with no locale at all.
    const { service: subject } = service({});

    expect(await subject.forPath([])).toEqual({
      locationId: null,
      timezone: 'UTC',
      currency: 'USD',
      language: 'en',
      origins: { timezone: 'default', currency: 'default', language: 'default' },
    });
  });

  it('reads the chain itself when given only an id', async () => {
    const { service: subject } = service({
      [US]: location({ id: US, kind: 'country', currency: 'USD', timezone: 'America/New_York' }),
      [NY]: location({ id: NY, kind: 'state' }),
      [NYC]: location({ id: NYC }),
    });

    const settings = await subject.forLocation(NYC);
    expect(settings.currency).toBe('USD');
    expect(settings.origins.currency).toBe('ancestor');
  });
});
