/**
 * The GeoNames import's file layer (`GEO-1`, P15 "import job for an initial
 * country/state/city dataset").
 *
 * The dataset, its licence and the attribution obligation are recorded in
 * `docs/geo/LOCATION_DATASET.md`; the short version is **GeoNames, CC BY 4.0**,
 * which requires the attribution the consumer surfaces carry.
 *
 * A port with two adapters because the two ways of getting the files have
 * genuinely different failure modes and both are needed: an operator with an
 * internet-connected cluster downloads them, and a test — or an air-gapped
 * deployment, or a mirror — reads a directory. Neither knows about the other.
 */

/** The four files the import reads. `.zip` is unpacked by the source. */
export const GEONAMES_FILES = {
  countries: 'countryInfo.txt',
  admin1: 'admin1CodesASCII.txt',
  admin2: 'admin2Codes.txt',
  /**
   * Cities above 15,000 inhabitants — about 25,000 rows.
   *
   * The smallest of GeoNames' three city dumps and the right starting point:
   * `cities5000` and `cities1000` are four and fifteen times larger, and a
   * platform that has not launched anywhere yet does not need every village in
   * the world before it can create an event. An operator who wants them changes
   * one string in the job payload.
   */
  cities: 'cities15000.zip',
} as const;

export type GeoNamesFile = (typeof GEONAMES_FILES)[keyof typeof GEONAMES_FILES];

/** Where the dump files come from. */
export interface GeoNamesSource {
  readonly describe: string;
  /** The file's contents as UTF-8 text, unpacked if it was an archive. */
  read(fileName: string): Promise<string>;
}

/** Raised when a file cannot be read or an archive holds nothing usable. */
export class GeoNamesSourceError extends Error {
  constructor(fileName: string, reason: string) {
    super(`Could not read ${fileName}: ${reason}`);
    this.name = 'GeoNamesSourceError';
  }
}
