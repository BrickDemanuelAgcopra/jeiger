/**
 * GeoNames dump fixtures — real rows, trimmed (`GEO-1`).
 *
 * Source and licence: **GeoNames, CC BY 4.0**
 * (`docs/geo/LOCATION_DATASET.md`). Kept as tab-joined arrays rather than
 * pasted text so the column *positions* are visible in review — an off-by-one
 * index is the failure these fixtures exist to catch, and it is invisible in a
 * wall of tabs.
 */

const TAB = '\t';

function row(...columns: readonly string[]): string {
  return columns.join(TAB);
}

/**
 * `countryInfo.txt`: nineteen columns behind about fifty `#` lines, the last of
 * which is the header.
 *
 * ISO, ISO3, ISO-Numeric, fips, Country, Capital, Area, Population, Continent,
 * tld, CurrencyCode, CurrencyName, Phone, Postal Code Format, Postal Code
 * Regex, Languages, geonameid, neighbours, EquivalentFipsCode.
 */
export const COUNTRY_INFO = [
  '# ================================',
  '# CountryCodes:',
  '# ============',
  "# The official ISO country code for the United Kingdom is 'GB'.",
  '#ISO\tISO3\tISO-Numeric\tfips\tCountry\tCapital\tArea(in sq km)\tPopulation\tContinent\ttld\tCurrencyCode\tCurrencyName\tPhone\tPostal Code Format\tPostal Code Regex\tLanguages\tgeonameid\tneighbours\tEquivalentFipsCode',
  '',
  row(
    'AD',
    'AND',
    '020',
    'AN',
    'Andorra',
    'Andorra la Vella',
    '468',
    '77006',
    'EU',
    '.ad',
    'EUR',
    'Euro',
    '376',
    'AD###',
    String.raw`^(?:AD)*(\d{3})$`,
    'ca',
    '3041565',
    'ES,FR',
    '',
  ),
  row(
    'AE',
    'ARE',
    '784',
    'AE',
    'United Arab Emirates',
    'Abu Dhabi',
    '82880',
    '9630959',
    'AS',
    '.ae',
    'AED',
    'Dirham',
    '971',
    '##### #####',
    String.raw`^\d{5}-\d{5}$`,
    'ar-AE,fa,en,hi,ur',
    '290557',
    'SA,OM',
    '',
  ),
  row(
    'DE',
    'DEU',
    '276',
    'GM',
    'Germany',
    'Berlin',
    '357021',
    '82927922',
    'EU',
    '.de',
    'EUR',
    'Euro',
    '49',
    '#####',
    String.raw`^(\d{5})$`,
    'de',
    '2921044',
    'CH,PL,NL,DK,BE,CZ,LU,FR,AT',
    '',
  ),
  row(
    'US',
    'USA',
    '840',
    'US',
    'United States',
    'Washington',
    '9629091',
    '327167434',
    'NA',
    '.us',
    'USD',
    'Dollar',
    '1',
    '#####-####',
    String.raw`^\d{5}(-\d{4})?$`,
    'en-US,es-US,haw,fr',
    '6252001',
    'CA,MX,CU',
    '',
  ),
  '',
].join('\n');

/** `admin1CodesASCII.txt`: code, name, name ascii, geonameid. */
export const ADMIN1 = [
  row('US.CA', 'California', 'California', '5332921'),
  row('US.NY', 'New York', 'New York', '5128638'),
  row('DE.16', 'Berlin', 'Berlin', '2950157'),
  row('CH.ZH', 'Zurich', 'Zurich', '2657895'),
].join('\n');

/** `admin2Codes.txt`: concatenated codes, name, asciiname, geonameId. */
export const ADMIN2 = [
  row('US.CA.001', 'Alameda County', 'Alameda County', '5322745'),
  row('US.NY.061', 'New York County', 'New York County', '5128594'),
].join('\n');

/**
 * `cities15000.txt`: nineteen columns.
 *
 * geonameid, name, asciiname, alternatenames, latitude, longitude, feature
 * class, feature code, country code, cc2, admin1, admin2, admin3, admin4,
 * population, elevation, dem, timezone, modification date.
 */
export const CITIES = [
  row(
    '5128581',
    'New York City',
    'New York City',
    'NYC,New York',
    '40.71278',
    '-74.00600',
    'P',
    'PPL',
    'US',
    '',
    'NY',
    '061',
    '',
    '',
    '8804190',
    '',
    '10',
    'America/New_York',
    '2023-03-02',
  ),
  row(
    '5391959',
    'San Francisco',
    'San Francisco',
    'SF',
    '37.77493',
    '-122.41942',
    'P',
    'PPL',
    'US',
    '',
    'CA',
    '075',
    '',
    '',
    '864816',
    '',
    '16',
    'America/Los_Angeles',
    '2023-03-02',
  ),
  row(
    '2661552',
    'Zürich',
    'Zurich',
    'Zuerich',
    '47.36667',
    '8.55',
    'P',
    'PPLA',
    'CH',
    '',
    'ZH',
    '112',
    '',
    '',
    '341730',
    '',
    '429',
    'Europe/Zurich',
    '2023-03-02',
  ),
  // No admin1 and no admin2 at all — the case a strict country→state→city chain
  // would have made unrepresentable.
  row(
    '2993458',
    'Monaco',
    'Monaco',
    'Monaco-Ville',
    '43.73333',
    '7.41667',
    'P',
    'PPLC',
    'MC',
    '',
    '',
    '',
    '',
    '',
    '32965',
    '',
    '18',
    'Europe/Monaco',
    '2023-03-02',
  ),
  // A name with no Latin characters; the ascii name is what the slug uses.
  row(
    '1850147',
    '東京',
    'Tokyo',
    'Tokio',
    '35.6895',
    '139.69171',
    'P',
    'PPLC',
    'JP',
    '',
    '40',
    '',
    '',
    '',
    '8336599',
    '',
    '44',
    'Asia/Tokyo',
    '2023-03-02',
  ),
].join('\n');
