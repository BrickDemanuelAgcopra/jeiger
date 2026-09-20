/**
 * The `indexer` queue — the three jobs that are too long to run in a request.
 *
 * `search.reindex` refreshes one index in place; `search.refresh-open-windows`
 * re-expands the opening hours of listings whose horizon is running out;
 * `search.rebuild` (P83b) builds a **new** index with the mapping as configured
 * now and moves the alias onto it. All three drain in the `indexer` deployable,
 * which PDD §16 gives an image of its own precisely so this work never competes
 * with an API replica for CPU.
 *
 * ## Two of the three are idempotent, and the third says why it is not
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
 * **`search.rebuild` is not idempotent** — a retry would create a second index
 * and abandon the first — so it is `UnrecoverableError` on any failure rather
 * than retried. `JeigerWorkerHost` requires idempotence of what it retries, and
 * this is how a job that cannot offer it stays honest: it never gets a second
 * attempt.
 *
 * ## Neither failure costs availability
 *
 * A reindex that fails leaves the index it was refreshing still there and still
 * complete, because nothing is deleted until the run finishes. A rebuild that
 * fails leaves the alias exactly where it was, because the alias is moved in one
 * atomic step at the very end. Both cost staleness, and neither costs a search.
 */

import { Injectable } from '@nestjs/common';
import { Processor } from '@nestjs/bullmq';
import { UnrecoverableError, type Job } from 'bullmq';
import { SEARCH_ENTITY_TYPES, type SearchEntityType } from '@jeiger/contracts';

import { JeigerWorkerHost } from '../../../infra/queue/base.processor.js';
import type { QueueName } from '../../../infra/queue/queue.constants.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { INDEXER_JOBS } from '../search.constants.js';
import {
  RelatedQueriesBuilder,
  type RelatedQueriesBuildOutcome,
} from '../discovery/related-queries.builder.js';
import { RebuildService, type RebuildOutcome } from './rebuild.service.js';
import { ReindexService, type ReindexOutcome } from './reindex.service.js';

/** What an administrator or the CLI enqueues. */
export interface ReindexJob {
  /** Which indexes; every enabled one when absent. */
  readonly indexes?: readonly SearchEntityType[];
}

export interface IndexerJobResult {
  readonly outcomes?: readonly ReindexOutcome[];
  readonly refreshed?: number;
  readonly rebuilt?: readonly RebuildOutcome[];
  readonly related?: RelatedQueriesBuildOutcome;
}

@Processor('indexer')
@Injectable()
export class IndexerProcessor extends JeigerWorkerHost<ReindexJob, IndexerJobResult> {
  protected readonly queue = 'indexer' as const satisfies QueueName;

  constructor(
    queues: QueueService,
    private readonly reindex: ReindexService,
    private readonly rebuild: RebuildService,
    private readonly related: RelatedQueriesBuilder,
  ) {
    super(queues);
  }

  protected async handle(job: Job<ReindexJob>): Promise<IndexerJobResult> {
    if (job.name === INDEXER_JOBS.refreshOpenWindows) {
      return { refreshed: await this.reindex.refreshOpenWindows() };
    }

    /*
     * P83e · `search.related-queries`. Idempotent, so it takes the shared retry
     * policy rather than `rebuild`'s `UnrecoverableError`: the build replaces
     * the whole set in one transaction, so a run that failed left yesterday's
     * relations exactly where they were and a retry simply computes the same
     * answer again.
     */
    if (job.name === INDEXER_JOBS.relatedQueries) {
      return { related: await this.related.build() };
    }

    /*
     * P83b · `search.rebuild`. Unlike the other two it is **not idempotent** —
     * a retry would build a second index and abandon the first — so a failure
     * dead-letters immediately rather than being retried. That is the safe
     * outcome and the one worth guaranteeing: a rebuild that failed has left
     * the alias exactly where it was, so search is complete and unchanged, and
     * an operator decides whether to run it again.
     */
    if (job.name === INDEXER_JOBS.rebuild) {
      assertKnownIndexes(job.data.indexes);
      try {
        return { rebuilt: await this.rebuild.rebuildAll(job.data.indexes) };
      } catch (error) {
        throw new UnrecoverableError(
          `Rebuild failed; the alias is unchanged: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    if (job.name !== INDEXER_JOBS.reindex) {
      // A job name this build does not know is a deployment mismatch, not a
      // transient failure: retrying it four times would just delay the
      // dead-letter row that says so.
      throw new UnrecoverableError(`Unknown indexer job "${job.name}".`);
    }

    assertKnownIndexes(job.data.indexes);

    // `reindexAll` rather than a loop over `reindex`, because it also puts the
    // templates and re-creates an index an operator deleted — which is the one
    // thing a rebuild triggered from a console has to be able to recover from.
    return { outcomes: await this.reindex.reindexAll(job.data.indexes) };
  }
}

/**
 * An index name this build does not know is a deployment mismatch.
 *
 * Unrecoverable rather than retried, for the reason an unknown job name is:
 * four attempts would only delay the dead-letter row that says so.
 */
function assertKnownIndexes(indexes: readonly SearchEntityType[] | undefined): void {
  if (indexes !== undefined && indexes.some((index) => !SEARCH_ENTITY_TYPES.includes(index))) {
    throw new UnrecoverableError('The job asked for an index that does not exist.');
  }
}
