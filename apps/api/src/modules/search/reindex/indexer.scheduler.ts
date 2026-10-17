/**
 * Registers the indexer's daily schedule, the re-expansion of opening hours
 * (`SRCH-3`), and removes the one it no longer owns: the "People also search
 * for" build (`SRCH-4`, P83e) moved to `api-worker` in TASK-108z, because the
 * indexer's PostgreSQL role is SELECT-only and the build writes.
 *
 * A business document carries concrete UTC opening intervals out to
 * `search.open_now_horizon_days`. Past that edge no window contains `now`, and
 * the listing would report itself closed forever — a silent failure, because
 * nothing about the listing changed and no event would ever fire.
 *
 * A BullMQ **job scheduler** rather than a cron container or a `setInterval`,
 * for the three reasons `QuotaScheduler` and `ErasureScheduler` both state:
 * exactly one run whatever the replica count, survival across a restart, and
 * upsert rather than create so a changed pattern takes effect on the next
 * deploy.
 *
 * **Only the indexer registers it.** `SearchModule` is imported with
 * `indexer: true` there and `false` in `api-core`, so an API replica never
 * creates a schedule for work it does not drain — a schedule with no worker is
 * a queue that fills up silently.
 *
 * **A failure to register does not stop boot**, the rule every store follows:
 * the hours refresh has a two-day margin against a daily schedule.
 */

import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';

import { QueueService } from '../../../infra/queue/queue.service.js';
import { INDEXER_JOBS, OPEN_WINDOW_REFRESH_CRON } from '../search.constants.js';

/**
 * The scheduler's id in Redis.
 *
 * Stable and versioned, the convention `QUOTA_RESET_SCHEDULER_ID` sets: a
 * changed pattern updates this schedule in place, while a change that must
 * *replace* it bumps the suffix so the old one can be removed deliberately
 * rather than left running beside the new one.
 */
export const OPEN_WINDOW_REFRESH_SCHEDULER_ID = 'search-open-windows:v1';

/**
 * P83e · `SRCH-4` — the related-query build's schedule on **this** queue, from
 * before TASK-108z. Nothing registers it any more; `onApplicationBootstrap`
 * removes it, which also removes its next delayed job
 * (`repeat:search-related-queries:v1:<millis>`, BullMQ's `removeJobScheduler`).
 * The build's schedule now lives on `search-discovery` (`related-queries.jobs.ts`).
 */
export const RELATED_QUERIES_SCHEDULER_ID = 'search-related-queries:v1';

@Injectable()
export class IndexerScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(IndexerScheduler.name);

  constructor(private readonly queues: QueueService) {}

  async onApplicationBootstrap(): Promise<void> {
    // Independently: a failed removal must not leave the refresh unregistered.
    await this.register(
      OPEN_WINDOW_REFRESH_SCHEDULER_ID,
      OPEN_WINDOW_REFRESH_CRON,
      INDEXER_JOBS.refreshOpenWindows,
      'open-window refresh',
    );
    await this.removeRetiredRelatedQueriesSchedule();
  }

  /**
   * Idempotent: `removeJobScheduler` answers `false` once it is gone, so every
   * later boot is a no-op. A failure is logged and never stops boot, like a
   * registration; the processor drops any job the schedule still creates.
   */
  private async removeRetiredRelatedQueriesSchedule(): Promise<void> {
    try {
      const removed = await this.queues
        .queueFor('indexer')
        .removeJobScheduler(RELATED_QUERIES_SCHEDULER_ID);
      if (removed) {
        this.logger.log(
          `removed the retired ${RELATED_QUERIES_SCHEDULER_ID} schedule; the build runs on search-discovery`,
        );
      }
    } catch (error) {
      this.logger.error(
        `could not remove the retired ${RELATED_QUERIES_SCHEDULER_ID} schedule; retried on the next boot: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /** One schedule, upserted. A failure is logged and never stops boot. */
  private async register(
    id: string,
    pattern: string,
    name: string,
    description: string,
  ): Promise<void> {
    try {
      await this.queues
        .queueFor('indexer')
        .upsertJobScheduler(id, { pattern, tz: 'UTC' }, { name });

      this.logger.log(`${description} scheduled "${pattern}" (UTC)`);
    } catch (error) {
      this.logger.error(
        `could not register the ${description}; it will be retried on the next boot: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
