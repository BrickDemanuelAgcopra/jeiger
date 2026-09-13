/* oxlint-disable no-await-in-loop -- both loops here are sequential on
   purpose: the tier loop because a child's parent must be committed first, and
   the publish loop because it reads back five rows rather than a batch. */
/**
 * The pilot region, for a staging environment with no gazetteer (`GEO-1`).
 *
 * P41 · TASK-041a · PDD §19 step 1.
 *
 * ## Why this exists when `POST /admin/locations/import` already does
 *
 * The real answer for a location hierarchy is the GeoNames import P15 built:
 * about twenty-five thousand cities, licensed and attributed
 * (`docs/geo/LOCATION_DATASET.md`). That import downloads several megabytes from
 * `download.geonames.org`, which a freshly installed staging cannot be assumed
 * to reach and which nobody wants on the critical path of a release hook.
 *
 * Without *any* location, though, staging is unusable: a business listing needs
 * a `location_id`, `GeoContextMiddleware` resolves a country that has no node,
 * and PDD §6 step 2 has nothing to evaluate. So this writes the smallest
 * hierarchy that makes the platform work — one country, one state, three cities
 * — and gets out of the way the moment the real dataset arrives.
 *
 * **It skips itself entirely when the country already exists.** A staging that
 * has run the importer has an authoritative Canada with its own GeoNames
 * `external_ref`, and a second seeded one would be a duplicate Toronto in every
 * picker. `findCountryByCode` is the check, and the skip is reported rather than
 * silent.
 *
 * ## Why Canada
 *
 * No design document names a pilot region — PDD §19 step 2 says "a pilot region"
 * and PRD §10 names none. `CA` is the only country code any document in the
 * repository states: feature map §2's "Opening Moves … mandatory in CA",
 * resolved as Canada in PRD §12 question 42. Choosing the one country the
 * requirements already mention is a derivation; choosing a different one would
 * be an invention. Recorded as an open question all the same.
 *
 * `external_ref` is namespaced `staging-seed:` rather than borrowing a GeoNames
 * id, because a guessed `geonames:6167865` that turned out to be some other
 * place would be a wrong row that looks authoritative.
 */

import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { LocationKind } from '@jeiger/contracts';
import type { DataSource } from 'typeorm';

import { StagingSeedRegistry } from '../../infra/staging-seed/staging-seed.registry.js';
import type { StagingSeedLedger } from '../../infra/staging-seed/staging-seed.ledger.js';
import type {
  StagingSeedContributor,
  StagingSeedOutcome,
} from '../../infra/staging-seed/staging-seed.types.js';
import { LocationStore, type ImportedLocation } from './locations/location.store.js';

/** The ledger kind this publishes. Read by the business fixture. */
export const SEED_LOCATION_KIND = 'location';

/** The pilot country, and the only code any requirement names. */
const PILOT_COUNTRY = 'CA';

const REF_PREFIX = 'staging-seed:';

interface SeedNode {
  readonly handle: string;
  readonly kind: LocationKind;
  readonly parent: string | null;
  readonly name: string;
  readonly slug: string;
  readonly code: string;
  readonly latitude?: number;
  readonly longitude?: number;
  readonly timezone: string;
  readonly currency: string;
  readonly language: string;
  readonly population?: number;
}

/**
 * One country → one state → three cities.
 *
 * Ontario rather than a spread across provinces, because a single `state` keeps
 * the ancestor chain one shape and the three cities then differ only in the way
 * that matters for testing: distance from one another, which is what `GEO-2`'s
 * radius search and the masonry's anchored ordering key on. Coordinates are the
 * conventional city centroids; `population` is the census order, which is what
 * a "nearest / largest first" picker sorts by.
 */
const NODES: readonly SeedNode[] = [
  {
    handle: PILOT_COUNTRY,
    kind: 'country',
    parent: null,
    name: 'Canada',
    slug: 'canada',
    code: PILOT_COUNTRY,
    timezone: 'America/Toronto',
    currency: 'CAD',
    language: 'en',
  },
  {
    handle: 'CA-ON',
    kind: 'state',
    parent: PILOT_COUNTRY,
    name: 'Ontario',
    slug: 'ontario',
    code: 'CA-ON',
    timezone: 'America/Toronto',
    currency: 'CAD',
    language: 'en',
  },
  {
    handle: 'CA-ON-toronto',
    kind: 'city',
    parent: 'CA-ON',
    name: 'Toronto',
    slug: 'toronto',
    code: 'CA-ON-TORONTO',
    latitude: 43.6532,
    longitude: -79.3832,
    timezone: 'America/Toronto',
    currency: 'CAD',
    language: 'en',
    population: 2_794_356,
  },
  {
    handle: 'CA-ON-ottawa',
    kind: 'city',
    parent: 'CA-ON',
    name: 'Ottawa',
    slug: 'ottawa',
    code: 'CA-ON-OTTAWA',
    latitude: 45.4215,
    longitude: -75.6972,
    timezone: 'America/Toronto',
    currency: 'CAD',
    language: 'en',
    population: 1_017_449,
  },
  {
    handle: 'CA-ON-hamilton',
    kind: 'city',
    parent: 'CA-ON',
    name: 'Hamilton',
    slug: 'hamilton',
    code: 'CA-ON-HAMILTON',
    latitude: 43.2557,
    longitude: -79.8711,
    timezone: 'America/Toronto',
    currency: 'CAD',
    language: 'en',
    population: 569_353,
  },
];

/** The city the business fixture and the smoke accounts sit in. */
export const SEED_PRIMARY_CITY = 'CA-ON-toronto';

@Injectable()
export class GeoStagingSeedContributor implements OnModuleInit, StagingSeedContributor {
  private readonly logger = new Logger(GeoStagingSeedContributor.name);

  readonly name = 'geo';
  /** First: every other fixture that names a place needs these ids. */
  readonly order = 10;

  constructor(
    private readonly registry: StagingSeedRegistry,
    private readonly locations: LocationStore,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async seed(ledger: StagingSeedLedger): Promise<StagingSeedOutcome> {
    const existing = await this.locations.findCountryByCode(PILOT_COUNTRY);
    const alreadyImported =
      existing !== undefined && existing.externalRef !== `${REF_PREFIX}${PILOT_COUNTRY}`;

    if (alreadyImported) {
      // The gazetteer is here. Publish what the importer wrote so the rest of
      // the seed hangs off the authoritative rows, and add nothing.
      await this.publish(ledger, { importedCountryId: existing.id });
      return {
        written: { locations: 0 },
        deferred: {
          locations:
            `a country with code ${PILOT_COUNTRY} already exists under external_ref ` +
            `"${existing.externalRef ?? 'null'}" — the GeoNames import has run, so no fixture ` +
            'hierarchy was written',
        },
      };
    }

    const rows: ImportedLocation[] = NODES.map((node) => ({
      externalRef: `${REF_PREFIX}${node.handle}`,
      kind: node.kind,
      parentExternalRef: node.parent === null ? null : `${REF_PREFIX}${node.parent}`,
      name: node.name,
      slug: node.slug,
      code: node.code,
      centroid:
        node.latitude === undefined || node.longitude === undefined
          ? null
          : { latitude: node.latitude, longitude: node.longitude },
      timezone: node.timezone,
      currency: node.currency,
      language: node.language,
      population: node.population ?? null,
    }));

    /*
     * One tier at a time, in the same order the importer uses and for the same
     * reason: `upsertImported` resolves `parent_id` from `external_ref` within
     * the statement, so a child in the same batch as its parent resolves against
     * a row that is not committed yet and lands with a null parent — a hierarchy
     * that looks seeded and has no ancestors.
     */
    let written = 0;
    await this.dataSource.transaction(async (manager) => {
      for (const kind of ['country', 'state', 'city'] as const) {
        const batch = rows.filter((row) => row.kind === kind);
        if (batch.length > 0) {
          written += await this.locations.upsertImported(batch, manager);
        }
      }
    });

    await this.publish(ledger, {});
    this.logger.log(`staging seed: ${String(written)} location(s) upserted`);
    return { written: { locations: written } };
  }

  /**
   * Publish the ids later contributors need.
   *
   * Read back rather than returned by the upsert, because `upsertImported`
   * answers with a count — the right shape for twenty-five thousand rows and
   * the wrong one for three.
   */
  private async publish(
    ledger: StagingSeedLedger,
    options: { readonly importedCountryId?: string },
  ): Promise<void> {
    if (options.importedCountryId !== undefined) {
      ledger.put(SEED_LOCATION_KIND, PILOT_COUNTRY, options.importedCountryId);
      return;
    }
    for (const node of NODES) {
      const row = await this.locations.findByExternalRef(`${REF_PREFIX}${node.handle}`);
      if (row === undefined) continue;
      ledger.put(SEED_LOCATION_KIND, node.handle, row.id);
    }
  }
}
