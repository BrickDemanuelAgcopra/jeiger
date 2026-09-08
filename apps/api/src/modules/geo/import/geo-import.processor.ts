/**
 * The `geo-import` queue — the location dataset import as background work
 * (`GEO-1`).
 *
 * A job rather than a request handler because it downloads several megabytes
 * and writes tens of thousands of rows: minutes of work, which is not something
 * an HTTP request should hold open, and which PDD §16 puts in `api-worker`
 * regardless.
 *
 * **Nothing depends on it having run.** An empty hierarchy resolves every
 * request to "unlocated", which the `can()` pipeline treats as a denial for any
 * geo-restricted capability and as available for everything else. So a failed
 * import is a platform with no locations, not a platform that is broken — which
 * is why this job is enqueued by an administrator rather than scheduled.
 *
 * **`directory` is not reachable from the HTTP surface.** The admin endpoint
 * only ever enqueues a `url` job. A directory source is for a seed script or an
 * air-gapped deployment enqueuing directly, and letting an HTTP caller name a
 * path would be a file-read primitive behind an admin token.
 */

import { Processor } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { Job } from 'bullmq';

import { EnvService } from '../../../env/env.service.js';
import { JeigerWorkerHost } from '../../../infra/queue/base.processor.js';
import type { QueueName } from '../../../infra/queue/queue.constants.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import {
  DirectoryGeoNamesSource,
  HttpGeoNamesSource,
  type DownloadFetch,
} from './geonames.source.js';
import { LOCATION_IMPORT_JOB, type LocationImportJob } from './geo-import.jobs.js';
import { LocationImportService, type ImportSummary } from './location-import.service.js';
import type { GeoNamesSource } from './geonames.types.js';

@Injectable()
@Processor('geo-import')
export class GeoImportProcessor extends JeigerWorkerHost<LocationImportJob, ImportSummary> {
  protected readonly queue: QueueName = 'geo-import';

  constructor(
    queues: QueueService,
    private readonly imports: LocationImportService,
    private readonly env: EnvService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<LocationImportJob>): Promise<ImportSummary> {
    if (job.name !== LOCATION_IMPORT_JOB) {
      // An unknown name on this queue is a producer bug, not a transient
      // failure. Throwing puts it through the retry ladder and then into the
      // dead-letter queue, where somebody can see what enqueued it.
      throw new Error(`Unknown job "${job.name}" on the geo-import queue.`);
    }

    const payload = job.data;
    return this.imports.run(this.sourceFor(payload), {
      includeAdmin1: payload.includeAdmin1,
      includeAdmin2: payload.includeAdmin2,
      includeCities: payload.includeCities,
      citiesFile: payload.citiesFile,
    });
  }

  private sourceFor(payload: LocationImportJob): GeoNamesSource {
    if (payload.sourceKind === 'directory') return new DirectoryGeoNamesSource(payload.source);

    // `NODE_ENV` is read only to say so in the log line — the source itself is
    // the operator's decision, recorded in the audit row that enqueued this.
    this.logger.log(`importing locations from ${payload.source} (${this.env.get('NODE_ENV')})`);
    return new HttpGeoNamesSource(payload.source, globalThis.fetch as unknown as DownloadFetch);
  }
}
