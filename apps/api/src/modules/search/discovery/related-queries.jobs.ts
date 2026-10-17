/**
 * The nightly "People also search for" build (`SRCH-4`, P83e), as `api-worker`
 * runs it since TASK-108z.
 *
 * It ran in the `indexer` until then, and the indexer's PostgreSQL role is
 * SELECT-only (`infra/k8s/data/base/postgres/bootstrap.sql`): the build
 * replaces `search_related_queries` whole, so every run on prod and staging
 * was refused `permission denied for table search_related_queries` and
 * dead-lettered (2026-10-17). The prod operator's ruling kept the role as it
 * is (CLAUDE.md, least-privilege DB roles per deployable) and moved the job to
 * the deployable that writes: `jeiger_worker`, and the `jeiger_api` OpenSearch
 * user, whose `crud` covers the searches.
 *
 * Its own queue rather than a second worker on `indexer`, because a BullMQ
 * worker takes every job on its queue: the job's name cannot choose who runs
 * it. `IndexerScheduler` removes the old schedule on boot.
 *
 * The schedule's shape is `IndexerScheduler`'s: a job scheduler upserted on
 * boot (one run whatever the replica count, upsert so a changed pattern lands
 * on the next deploy), and a failure to register is logged and never stops
 * boot — a missed build serves yesterday's relations for another day.
 */

import { Processor } from '@nestjs/bullmq';
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { UnrecoverableError, type Job } from 'bullmq';

import { JeigerWorkerHost } from '../../../infra/queue/base.processor.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import {
  RELATED_QUERIES_CRON,
  SEARCH_DISCOVERY_JOBS,
  SEARCH_DISCOVERY_QUEUE,
} from '../search.constants.js';
import {
  RelatedQueriesBuilder,
  type RelatedQueriesBuildOutcome,
} from './related-queries.builder.js';

/**
 * The scheduler's id on `search-discovery`. `v2` rather than the indexer's
 * `search-related-queries:v1`, so a log line or a Redis key names one queue's
 * schedule unambiguously.
 */
export const RELATED_QUERIES_JOB_SCHEDULER_ID = 'search-related-queries:v2';

@Processor(SEARCH_DISCOVERY_QUEUE)
@Injectable()
export class SearchDiscoveryProcessor extends JeigerWorkerHost<
  Record<string, never>,
  RelatedQueriesBuildOutcome
> {
  protected readonly queue = SEARCH_DISCOVERY_QUEUE;

  constructor(
    queues: QueueService,
    private readonly related: RelatedQueriesBuilder,
  ) {
    super(queues);
  }

  /**
   * Idempotent, so it takes the shared retry policy: the build replaces the
   * whole set in one transaction, and a retry computes the same answer.
   */
  protected async handle(job: Job): Promise<RelatedQueriesBuildOutcome> {
    if (job.name === SEARCH_DISCOVERY_JOBS.relatedQueries) return this.related.build();
    // A deployment mismatch, not a transient failure (`IndexerProcessor`'s rule).
    throw new UnrecoverableError(`Unknown ${SEARCH_DISCOVERY_QUEUE} job "${job.name}".`);
  }
}

@Injectable()
export class SearchDiscoveryScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(SearchDiscoveryScheduler.name);

  constructor(private readonly queues: QueueService) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      await this.queues
        .queueFor(SEARCH_DISCOVERY_QUEUE)
        .upsertJobScheduler(
          RELATED_QUERIES_JOB_SCHEDULER_ID,
          { pattern: RELATED_QUERIES_CRON, tz: 'UTC' },
          { name: SEARCH_DISCOVERY_JOBS.relatedQueries },
        );
      this.logger.log(`related-query build scheduled "${RELATED_QUERIES_CRON}" (UTC)`);
    } catch (error) {
      this.logger.error(
        'could not register the related-query build; it will be retried on the next boot: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
