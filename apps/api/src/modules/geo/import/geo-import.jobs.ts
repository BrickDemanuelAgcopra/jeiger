/**
 * The job name and payload on the `geo-import` queue (`GEO-1`).
 *
 * In a file of their own for the reason `quota.jobs.ts` gives: the producer
 * (`api-core`, from `/admin/locations/import`) and the processor
 * (`api-worker`) are different deployables, and a string typed twice is a
 * queue nothing reads — which looks exactly like a worker that is down.
 */

/** Build or refresh the location hierarchy from a GeoNames dump. */
export const LOCATION_IMPORT_JOB = 'location-import';

/**
 * What one import run is told.
 *
 * Unlike the quota sweeps, this job **does** carry parameters, and the reason
 * is the opposite of theirs: a quota sweep is a repeatable job whose template
 * payload is written once, while this is enqueued by hand from an admin request
 * that is itself the decision — "import from this mirror", "give me
 * cities5000 this time". The one value read from config is the default source
 * URL (`geo.import_source_url`), resolved at enqueue time so the audit row
 * records what was actually asked for.
 */
export interface LocationImportJob {
  /** A GeoNames dump root, or a local directory when `sourceKind` is `directory`. */
  readonly source: string;
  readonly sourceKind: 'url' | 'directory';
  readonly includeAdmin1?: boolean;
  readonly includeAdmin2?: boolean;
  readonly includeCities?: boolean;
  /** `cities5000.zip`, say. Defaults to `GEONAMES_FILES.cities`. */
  readonly citiesFile?: string;
}
