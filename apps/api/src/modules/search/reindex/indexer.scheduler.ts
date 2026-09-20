/**
 * Registers the indexer's two daily schedules: the re-expansion of opening
 * hours (`SRCH-3`) and, since P83e, the "People also search for" build
 * (`SRCH-4`).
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
 * The related-query build is here for the same three reasons and has the same
 * shape; what it does is `RelatedQueriesBuilder`'s, and why it runs in this
 * deployable rather than `api-core` is that it searches once per published
 * phrase and then compares every pair.
 *
 * **Only the indexer registers either.** `SearchModule` is imported with
 * `indexer: true` there and `false` in `api-core`, so an API replica never
 * creates a schedule for work it does not drain — a schedule with no worker is
 * a queue that fills up silently.
 *
 * **A failure to register does not stop boot**, and the two are registered
 * independently so one failing does not leave the other unregistered. The rule
 * every store follows, and the cost of a missed registration is bounded in
 * both cases: the hours refresh has a two-day margin against a daily schedule,
 * and a missed related build serves yesterday's relations for another day —
 * which is what the table already held and is never wrong, only stale.
 */

import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';

import { QueueService } from '../../../infra/queue/queue.service.js';
import {
  INDEXER_JOBS,
  OPEN_WINDOW_REFRESH_CRON,
  RELATED_QUERIES_CRON,
} from '../search.constants.js';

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
 * P83e · `SRCH-4` — the nightly "People also search for" build.
 *
 * Its own scheduler id beside the open-window refresh rather than a second job
 * on one schedule, because the two are unrelated work with unrelated failure
 * modes: a missed hours re-expansion has a two-day margin, and a missed related
 * build means yesterday's relations are served for another day. Neither should
 * be able to stop the other from being registered.
 */
export const RELATED_QUERIES_SCHEDULER_ID = 'search-related-queries:v1';

@Injectable()
export class IndexerScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(IndexerScheduler.name);

  constructor(private readonly queues: QueueService) {}

  async onApplicationBootstrap(): Promise<void> {
    // Registered independently, so one failing does not leave the other
    // unregistered — they are unrelated work and neither is the other's
    // precondition.
    await this.register(
      OPEN_WINDOW_REFRESH_SCHEDULER_ID,
      OPEN_WINDOW_REFRESH_CRON,
      INDEXER_JOBS.refreshOpenWindows,
      'open-window refresh',
    );
    await this.register(
      RELATED_QUERIES_SCHEDULER_ID,
      RELATED_QUERIES_CRON,
      INDEXER_JOBS.relatedQueries,
      'related-query build',
    );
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
