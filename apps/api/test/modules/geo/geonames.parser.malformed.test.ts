/**
 * The GeoNames parsers over rows that are short, blank or wrong (`GEO-1`).
 *
 * Every column in these dumps can be blank, and a file truncated mid-download
 * ends in a row with fewer columns than the header promises. The rule the
 * parsers follow is "a row that cannot be a place is skipped, a column that
 * cannot be a value is null" — never a thrown import, never a place with a
 * `NaN` coordinate or a currency the schema would refuse at insert.
 */

import { describe, expect, it } from 'vitest';

import {
  GEONAMES_REF,
  parseAdmin1,
  parseAdmin2,
  parseCities,
  parseCountries,
} from '../../../src/modules/geo/import/geonames.parser.js';

/** A tab-separated row with the given columns set and the rest blank. */
function row(width: number, values: Record<number, string>): string {
  return Array.from({ length: width }, (_unused, index) => values[index] ?? '').join('\t');
}

describe('parseCountries on short and blank rows', () => {
  it('skips a row with only an ISO code, and a row whose code is not two letters', () => {
    expect(parseCountries('FR\n')).toEqual([]);
    expect(parseCountries(row(17, { 0: 'FRA', 4: 'France' }))).toEqual([]);
    expect(parseCountries(row(17, { 0: 'FR', 4: '   ' }))).toEqual([]);
  });

  it('keeps a country whose currency and languages columns are missing, with both null', () => {
    const [france] = parseCountries(row(5, { 0: 'fr', 4: 'France' }));

    expect(france).toMatchObject({
      externalRef: GEONAMES_REF.country('FR'),
      code: 'FR',
      name: 'France',
      currency: null,
      language: null,
    });
  });

  it('nulls a currency or language the schema refuses rather than inserting it', () => {
    const [country] = parseCountries(row(17, { 0: 'FR', 4: 'France', 10: 'EURO', 15: '!!,fr' }));

    expect(country?.currency).toBeNull();
    expect(country?.language).toBeNull();
  });
});

describe('parseAdmin1 and parseAdmin2 on short and blank rows', () => {
  it('skips a row with a code but no name column', () => {
    expect(parseAdmin1('US.CA')).toEqual([]);
    expect(parseAdmin2('US.CA.001')).toEqual([]);
  });

  it('skips a row whose country part is not a country code', () => {
    expect(parseAdmin1(row(4, { 0: 'USA.CA', 1: 'California' }))).toEqual([]);
    expect(parseAdmin2(row(4, { 0: '1.CA.001', 1: 'Somewhere' }))).toEqual([]);
  });

  it('slugs from the name when the ascii column is absent, and falls back to the code', () => {
    const [state] = parseAdmin1(row(2, { 0: 'US.CA', 1: 'California' }));
    expect(state).toMatchObject({
      externalRef: GEONAMES_REF.admin1('US.CA'),
      parentExternalRef: GEONAMES_REF.country('US'),
      slug: 'california',
    });

    // No Latin characters and no geoname id: the code is the only identifier left.
    const [county] = parseAdmin2(row(2, { 0: 'JP.40.123', 1: '東京' }));
    expect(county).toMatchObject({
      externalRef: GEONAMES_REF.admin2('JP.40.123'),
      parentExternalRef: GEONAMES_REF.admin1('JP.40'),
      slug: 'jp.40.123',
    });
  });
});

describe('parseCities on short and blank rows', () => {
  it('skips a row with no geoname id or no name', () => {
    expect(parseCities(row(19, { 1: 'Paris', 8: 'FR' }))).toEqual([]);
    expect(parseCities(row(19, { 0: '2988507', 8: 'FR' }))).toEqual([]);
    expect(parseCities('2988507')).toEqual([]);
  });

  it('keeps a truncated row, with every missing column null and only the country as parent', () => {
    const [city] = parseCities(row(9, { 0: '2988507', 1: 'Paris', 2: 'Paris', 8: 'fr' }));

    expect(city?.parentCandidates).toEqual([GEONAMES_REF.country('FR')]);
    expect(city?.location).toMatchObject({
      externalRef: GEONAMES_REF.city('2988507'),
      name: 'Paris',
      slug: 'paris',
      timezone: null,
      population: null,
    });
  });

  it('refuses a half coordinate rather than inventing the other half', () => {
    const [city] = parseCities(row(19, { 0: '1', 1: 'Nowhere', 4: '48.85', 5: 'east', 8: 'FR' }));
    expect(city?.location.centroid).toBeNull();

    const [other] = parseCities(
      row(19, { 0: '2', 1: 'Elsewhere', 4: 'north', 5: '2.35', 8: 'FR' }),
    );
    expect(other?.location.centroid).toBeNull();
  });

  it('nulls a timezone the schema refuses and a negative or non-numeric population', () => {
    const [city] = parseCities(
      row(19, { 0: '3', 1: 'Oddtown', 8: 'FR', 14: '-5', 17: 'not a zone' }),
    );
    expect(city?.location.timezone).toBeNull();
    expect(city?.location.population).toBeNull();

    const [other] = parseCities(row(19, { 0: '4', 1: 'Othertown', 8: 'FR', 14: 'many' }));
    expect(other?.location.population).toBeNull();
  });

  it('offers only admin1 and the country when admin2 is blank', () => {
    const [city] = parseCities(row(19, { 0: '5', 1: 'Lyon', 8: 'FR', 10: '84', 11: '' }));

    expect(city?.parentCandidates).toEqual([
      GEONAMES_REF.admin1('FR.84'),
      GEONAMES_REF.country('FR'),
    ]);
  });
});
