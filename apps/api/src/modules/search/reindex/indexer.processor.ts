/**
 * The `indexer` queue — the two jobs that are too long to run in a request.
 *
 * `search.reindex` rebuilds one index from its source; `search.refresh-open-
 * windows` re-expands the opening hours of listings whose horizon is running
 * out. Both drain in the `indexer` deployable, which PDD §16 gives an image of
 * its own precisely so a rebuild never competes with an API replica for CPU.
 *
 * ## Both jobs are idempotent, which `JeigerWorkerHost` requires
 *
 * A reindex writes documents by id and then deletes what it did not write, so
 * running it twice leaves the identical set. A refresh rebuilds documents from
 * their source, so running it twice writes the same documents. Neither
 * increments anything, which is the property a redelivered job needs.
 *
 * A retried reindex simply starts again: it re-walks the source, stamps every
 * document with a *new* run id, and sweeps what predates that attempt. The
 * abandoned attempt's stamps are harmless, because the sweep's condition is
 * "not this run, and written before this run started" rather than "written by a
 * run that is not the latest".
 *
 * ## A reindex is not retried into a loop
 *
 * A rebuild that fails on its last attempt is dead-lettered like any other job,
 * and that is the right outcome: the index it was rebuilding is still there and
 * still serving — because nothing is deleted until the run finishes — so a
 * failed reindex costs staleness, not availability.
 */

import { Injectable } from '@nestjs/common';
import { Processor } from '@nestjs/bullmq';
import { UnrecoverableError, type Job } from 'bullmq';
import { SEARCH_ENTITY_TYPES, type SearchEntityType } from '@jeiger/contracts';

import { JeigerWorkerHost } from '../../../infra/queue/base.processor.js';
import type { QueueName } from '../../../infra/queue/queue.constants.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { INDEXER_JOBS } from '../search.constants.js';
import { ReindexService, type ReindexOutcome } from './reindex.service.js';

/** What an administrator or the CLI enqueues. */
export interface ReindexJob {
  /** Which indexes; every enabled one when absent. */
  readonly indexes?: readonly SearchEntityType[];
}

export interface IndexerJobResult {
  readonly outcomes?: readonly ReindexOutcome[];
  readonly refreshed?: number;
}

@Processor('indexer')
@Injectable()
export class IndexerProcessor extends JeigerWorkerHost<ReindexJob, IndexerJobResult> {
  protected readonly queue = 'indexer' as const satisfies QueueName;

  constructor(
    queues: QueueService,
    private readonly reindex: ReindexService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<ReindexJob>): Promise<IndexerJobResult> {
    if (job.name === INDEXER_JOBS.refreshOpenWindows) {
      return { refreshed: await this.reindex.refreshOpenWindows() };
    }

    if (job.name !== INDEXER_JOBS.reindex) {
      // A job name this build does not know is a deployment mismatch, not a
      // transient failure: retrying it four times would just delay the
      // dead-letter row that says so.
      throw new UnrecoverableError(`Unknown indexer job "${job.name}".`);
    }

    const requested = job.data.indexes;
    if (
      requested !== undefined &&
      requested.some((index) => !SEARCH_ENTITY_TYPES.includes(index))
    ) {
      throw new UnrecoverableError(`Reindex asked for an index that does not exist.`);
    }

    // `reindexAll` rather than a loop over `reindex`, because it also puts the
    // templates and re-creates an index an operator deleted — which is the one
    // thing a rebuild triggered from a console has to be able to recover from.
    return { outcomes: await this.reindex.reindexAll(requested) };
  }
}
