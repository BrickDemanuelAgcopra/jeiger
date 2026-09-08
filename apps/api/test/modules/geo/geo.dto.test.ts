/**
 * The Nest-boundary DTOs (`GEO-1`, `GEO-2`).
 *
 * Most of this is `class-validator` doing what it says, and would not be worth
 * a test. Two things are:
 *
 * 1. **`queryBoolean`.** `@Type(() => Boolean)` calls `Boolean(value)`, and
 *    `Boolean('false')` is `true` — so every flag on every query DTO here would
 *    be permanently on the moment a client passed the string it means to pass.
 *    That is the sort of bug that ships.
 * 2. **The import body's URL and file-name shapes.** `sourceUrl` is what the
 *    worker downloads from, and `citiesFile` is a path segment appended to it;
 *    both are administrator input and both are checked here as well as by the
 *    processor's refusal to build a directory source.
 */

import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { describe, expect, it } from 'vitest';

import {
  GeocodeQueryDto,
  ListLocationsQueryDto,
  ListServiceAreasQueryDto,
  LocationBodyDto,
  LocationImportBodyDto,
  RadiusSearchQueryDto,
  ResolveLocationQueryDto,
  queryBoolean,
} from '../../../src/modules/geo/dto/geo.dto.js';

/** The global `ValidationPipe`'s settings, as `bootstrap.ts` configures them. */
function validate<T extends object>(
  Dto: new () => T,
  payload: Record<string, unknown>,
): { instance: T; errors: string[] } {
  const instance = plainToInstance(Dto, payload, { enableImplicitConversion: false });
  const errors = validateSync(instance as object, {
    whitelist: true,
    forbidNonWhitelisted: true,
  }).map((error) => error.property);

  return { instance, errors };
}

describe('queryBoolean', () => {
  it('reads both spellings of both answers', () => {
    for (const value of ['true', '1']) {
      expect(queryBoolean({ value } as never)).toBe(true);
    }
    for (const value of ['false', '0']) {
      expect(queryBoolean({ value } as never)).toBe(false);
    }
  });

  it('leaves anything else alone, so @IsBoolean() reports it', () => {
    expect(queryBoolean({ value: 'yes' } as never)).toBe('yes');
    expect(queryBoolean({ value: undefined } as never)).toBeUndefined();
  });

  it('passes a real boolean through', () => {
    expect(queryBoolean({ value: true } as never)).toBe(true);
    expect(queryBoolean({ value: false } as never)).toBe(false);
  });
});

describe('ListLocationsQueryDto', () => {
  it('reads featured=false as false rather than as true', () => {
    // The bug `@Type(() => Boolean)` would have shipped.
    const { instance, errors } = validate(ListLocationsQueryDto, { featured: 'false' });

    expect(errors).toEqual([]);
    expect(instance.featured).toBe(false);
  });

  it('coerces the page numbers a query string delivers as text', () => {
    const { instance, errors } = validate(ListLocationsQueryDto, { limit: '10', offset: '20' });

    expect(errors).toEqual([]);
    expect(instance.limit).toBe(10);
    expect(instance.offset).toBe(20);
  });

  it('refuses a page above the shared maximum', () => {
    expect(validate(ListLocationsQueryDto, { limit: '100000' }).errors).toEqual(['limit']);
  });

  it('refuses an unknown field, so a typo is not silently ignored', () => {
    expect(validate(ListLocationsQueryDto, { featurd: 'true' }).errors).toEqual(['featurd']);
  });

  it('refuses a kind that is not one of the six tiers', () => {
    expect(validate(ListLocationsQueryDto, { kind: 'planet' }).errors).toEqual(['kind']);
  });
});

describe('RadiusSearchQueryDto', () => {
  it('takes a coordinate as text and validates its range', () => {
    const { instance, errors } = validate(RadiusSearchQueryDto, {
      latitude: '40.7128',
      longitude: '-74.006',
      radiusKm: '25',
    });

    expect(errors).toEqual([]);
    expect(instance.latitude).toBeCloseTo(40.7128);
    expect(instance.radiusKm).toBe(25);
  });

  it('refuses a latitude off the earth', () => {
    expect(validate(RadiusSearchQueryDto, { latitude: '95', longitude: '0' }).errors).toEqual([
      'latitude',
    ]);
  });

  it('requires both halves of the coordinate', () => {
    expect(validate(RadiusSearchQueryDto, { latitude: '40' }).errors).toEqual(['longitude']);
  });
});

describe('ResolveLocationQueryDto', () => {
  it('accepts each of the three sources', () => {
    expect(validate(ResolveLocationQueryDto, { source: 'ip' }).errors).toEqual([]);
    expect(
      validate(ResolveLocationQueryDto, { source: 'gps', latitude: '1', longitude: '2' }).errors,
    ).toEqual([]);
    expect(
      validate(ResolveLocationQueryDto, {
        source: 'saved',
        locationId: '11111111-1111-4111-8111-111111111111',
      }).errors,
    ).toEqual([]);
  });

  it('refuses a country the caller tried to assert', () => {
    // The rule `EntitlementContext` states: a client that could name its own
    // country could unlock a regionally-gated capability by asking.
    expect(validate(ResolveLocationQueryDto, { source: 'ip', country: 'DE' }).errors).toEqual([
      'country',
    ]);
  });
});

describe('LocationBodyDto', () => {
  it('accepts a well-formed location', () => {
    expect(
      validate(LocationBodyDto, {
        kind: 'city',
        parentId: '11111111-1111-4111-8111-111111111111',
        name: 'New York City',
        slug: 'new-york-city',
        timezone: 'America/New_York',
        currency: 'USD',
        language: 'en',
      }).errors,
    ).toEqual([]);
  });

  it('refuses a slug that is not a URL segment', () => {
    expect(
      validate(LocationBodyDto, { kind: 'country', name: 'X', slug: 'New York' }).errors,
    ).toEqual(['slug']);
  });

  it('refuses a currency that is not three characters', () => {
    expect(
      validate(LocationBodyDto, { kind: 'country', name: 'X', slug: 'x', currency: 'DOLLAR' })
        .errors,
    ).toEqual(['currency']);
  });
});

describe('GeocodeQueryDto', () => {
  it('requires a query of a usable length', () => {
    expect(validate(GeocodeQueryDto, { q: 'x' }).errors).toEqual(['q']);
    expect(validate(GeocodeQueryDto, { q: 'berlin' }).errors).toEqual([]);
  });

  it('caps the result count at the documented ceiling', () => {
    expect(validate(GeocodeQueryDto, { q: 'berlin', limit: '99' }).errors).toEqual(['limit']);
  });
});

describe('ListServiceAreasQueryDto', () => {
  it('needs both halves of the owner', () => {
    expect(validate(ListServiceAreasQueryDto, { ownerType: 'business' }).errors).toEqual([
      'ownerId',
    ]);
  });

  it('refuses an owner type outside the three role scopes', () => {
    expect(
      validate(ListServiceAreasQueryDto, {
        ownerType: 'user',
        ownerId: '11111111-1111-4111-8111-111111111111',
      }).errors,
    ).toEqual(['ownerType']);
  });
});

describe('LocationImportBodyDto', () => {
  it('accepts an http(s) source and a GeoNames city dump name', () => {
    expect(
      validate(LocationImportBodyDto, {
        sourceUrl: 'https://mirror.internal/dump',
        citiesFile: 'cities5000.zip',
      }).errors,
    ).toEqual([]);
  });

  it('refuses a source that is not an http(s) URL', () => {
    // Only a URL: a directory source is for a seed script, and letting an HTTP
    // caller name a path would be a file-read primitive behind an admin token.
    for (const sourceUrl of ['/var/lib/geonames', 'file:///etc', 'ftp://x/y']) {
      expect(validate(LocationImportBodyDto, { sourceUrl }).errors).toEqual(['sourceUrl']);
    }
  });

  it('refuses a cities file that is not a GeoNames dump name', () => {
    for (const citiesFile of ['../../etc/passwd', 'allCountries.zip', 'cities.zip']) {
      expect(validate(LocationImportBodyDto, { citiesFile }).errors).toEqual(['citiesFile']);
    }
  });

  it('takes every tier flag as a real boolean', () => {
    const { instance, errors } = validate(LocationImportBodyDto, {
      includeAdmin1: false,
      includeAdmin2: true,
      includeCities: false,
    });

    expect(errors).toEqual([]);
    expect(instance.includeCities).toBe(false);
  });
});
