/**
 * Registers the daily re-expansion of opening hours (`SRCH-3`).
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
 * **A failure to register does not stop boot.** The rule every store follows.
 * The cost of a missed registration is bounded: the margin is two days and the
 * schedule is daily, so one missed run changes nothing at all.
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

@Injectable()
export class IndexerScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(IndexerScheduler.name);

  constructor(private readonly queues: QueueService) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      await this.queues
        .queueFor('indexer')
        .upsertJobScheduler(
          OPEN_WINDOW_REFRESH_SCHEDULER_ID,
          { pattern: OPEN_WINDOW_REFRESH_CRON, tz: 'UTC' },
          { name: INDEXER_JOBS.refreshOpenWindows },
        );

      this.logger.log(
        `open-window refresh scheduled "${OPEN_WINDOW_REFRESH_CRON}" (UTC)`,
      );
    } catch (error) {
      this.logger.error(
        'could not register the open-window refresh; it will be retried on the next boot: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
