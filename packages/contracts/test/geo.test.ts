/**
 * The geo vocabulary and the regional-availability engine (`GEO-1`, `GEO-2`).
 *
 * Three things are worth testing here and the rest is schema plumbing:
 *
 * 1. **The hierarchy rule is a rank comparison, not a chain.** A city directly
 *    under a country has to be legal or Monaco is unrepresentable.
 * 2. **`evaluateGeoFeatureRules`' three semantics**, each asserted in the
 *    direction it was chosen — including the two refusals, which are the ones
 *    that stop a market restriction from being bypassed.
 * 3. **A ring must be closed and a boundary must be countable**, because both
 *    are what stands between an admin upload and a broken PostGIS insert.
 */

import { describe, expect, it } from 'vitest';

import {
  DISTANCE_ALGORITHMS,
  GeoFeatureRuleInputSchema,
  GeoJsonPolygonSchema,
  LOCATION_KINDS,
  LanguageTagSchema,
  LocationBoundarySchema,
  LocationInputSchema,
  LocationOverridesSchema,
  LocationSlugSchema,
  ResolveLocationInputSchema,
  ServiceAreaInputSchema,
  TimezoneSchema,
  boundaryPointCount,
  canParentLocation,
  evaluateGeoFeatureRules,
  locationKindRank,
  type GeoFeatureRule,
} from '../src/geo.js';

const SQUARE: [number, number][] = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
  [0, 0],
];

function rule(overrides: Partial<GeoFeatureRule> = {}): GeoFeatureRule {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    featureKey: 'event.create.date',
    locationId: '22222222-2222-4222-8222-222222222222',
    allowed: false,
    note: null,
    updatedBy: null,
    updatedAt: '2026-09-08T00:00:00.000Z',
    ...overrides,
  };
}

/** Broadest first, as `ResolvedLocation.path` carries it. */
const US = { id: '22222222-2222-4222-8222-222222222222' };
const NY = { id: '33333333-3333-4333-8333-333333333333' };
const NYC = { id: '44444444-4444-4444-8444-444444444444' };
const PATH = [US, NY, NYC];

describe('the location hierarchy', () => {
  it('orders the six tiers broadest first', () => {
    expect(LOCATION_KINDS).toEqual([
      'country',
      'state',
      'county',
      'city',
      'neighborhood',
      'postcode',
    ]);
    expect(locationKindRank('country')).toBeLessThan(locationKindRank('city'));
  });

  it('lets a tier be skipped, because not every country has states', () => {
    expect(canParentLocation('country', 'city')).toBe(true);
    expect(canParentLocation('country', 'postcode')).toBe(true);
  });

  it('refuses an inverted or self parent', () => {
    expect(canParentLocation('city', 'country')).toBe(false);
    expect(canParentLocation('city', 'city')).toBe(false);
    expect(canParentLocation('postcode', 'neighborhood')).toBe(false);
  });

  it('requires a parent for every kind but country, and forbids one for country', () => {
    const base = { name: 'Brooklyn', slug: 'brooklyn' };

    expect(LocationInputSchema.safeParse({ ...base, kind: 'neighborhood' }).success).toBe(false);
    expect(
      LocationInputSchema.safeParse({
        ...base,
        kind: 'country',
        parentId: '22222222-2222-4222-8222-222222222222',
      }).success,
    ).toBe(false);
    expect(
      LocationInputSchema.safeParse({
        ...base,
        kind: 'neighborhood',
        parentId: '22222222-2222-4222-8222-222222222222',
      }).success,
    ).toBe(true);
  });

  it('defaults a new location to supported and unfeatured', () => {
    const parsed = LocationInputSchema.parse({ kind: 'country', name: 'Malta', slug: 'malta' });
    expect(parsed.supported).toBe(true);
    expect(parsed.featured).toBe(false);
    expect(parsed.overrides).toEqual({});
  });
});

describe('scalar shapes', () => {
  it('accepts the slugs a URL segment is built from and rejects the rest', () => {
    expect(LocationSlugSchema.safeParse('new-york').success).toBe(true);
    expect(LocationSlugSchema.safeParse('sw1a').success).toBe(true);
    expect(LocationSlugSchema.safeParse('New York').success).toBe(false);
    expect(LocationSlugSchema.safeParse('-leading').success).toBe(false);
  });

  it('accepts IANA zones and rejects an offset', () => {
    expect(TimezoneSchema.safeParse('Europe/Berlin').success).toBe(true);
    expect(TimezoneSchema.safeParse('America/Argentina/Buenos_Aires').success).toBe(true);
    expect(TimezoneSchema.safeParse('UTC').success).toBe(true);
    expect(TimezoneSchema.safeParse('+02:00').success).toBe(false);
    expect(TimezoneSchema.safeParse('Berlin').success).toBe(false);
  });

  it('accepts BCP-47 tags', () => {
    expect(LanguageTagSchema.safeParse('en').success).toBe(true);
    expect(LanguageTagSchema.safeParse('pt-BR').success).toBe(true);
    expect(LanguageTagSchema.safeParse('English').success).toBe(false);
  });

  it('offers exactly the two algorithms PostGIS implements', () => {
    expect(DISTANCE_ALGORITHMS).toEqual(['geodesic', 'spherical']);
  });

  it('refuses a default radius above its own ceiling', () => {
    expect(
      LocationOverridesSchema.safeParse({ defaultRadiusKm: 50, maxRadiusKm: 20 }).success,
    ).toBe(false);
    expect(
      LocationOverridesSchema.safeParse({ defaultRadiusKm: 20, maxRadiusKm: 50 }).success,
    ).toBe(true);
  });
});

describe('GeoJSON boundaries', () => {
  it('requires a ring to be closed', () => {
    const open = { type: 'Polygon', coordinates: [SQUARE.slice(0, 4)] };
    expect(GeoJsonPolygonSchema.safeParse(open).success).toBe(false);
    expect(GeoJsonPolygonSchema.safeParse({ type: 'Polygon', coordinates: [SQUARE] }).success).toBe(
      true,
    );
  });

  it('requires four positions, so a triangle must repeat its first corner', () => {
    const tooShort = {
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [1, 0],
          [0, 0],
        ],
      ],
    };
    expect(GeoJsonPolygonSchema.safeParse(tooShort).success).toBe(false);
  });

  it('rejects a Feature wrapper rather than unwrapping it', () => {
    const wrapped = {
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: [SQUARE] },
      properties: {},
    };
    expect(LocationBoundarySchema.safeParse(wrapped).success).toBe(false);
  });

  it('refuses a longitude outside the world', () => {
    const offWorld = {
      type: 'Polygon',
      coordinates: [
        [
          [200, 0],
          [201, 0],
          [201, 1],
          [200, 0],
          [200, 0],
        ],
      ],
    };
    expect(GeoJsonPolygonSchema.safeParse(offWorld).success).toBe(false);
  });

  it('counts every position across every ring of every polygon', () => {
    expect(boundaryPointCount({ type: 'Polygon', coordinates: [SQUARE] })).toBe(5);
    expect(
      boundaryPointCount({ type: 'MultiPolygon', coordinates: [[SQUARE], [SQUARE, SQUARE]] }),
    ).toBe(15);
  });
});

describe('ResolveLocationInputSchema', () => {
  it('takes coordinates for gps, nothing for ip and an id for saved', () => {
    expect(
      ResolveLocationInputSchema.safeParse({
        source: 'gps',
        coordinates: { latitude: 40.7, longitude: -74 },
      }).success,
    ).toBe(true);
    expect(ResolveLocationInputSchema.safeParse({ source: 'ip' }).success).toBe(true);
    expect(
      ResolveLocationInputSchema.safeParse({ source: 'saved', locationId: US.id }).success,
    ).toBe(true);
  });

  it('refuses a caller who asserts their own IP location', () => {
    expect(ResolveLocationInputSchema.safeParse({ source: 'ip', country: 'DE' }).success).toBe(
      false,
    );
  });

  it('refuses gps without coordinates', () => {
    expect(ResolveLocationInputSchema.safeParse({ source: 'gps' }).success).toBe(false);
  });
});

describe('ServiceAreaInputSchema', () => {
  const owner = { ownerType: 'business', ownerId: US.id } as const;

  it('accepts exactly one of a location, a radius or a boundary', () => {
    expect(ServiceAreaInputSchema.safeParse({ ...owner, locationId: NY.id }).success).toBe(true);
    expect(
      ServiceAreaInputSchema.safeParse({
        ...owner,
        center: { latitude: 40.7, longitude: -74 },
        radiusM: 30_000,
      }).success,
    ).toBe(true);
    expect(
      ServiceAreaInputSchema.safeParse({
        ...owner,
        boundary: { type: 'Polygon', coordinates: [SQUARE] },
      }).success,
    ).toBe(true);
  });

  it('refuses none of them, and refuses two at once', () => {
    expect(ServiceAreaInputSchema.safeParse(owner).success).toBe(false);
    expect(
      ServiceAreaInputSchema.safeParse({
        ...owner,
        locationId: NY.id,
        radiusM: 1000,
        center: { latitude: 0, longitude: 0 },
      }).success,
    ).toBe(false);
  });

  it('refuses a centre with no radius, which would be a point rather than an area', () => {
    expect(
      ServiceAreaInputSchema.safeParse({ ...owner, center: { latitude: 40.7, longitude: -74 } })
        .success,
    ).toBe(false);
  });
});

describe('evaluateGeoFeatureRules', () => {
  it('is available when the table holds nothing for the key', () => {
    expect(evaluateGeoFeatureRules([], 'event.create.date', PATH)).toEqual({ allowed: true });
    expect(
      evaluateGeoFeatureRules([rule({ featureKey: 'rps.challenge' })], 'event.create.date', PATH),
    ).toEqual({ allowed: true });
  });

  it('denies when an ancestor of the caller is switched off', () => {
    const decision = evaluateGeoFeatureRules(
      [rule({ locationId: US.id })],
      'event.create.date',
      PATH,
    );
    expect(decision.allowed).toBe(false);
    expect(decision.locationId).toBe(US.id);
  });

  it('lets the most specific node override its ancestor', () => {
    const rules = [
      rule({ id: '11111111-1111-4111-8111-111111111111', locationId: US.id, allowed: false }),
      rule({ id: '55555555-5555-4555-8555-555555555555', locationId: NYC.id, allowed: true }),
    ];
    const decision = evaluateGeoFeatureRules(rules, 'event.create.date', PATH);
    expect(decision).toEqual({
      allowed: true,
      ruleId: '55555555-5555-4555-8555-555555555555',
      locationId: NYC.id,
    });
  });

  it('turns the key into an allow-list as soon as one node is switched on', () => {
    const rules = [rule({ locationId: NYC.id, allowed: true })];

    // The launch city itself.
    expect(evaluateGeoFeatureRules(rules, 'event.create.date', PATH).allowed).toBe(true);
    // Somewhere else entirely: no rule on the path, but the allow-list exists.
    expect(
      evaluateGeoFeatureRules(rules, 'event.create.date', [
        { id: '66666666-6666-4666-8666-666666666666' },
      ]).allowed,
    ).toBe(false);
  });

  it('treats a table of only refusals as exceptions, so elsewhere stays available', () => {
    const rules = [rule({ locationId: US.id, allowed: false })];
    expect(
      evaluateGeoFeatureRules(rules, 'event.create.date', [
        { id: '66666666-6666-4666-8666-666666666666' },
      ]).allowed,
    ).toBe(true);
  });

  it('denies a caller it cannot locate, whichever kind of rule the key has', () => {
    expect(
      evaluateGeoFeatureRules([rule({ allowed: false })], 'event.create.date', []).allowed,
    ).toBe(false);
    expect(
      evaluateGeoFeatureRules([rule({ allowed: true })], 'event.create.date', []).allowed,
    ).toBe(false);
  });
});

describe('GeoFeatureRuleInputSchema', () => {
  it('refuses an uncatalogued feature key', () => {
    expect(
      GeoFeatureRuleInputSchema.safeParse({
        featureKey: 'event.create.telepathy',
        locationId: US.id,
        allowed: true,
      }).success,
    ).toBe(false);
  });

  it('refuses an unknown field, so a typo is not silently dropped', () => {
    expect(
      GeoFeatureRuleInputSchema.safeParse({
        featureKey: 'event.create.date',
        locationId: US.id,
        allowd: true,
      }).success,
    ).toBe(false);
  });
});
