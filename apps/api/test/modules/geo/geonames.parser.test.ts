/**
 * The GeoNames parsers (`GEO-1`).
 *
 * The fixtures are real rows from the published dumps, trimmed to a handful.
 * That matters: the thing most likely to be wrong in this file is a **column
 * index**, and a hand-written fixture with tidy values would not catch one —
 * `countryInfo.txt` has fifty comment lines and nineteen columns, and
 * `cities15000.txt` has nineteen of which four are read.
 *
 * Source and licence: GeoNames, CC BY 4.0 (`docs/geo/LOCATION_DATASET.md`).
 */

import { describe, expect, it } from 'vitest';

import {
  GEONAMES_REF,
  dataLines,
  parseAdmin1,
  parseAdmin2,
  parseCities,
  parseCountries,
  slugify,
} from '../../../src/modules/geo/import/geonames.parser.js';
import { COUNTRY_INFO, ADMIN1, ADMIN2, CITIES } from './fixtures/geonames.js';

describe('dataLines', () => {
  it('drops comments and blanks', () => {
    expect(dataLines('# a\n\nrow\r\n# b\nrow2\n')).toEqual(['row', 'row2']);
  });
});

describe('parseCountries', () => {
  const rows = parseCountries(COUNTRY_INFO);

  it('skips the fifty comment lines including the column header', () => {
    expect(rows.map((row) => row.code)).toEqual(['AD', 'AE', 'DE', 'US']);
  });

  it('reads the name from column 4 and the currency from column 10', () => {
    const germany = rows.find((row) => row.code === 'DE');
    expect(germany).toMatchObject({
      externalRef: GEONAMES_REF.country('DE'),
      kind: 'country',
      parentExternalRef: null,
      name: 'Germany',
      slug: 'germany',
      currency: 'EUR',
    });
  });

  it('takes the first of the comma-separated language tags', () => {
    expect(rows.find((row) => row.code === 'AE')?.language).toBe('ar-AE');
    expect(rows.find((row) => row.code === 'AD')?.language).toBe('ca');
  });

  it('states no coordinate and no timezone for a country', () => {
    // A country can span twelve zones, and the "centre" of one with overseas
    // territories is usually in the sea. Both come from elsewhere.
    for (const row of rows) {
      expect(row.centroid).toBeNull();
      expect(row.timezone).toBeNull();
    }
  });
});

describe('parseAdmin1 and parseAdmin2', () => {
  it('names its parent by the derivable logical key', () => {
    const [california] = parseAdmin1(ADMIN1);
    expect(california).toMatchObject({
      externalRef: GEONAMES_REF.admin1('US.CA'),
      kind: 'state',
      parentExternalRef: GEONAMES_REF.country('US'),
      name: 'California',
      code: 'US.CA',
    });

    const [alameda] = parseAdmin2(ADMIN2);
    expect(alameda).toMatchObject({
      externalRef: GEONAMES_REF.admin2('US.CA.001'),
      kind: 'county',
      parentExternalRef: GEONAMES_REF.admin1('US.CA'),
      code: 'US.CA.001',
    });
  });

  it('refuses a row whose code has the wrong number of parts', () => {
    // A file the operator pointed at the wrong URL — admin1 rows in the admin2
    // slot, or the reverse.
    expect(parseAdmin1(ADMIN2)).toEqual([]);
    expect(parseAdmin2(ADMIN1)).toEqual([]);
  });
});

describe('parseCities', () => {
  const rows = parseCities(CITIES);

  it('reads coordinates, population and timezone from their own columns', () => {
    const newYork = rows.find((row) => row.location.name === 'New York City');
    expect(newYork?.location).toMatchObject({
      externalRef: GEONAMES_REF.city('5128581'),
      kind: 'city',
      slug: 'new-york-city',
      centroid: { latitude: 40.712_78, longitude: -74.006 },
      timezone: 'America/New_York',
      population: 8_804_190,
    });
  });

  it('offers every plausible parent, narrowest first', () => {
    const newYork = rows.find((row) => row.location.name === 'New York City');
    expect(newYork?.parentCandidates).toEqual([
      GEONAMES_REF.admin2('US.NY.061'),
      GEONAMES_REF.admin1('US.NY'),
      GEONAMES_REF.country('US'),
    ]);
  });

  it('offers fewer candidates for a city with no admin codes', () => {
    // Monaco has no state tier at all, which is the case a strict chain would
    // have made unrepresentable.
    const monaco = rows.find((row) => row.location.name === 'Monaco');
    expect(monaco?.parentCandidates).toEqual([GEONAMES_REF.country('MC')]);
  });

  it('uses the ascii name for the slug, so Zürich is reachable at /zurich', () => {
    const zurich = rows.find((row) => row.location.name === 'Zürich');
    expect(zurich?.location.slug).toBe('zurich');
  });

  it('falls back to the geoname id for a name with no Latin characters', () => {
    const tokyo = rows.find((row) => row.location.externalRef === GEONAMES_REF.city('1850147'));
    expect(tokyo?.location.slug).toBe('tokyo');
  });

  it('skips a row with no country code', () => {
    expect(parseCities('9999\tNowhere\tNowhere\t\t1\t2\tP\tPPL\t\t\t\t\t\t\t0\t\t\tUTC\t')).toEqual(
      [],
    );
  });
});

describe('slugify', () => {
  it('folds diacritics', () => {
    expect(slugify('Zürich', 'x')).toBe('zurich');
    expect(slugify('Kraków', 'x')).toBe('krakow');
    expect(slugify('São Paulo', 'x')).toBe('sao-paulo');
  });

  it('collapses punctuation and trims the edges', () => {
    expect(slugify("Val-d'Or", 'x')).toBe('val-d-or');
    expect(slugify('  Washington, D.C.  ', 'x')).toBe('washington-d-c');
  });

  it('falls back when nothing survives, because a row that cannot insert is worse', () => {
    expect(slugify('東京', '1850147')).toBe('1850147');
    expect(slugify('!!!', 'FALLBACK')).toBe('fallback');
  });
});
