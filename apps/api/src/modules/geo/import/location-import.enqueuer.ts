/**
 * Putting a location import on the queue, and writing the audit row that says
 * who asked (`GEO-1`).
 *
 * A class of its own rather than two lines in the controller, for the reason
 * every enqueue in this repository has one: **`api-core` enqueues and
 * `api-worker` runs**, so this half must exist in a process that does not
 * import `GeoImportProcessor` at all. Keeping them apart in the module graph is
 * what makes `GeoModule.forRoot({processors: false})` possible.
 *
 * The audit row is written *before* the job is enqueued and records the source
 * that was actually resolved, not the one that was asked for — an operator
 * reading the log a week later wants to know which mirror the data came from,
 * and `geo.import_source_url` may have changed since.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { QueueService } from '../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { AuditService } from '../../config/audit.service.js';
import { GEO_AUDIT_ACTIONS, GEO_AUDIT_ENTITY_TYPES } from '../geo.constants.js';
import { LOCATION_IMPORT_JOB, type LocationImportJob } from './geo-import.jobs.js';

/** What the admin endpoint may ask for. Only a URL — see `GeoImportProcessor`. */
export interface ImportRequest {
  readonly sourceUrl?: string | undefined;
  readonly includeAdmin1?: boolean | undefined;
  readonly includeAdmin2?: boolean | undefined;
  readonly includeCities?: boolean | undefined;
  readonly citiesFile?: string | undefined;
}

@Injectable()
export class LocationImportEnqueuer {
  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly audit: AuditService,
  ) {}

  async enqueue(
    request: ImportRequest,
    actorId: string | null,
  ): Promise<{ jobId: string; source: string }> {
    const source = request.sourceUrl ?? (await this.config.get('geo.import_source_url'));

    const payload: LocationImportJob = {
      source,
      sourceKind: 'url',
      ...(request.includeAdmin1 === undefined ? {} : { includeAdmin1: request.includeAdmin1 }),
      ...(request.includeAdmin2 === undefined ? {} : { includeAdmin2: request.includeAdmin2 }),
      ...(request.includeCities === undefined ? {} : { includeCities: request.includeCities }),
      ...(request.citiesFile === undefined ? {} : { citiesFile: request.citiesFile }),
    };

    await this.dataSource.transaction(async (manager) => {
      await this.audit.record(
        {
          actorId,
          action: GEO_AUDIT_ACTIONS.importEnqueued,
          entityType: GEO_AUDIT_ENTITY_TYPES.location,
          // Not a row id: the subject of this action is the whole hierarchy.
          // `admin_audit.entity_id` is `text` for exactly this case.
          entityId: 'hierarchy',
          before: null,
          after: payload,
        },
        manager,
      );
    });

    /*
     * No `idempotencyKey`. An import *is* idempotent by construction — it
     * upserts on `external_ref` — and the thing an operator actually wants is
     * for "run it again" to run it again, which a job id derived from the
     * payload would silently refuse.
     */
    const job = await this.queues.add('geo-import', LOCATION_IMPORT_JOB, payload);
    return { jobId: String(job.id ?? LOCATION_IMPORT_JOB), source };
  }
}
