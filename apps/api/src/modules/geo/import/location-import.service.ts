/**
 * The GeoNames import (`GEO-1`, P15 "import job for an initial
 * country/state/city dataset").
 *
 * **Source and licence:** GeoNames, CC BY 4.0. `docs/geo/LOCATION_DATASET.md`
 * records the files, the attribution obligation and what is deliberately not
 * imported.
 *
 * ## Four phases, in this order, and the order is the whole design
 *
 * Countries, then admin1, then admin2, then cities. A child's row names its
 * parent by `external_ref`, resolved in the same statement, so each phase needs
 * only that the phase above it has already committed. That is also what makes
 * the job **resumable**: it is idempotent on `external_ref`, so an operator
 * whose network dropped during the city phase re-runs the whole thing and only
 * the missing rows are written.
 *
 * ## Two things that go wrong on real data, and what happens
 *
 * 1. **A city names an administrative division that is not in the dumps.**
 *    Routine — `admin2Codes.txt` is not exhaustive. Each city carries every
 *    plausible parent narrowest-first and the *narrowest that exists* is used,
 *    so the city lands under its county, its state or its country rather than
 *    being dropped.
 *
 * 2. **Two places share a slug under one parent.** `UNIQUE (parent_id, slug)`
 *    refuses, and it would take the whole batch with it. So a batch that raises
 *    a unique violation is retried **row by row**, each in its own transaction,
 *    with the geoname id appended to the slug of whichever row collides. Rare,
 *    bounded, and the difference between an import that works on the real
 *    dataset and one that dies somewhere in the United States.
 *
 * ## It never overwrites an administrator's decisions
 *
 * `featured`, `supported` and `override_json` are not in the upsert's `DO
 * UPDATE` list. Marking a city featured has to survive the next dump refresh,
 * or the feature is not worth having.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { LocationStore, type ImportedLocation } from '../locations/location.store.js';
import { GEONAMES_FILES, type GeoNamesSource } from './geonames.types.js';
import { parseAdmin1, parseAdmin2, parseCities, parseCountries } from './geonames.parser.js';

/** PostgreSQL's unique-violation SQLSTATE. */
const UNIQUE_VIOLATION = '23505';

/**
 * Rows per statement.
 *
 * Five hundred keeps one `INSERT … VALUES` at about six thousand bind
 * parameters, comfortably under PostgreSQL's 65,535 ceiling, and keeps the
 * blast radius of the row-by-row retry small: a batch that hits one slug
 * collision re-runs five hundred single-row statements, not twenty-five
 * thousand.
 */
export const IMPORT_BATCH_SIZE = 500;

/** What one run did, per tier. Returned to the job and logged. */
export interface ImportSummary {
  readonly source: string;
  readonly countries: number;
  readonly states: number;
  readonly counties: number;
  readonly cities: number;
  /** Rows a slug collision made unrepresentable even with a suffix. */
  readonly skipped: number;
}

/** Which tiers to import. All four by default. */
export interface ImportOptions {
  readonly includeAdmin1?: boolean | undefined;
  readonly includeAdmin2?: boolean | undefined;
  readonly includeCities?: boolean | undefined;
  /** Overrides `GEONAMES_FILES.cities` — `cities5000.zip`, say. */
  readonly citiesFile?: string | undefined;
}

@Injectable()
export class LocationImportService {
  private readonly logger = new Logger(LocationImportService.name);

  constructor(
    private readonly store: LocationStore,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  async run(source: GeoNamesSource, options: ImportOptions = {}): Promise<ImportSummary> {
    let skipped = 0;

    const countries = await this.phase(source, GEONAMES_FILES.countries, parseCountries);
    skipped += countries.skipped;

    const states =
      options.includeAdmin1 === false
        ? EMPTY
        : await this.phase(source, GEONAMES_FILES.admin1, parseAdmin1);
    skipped += states.skipped;

    const counties =
      options.includeAdmin2 === false
        ? EMPTY
        : await this.phase(source, GEONAMES_FILES.admin2, parseAdmin2);
    skipped += counties.skipped;

    const cities =
      options.includeCities === false
        ? EMPTY
        : await this.cityPhase(source, options.citiesFile ?? GEONAMES_FILES.cities);
    skipped += cities.skipped;

    const summary: ImportSummary = {
      source: source.describe,
      countries: countries.written,
      states: states.written,
      counties: counties.written,
      cities: cities.written,
      skipped,
    };

    this.logger.log(
      `imported ${String(summary.countries)} countries, ${String(summary.states)} states, ` +
        `${String(summary.counties)} counties and ${String(summary.cities)} cities from ` +
        `${summary.source}${skipped === 0 ? '' : `; ${String(skipped)} rows skipped`}`,
    );

    return summary;
  }

  /* ---------------------------------------------------------------- private */

  private async phase(
    source: GeoNamesSource,
    fileName: string,
    parse: (text: string) => ImportedLocation[],
  ): Promise<{ written: number; skipped: number }> {
    return this.write(dedupe(parse(await source.read(fileName))));
  }

  /**
   * The city phase, which is the only one that has to choose a parent.
   *
   * The set of known refs comes from the database rather than from what this
   * run inserted, so a re-import against an already-populated hierarchy places
   * cities correctly even when the administrative phases wrote nothing new.
   */
  private async cityPhase(
    source: GeoNamesSource,
    fileName: string,
  ): Promise<{ written: number; skipped: number }> {
    const parsed = parseCities(await source.read(fileName));
    const known = await this.knownExternalRefs();

    const rows = parsed
      .map(({ location, parentCandidates }) => {
        const parent = parentCandidates.find((candidate) => known.has(candidate));
        return parent === undefined ? undefined : { ...location, parentExternalRef: parent };
      })
      .filter((row) => row !== undefined);

    const orphans = parsed.length - rows.length;
    if (orphans > 0) {
      // A city whose *country* is not in the hierarchy. That means
      // `countryInfo.txt` was skipped or the country was filtered out, not that
      // the data is odd, so it is worth a line rather than a silent drop.
      this.logger.warn(`${String(orphans)} cities name no imported country and were not written`);
    }

    const result = await this.write(dedupe(rows));
    return { written: result.written, skipped: result.skipped + orphans };
  }

  /** Every `external_ref` already in the table, for the city phase's parent lookup. */
  private async knownExternalRefs(): Promise<Set<string>> {
    const rows: { external_ref: string }[] = await this.dataSource.query(
      "SELECT external_ref FROM locations WHERE external_ref LIKE 'geonames:%'",
    );
    return new Set(rows.map((row) => row.external_ref));
  }

  private async write(
    rows: readonly ImportedLocation[],
  ): Promise<{ written: number; skipped: number }> {
    let written = 0;
    let skipped = 0;

    for (let index = 0; index < rows.length; index += IMPORT_BATCH_SIZE) {
      const batch = rows.slice(index, index + IMPORT_BATCH_SIZE);
      try {
        /* Batches are sequential on purpose: a later one may reference a
           parent an earlier one inserted, and a `Promise.all` would open one
           transaction per batch against the same table for no wall-clock gain
           on a bulk insert. */
        // oxlint-disable-next-line no-await-in-loop
        written += await this.dataSource.transaction(async (manager) =>
          this.store.upsertImported(batch, manager),
        );
      } catch (error) {
        if ((error as { code?: unknown }).code !== UNIQUE_VIOLATION) throw error;

        // See "two things that go wrong" in the header: a slug collision aborts
        // the whole batch's transaction, so the batch is replayed one row at a
        // time in fresh ones.
        // oxlint-disable-next-line no-await-in-loop
        const retried = await this.writeIndividually(batch);
        written += retried.written;
        skipped += retried.skipped;
      }
    }

    return { written, skipped };
  }

  private async writeIndividually(
    batch: readonly ImportedLocation[],
  ): Promise<{ written: number; skipped: number }> {
    let written = 0;
    let skipped = 0;

    for (const row of batch) {
      /* oxlint-disable no-await-in-loop -- this path exists because the batched
         one failed; doing it in parallel would reproduce the contention that
         caused the failure. */
      try {
        written += await this.dataSource.transaction(async (manager) =>
          this.store.upsertImported([row], manager),
        );
        continue;
      } catch (error) {
        if ((error as { code?: unknown }).code !== UNIQUE_VIOLATION) throw error;
      }

      // The slug is taken under this parent. Suffix it with the identifier the
      // ref already carries, which is unique by construction.
      const suffixed = {
        ...row,
        slug: `${row.slug}-${row.externalRef.split(':').at(-1) ?? ''}`.slice(0, 120),
      };
      try {
        written += await this.dataSource.transaction(async (manager) =>
          this.store.upsertImported([suffixed], manager),
        );
      } catch (error) {
        if ((error as { code?: unknown }).code !== UNIQUE_VIOLATION) throw error;
        skipped += 1;
        this.logger.warn(`skipped ${row.externalRef}: its slug is taken under the same parent`);
      }
      /* oxlint-enable no-await-in-loop */
    }

    return { written, skipped };
  }
}

const EMPTY = { written: 0, skipped: 0 } as const;

/**
 * One row per `external_ref`.
 *
 * `ON CONFLICT DO UPDATE` refuses to touch the same row twice in one statement
 * — "cannot affect row a second time" — and GeoNames' dumps do contain repeats.
 * The last occurrence wins, which is the dump's own convention.
 */
function dedupe(rows: readonly ImportedLocation[]): ImportedLocation[] {
  const byRef = new Map<string, ImportedLocation>();
  for (const row of rows) byRef.set(row.externalRef, row);
  return [...byRef.values()];
}
