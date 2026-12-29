/**
 * An organization's public page — the order of its locations (TASK-336 · `ADS-5`).
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  OrganizationPageQuerySchema,
  addressLineOf,
  orderOrganizationLocations,
} from '../src/organization-page.js';

const at = (name: string, latitude: number | null, longitude = 0) => ({
  name,
  coordinates: latitude === null ? null : { latitude, longitude },
});
const HERE = { latitude: 0, longitude: 0 };

describe('the order of a brand’s locations', () => {
  it('is nearest first from a point, with each distance', () => {
    const ordered = orderOrganizationLocations([at('Far', 2), at('Near', 0.1), at('Mid', 1)], HERE);
    expect(ordered.map((location) => location.name)).toEqual(['Near', 'Mid', 'Far']);
    // A tenth of a degree of latitude is about eleven kilometres.
    expect(ordered[0]?.distanceMetres).toBeGreaterThan(11_000);
    expect(ordered[0]?.distanceMetres).toBeLessThan(11_300);
  });

  it('puts a location with no pin after every one that has, without a distance', () => {
    const ordered = orderOrganizationLocations([at('Unpinned', null), at('Far', 5)], HERE);
    expect(ordered.map((location) => [location.name, location.distanceMetres === null])).toEqual([
      ['Far', false],
      ['Unpinned', true],
    ]);
  });

  it('is by name with no point, and no distance is claimed', () => {
    const ordered = orderOrganizationLocations([at('Uptown', 3), at('Airport', 9)], null);
    expect(ordered.map((location) => location.name)).toEqual(['Airport', 'Uptown']);
    expect(ordered.every((location) => location.distanceMetres === null)).toBe(true);
  });

  it('never lists a nearer location after a farther one, and loses nobody', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            name: fc.string({ minLength: 1, maxLength: 8 }),
            lat: fc.option(fc.double({ min: -80, max: 80, noNaN: true }), { nil: null }),
            lng: fc.double({ min: -170, max: 170, noNaN: true }),
          }),
          { maxLength: 15 },
        ),
        fc.double({ min: -80, max: 80, noNaN: true }),
        fc.double({ min: -170, max: 170, noNaN: true }),
        (rows, latitude, longitude) => {
          const ordered = orderOrganizationLocations(
            rows.map((row) => at(row.name, row.lat, row.lng)),
            { latitude, longitude },
          );
          expect(ordered).toHaveLength(rows.length);
          const distances = ordered.map((location) => location.distanceMetres);
          for (let index = 1; index < distances.length; index += 1) {
            const previous = distances[index - 1] ?? null;
            const current = distances[index] ?? null;
            // Once a location has no distance, none after it has one.
            if (previous === null) expect(current).toBeNull();
            else if (current !== null) expect(current).toBeGreaterThanOrEqual(previous);
          }
        },
      ),
    );
  });
});

describe('the point to measure from', () => {
  it('is both coordinates or neither, read from a query string', () => {
    expect(OrganizationPageQuerySchema.parse({ lat: '40.7', lng: '-74' })).toEqual({
      lat: 40.7,
      lng: -74,
    });
    expect(OrganizationPageQuerySchema.parse({})).toEqual({});
    for (const query of [
      { lat: '40.7' },
      { lng: '-74' },
      { lat: '91', lng: '0' },
      { lat: 'x', lng: '0' },
    ]) {
      expect(OrganizationPageQuerySchema.safeParse(query).success).toBe(false);
    }
  });
});

describe('an address in a list', () => {
  it('is the street, the town and the region, skipping what is missing', () => {
    expect(addressLineOf({ line1: '1 Main St', locality: 'Springfield', region: 'IL' })).toBe(
      '1 Main St, Springfield, IL',
    );
    expect(addressLineOf({ line1: '1 Main St', locality: null })).toBe('1 Main St');
    expect(addressLineOf(null)).toBeNull();
    expect(addressLineOf({ line1: '  ' })).toBeNull();
  });
});
