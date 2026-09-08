/**
 * Turning four GeoNames dump files into `locations` rows (`GEO-1`).
 *
 * Pure functions over text, so the whole translation — including the parts
 * most likely to be wrong, which are the column indices — is testable against a
 * fixture with no database, no network and no Nest.
 *
 * ## The column layouts, from the published readme
 *
 * | File                    | Columns |
 * |-------------------------|---------|
 * | `countryInfo.txt`       | ISO, ISO3, ISO-Numeric, fips, Country, Capital, Area, Population, Continent, tld, **CurrencyCode**, CurrencyName, Phone, Postal Code Format, Postal Code Regex, **Languages**, **geonameid**, neighbours, EquivalentFipsCode |
 * | `admin1CodesASCII.txt`  | code (`US.CA`), name, name ascii, geonameid |
 * | `admin2Codes.txt`       | code (`US.CA.001`), name, asciiname, geonameId |
 * | `cities15000.txt`       | geonameid, name, asciiname, alternatenames, latitude, longitude, feature class, feature code, country code, cc2, **admin1 code**, **admin2 code**, admin3, admin4, **population**, elevation, dem, **timezone**, modification date |
 *
 * ## `external_ref` is a *logical* key, not the geoname id
 *
 * `geonames:country:US`, `geonames:admin1:US.CA`, `geonames:admin2:US.CA.001`,
 * `geonames:city:5128581`. A city's row names its parent by that key, which is
 * derivable from the city's own columns — so no phase has to hold the previous
 * phase's surrogate keys, and a re-import after GeoNames re-numbers an
 * administrative division updates the row rather than duplicating it.
 *
 * ## What is deliberately not imported
 *
 * `neighborhood` and `postcode`. GeoNames' postal dump is a separate,
 * multi-hundred-megabyte set with different columns, and neighbourhoods are not
 * in the gazetteer at this feature class at all. Both tiers exist in the schema
 * and arrive by admin upload. `docs/geo/LOCATION_DATASET.md` says so.
 */

import {
  CountryCodeSchema,
  CurrencyCodeSchema,
  LanguageTagSchema,
  LocationSlugSchema,
  TimezoneSchema,
} from '@jeiger/contracts';

import type { ImportedLocation } from '../locations/location.store.js';

/** `geonames:` prefixes, so a hand-made row can never collide with an imported one. */
export const GEONAMES_REF = {
  country: (iso: string): string => `geonames:country:${iso}`,
  admin1: (code: string): string => `geonames:admin1:${code}`,
  admin2: (code: string): string => `geonames:admin2:${code}`,
  city: (geonameId: string): string => `geonames:city:${geonameId}`,
} as const;

/** Column indices, named so an off-by-one is visible in review. */
const COUNTRY = { iso: 0, name: 4, currency: 10, languages: 15, geonameId: 16 } as const;
const ADMIN = { code: 0, name: 1, asciiName: 2, geonameId: 3 } as const;
const CITY = {
  geonameId: 0,
  name: 1,
  asciiName: 2,
  latitude: 4,
  longitude: 5,
  countryCode: 8,
  admin1: 10,
  admin2: 11,
  population: 14,
  timezone: 17,
} as const;

/**
 * Split a dump into rows, dropping comments and blanks.
 *
 * `countryInfo.txt` opens with about fifty `#` lines including the column
 * header, and every file may end with a trailing newline.
 */
export function dataLines(text: string): string[] {
  return text.split(/\r?\n/u).filter((line) => line.length > 0 && !line.startsWith('#'));
}

export function parseCountries(text: string): ImportedLocation[] {
  const rows: ImportedLocation[] = [];

  for (const line of dataLines(text)) {
    const columns = line.split('\t');
    const iso = CountryCodeSchema.safeParse(columns[COUNTRY.iso]?.toUpperCase() ?? '');
    const name = columns[COUNTRY.name]?.trim() ?? '';
    if (!iso.success || name.length === 0) continue;

    rows.push({
      externalRef: GEONAMES_REF.country(iso.data),
      kind: 'country',
      parentExternalRef: null,
      name,
      slug: slugify(name, iso.data.toLowerCase()),
      code: iso.data,
      // countryInfo carries no coordinate. A country's pin comes from the
      // boundary an administrator uploads (`ST_PointOnSurface`), which is the
      // only one worth having: the "centre" of a country with overseas
      // territories is usually in the sea.
      centroid: null,
      // Nor a timezone: a country can span twelve of them, so the honest answer
      // is none and the city rows below carry the real ones.
      timezone: null,
      currency: optional(CurrencyCodeSchema, columns[COUNTRY.currency]?.toUpperCase()),
      language: primaryLanguage(columns[COUNTRY.languages]),
      population: null,
    });
  }

  return rows;
}

export function parseAdmin1(text: string): ImportedLocation[] {
  return parseAdminFile(text, 'state', 1);
}

export function parseAdmin2(text: string): ImportedLocation[] {
  return parseAdminFile(text, 'county', 2);
}

/**
 * A city and the parents it *could* hang off, narrowest first.
 *
 * The candidates travel with the row rather than being resolved here, because
 * choosing between them needs to know which administrative divisions were
 * actually inserted — a city routinely names an admin2 code that
 * `admin2Codes.txt` does not list, and dropping the city over that would lose
 * the city. `LocationImportService` picks the narrowest candidate that exists.
 */
export interface ParsedCity {
  readonly location: ImportedLocation;
  readonly parentCandidates: readonly string[];
}

export function parseCities(text: string): ParsedCity[] {
  const rows: ParsedCity[] = [];

  for (const line of dataLines(text)) {
    const columns = line.split('\t');
    const geonameId = columns[CITY.geonameId]?.trim() ?? '';
    const name = columns[CITY.name]?.trim() ?? '';
    const country = CountryCodeSchema.safeParse(columns[CITY.countryCode]?.toUpperCase() ?? '');
    if (geonameId.length === 0 || name.length === 0 || !country.success) continue;

    const latitude = finite(columns[CITY.latitude]);
    const longitude = finite(columns[CITY.longitude]);
    const admin1 = columns[CITY.admin1]?.trim() ?? '';
    const admin2 = columns[CITY.admin2]?.trim() ?? '';
    const iso = country.data;

    const parentCandidates: string[] = [];
    if (admin1.length > 0 && admin2.length > 0) {
      parentCandidates.push(GEONAMES_REF.admin2(`${iso}.${admin1}.${admin2}`));
    }
    if (admin1.length > 0) parentCandidates.push(GEONAMES_REF.admin1(`${iso}.${admin1}`));
    parentCandidates.push(GEONAMES_REF.country(iso));

    rows.push({
      parentCandidates,
      location: {
        externalRef: GEONAMES_REF.city(geonameId),
        kind: 'city',
        // Filled in by the import service from `parentCandidates`.
        parentExternalRef: null,
        name,
        slug: slugify(columns[CITY.asciiName]?.trim() ?? name, geonameId),
        code: null,
        centroid: latitude === null || longitude === null ? null : { latitude, longitude },
        timezone: optional(TimezoneSchema, columns[CITY.timezone]),
        currency: null,
        language: null,
        population: positiveInteger(columns[CITY.population]),
      },
    });
  }

  return rows;
}

/**
 * A URL-safe slug for a place name.
 *
 * `NFKD` then stripping combining marks turns `Zürich` into `zurich` and
 * `Kraków` into `krakow`, which is what a URL and a type-ahead both want.
 * A name with no Latin characters at all — most of China, Japan and Korea —
 * normalises to nothing, and the fallback is the identifier the caller passes:
 * a slug that is a number is ugly, but a row that cannot be inserted is worse,
 * and `LocationSlugSchema` is what says which strings are legal.
 */
export function slugify(name: string, fallback: string): string {
  const slug = name
    .normalize('NFKD')
    .replaceAll(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, '-')
    .replaceAll(/^-+|-+$/gu, '');

  return LocationSlugSchema.safeParse(slug).success ? slug : fallback.toLowerCase();
}

/* ------------------------------------------------------------------ private */

function parseAdminFile(text: string, kind: 'state' | 'county', depth: 1 | 2): ImportedLocation[] {
  const rows: ImportedLocation[] = [];

  for (const line of dataLines(text)) {
    const columns = line.split('\t');
    const code = columns[ADMIN.code]?.trim() ?? '';
    const name = columns[ADMIN.name]?.trim() ?? '';
    const parts = code.split('.');
    // `US.CA` has two parts, `US.CA.001` has three. A row with the wrong shape
    // is a file the operator pointed at the wrong URL.
    if (name.length === 0 || parts.length !== depth + 1) continue;

    const country = parts[0]?.toUpperCase() ?? '';
    if (!CountryCodeSchema.safeParse(country).success) continue;

    rows.push({
      externalRef: depth === 1 ? GEONAMES_REF.admin1(code) : GEONAMES_REF.admin2(code),
      kind,
      parentExternalRef:
        depth === 1
          ? GEONAMES_REF.country(country)
          : GEONAMES_REF.admin1(parts.slice(0, 2).join('.')),
      name,
      slug: slugify(columns[ADMIN.asciiName]?.trim() ?? name, columns[ADMIN.geonameId] ?? code),
      code,
      centroid: null,
      timezone: null,
      currency: null,
      language: null,
      population: null,
    });
  }

  return rows;
}

/** The first tag in GeoNames' comma-separated `Languages` column, when it is one. */
function primaryLanguage(value: string | undefined): string | null {
  const first = value?.split(',').at(0)?.trim();
  return optional(LanguageTagSchema, first);
}

/** Validate against a schema, or null. Every column in these files can be blank. */
function optional(
  schema: { safeParse(value: unknown): { success: boolean } },
  value: string | undefined,
): string | null {
  const text = value?.trim() ?? '';
  if (text.length === 0) return null;
  return schema.safeParse(text).success ? text : null;
}

function finite(value: string | undefined): number | null {
  const parsed = Number(value?.trim() ?? '');
  return Number.isFinite(parsed) ? parsed : null;
}

function positiveInteger(value: string | undefined): number | null {
  const parsed = Number.parseInt(value?.trim() ?? '', 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}
