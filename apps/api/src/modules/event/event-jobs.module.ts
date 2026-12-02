/**
 * The event module's background work (`EVT-8`, `EVT-9`; P49) — imported only by
 * `api-worker.module.ts`.
 *
 * `EventModule` is imported by `api-core`, `api-worker` and `indexer`, and a
 * `@Processor()` in it would make all three drain the queues. So the two workers
 * and the schedule that feeds them live here, in the one process meant to run
 * them — the `processors: true` split other modules make with `forRoot`, without
 * turning `EventModule` into a dynamic module the indexer would also have to
 * configure.
 *
 * | queue | worker | schedule |
 * |---|---|---|
 * | `event-series` | `SeriesMaterialiseProcessor` | `event.recurrence_materialise_cron` |
 * | `calendar-sync` | `CalendarSyncProcessor` | `calendar.sync_cron` |
 * | `event-content-retention` | `EventContentRetentionProcessor` | `event.content_retention_cron` (P50) |
 *
 * `BullModule.registerQueue` is what turns each `@Processor()` into a BullMQ
 * worker; without it every job waits for ever and nothing says so.
 */

import { BullModule } from '@nestjs/bullmq';
import { Injectable, Logger, Module, type OnApplicationBootstrap } from '@nestjs/common';

import { QueueService } from '../../infra/queue/queue.service.js';
import { ConfigStore } from '../config/config-store.service.js';
import {
  CALENDAR_RECONCILE_ALL_JOB,
  CALENDAR_SYNC_QUEUE,
  CALENDAR_SYNC_SCHEDULER_ID,
} from './calendar/google/calendar-sync.jobs.js';
import { CalendarSyncProcessor } from './calendar/google/calendar-sync.processor.js';
import {
  EVENT_SERIES_QUEUE,
  SERIES_MATERIALISE_JOB,
  SERIES_MATERIALISE_SCHEDULER_ID,
  SeriesMaterialiseProcessor,
} from './recurrence/series-materialise.processor.js';
import {
  OCCASION_CALL_OFF_JOB,
  OCCASION_CALL_OFF_QUEUE,
  OCCASION_CALL_OFF_SCHEDULER_ID,
  OccasionCallOffProcessor,
} from './occasion/occasion-call-off.processor.js';
import {
  EVENT_CONTENT_RETENTION_JOB,
  EVENT_CONTENT_RETENTION_QUEUE,
  EVENT_CONTENT_RETENTION_SCHEDULER_ID,
  EventContentRetentionProcessor,
} from './retention/event-content-retention.processor.js';

/**
 * Registers both schedules at boot, as `QuotaScheduler` does: an upsert under a
 * stable id is one schedule however many workers start, and **a failure to
 * register does not stop boot** — it is logged and the next restart tries again.
 */
@Injectable()
export class EventJobsScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(EventJobsScheduler.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const [seriesCron, syncCron, retentionCron, callOffCron] = await Promise.all([
        this.config.get('event.recurrence_materialise_cron'),
        this.config.get('calendar.sync_cron'),
        this.config.get('event.content_retention_cron'),
        this.config.get('event.occasion_call_off_cron'),
      ]);
      await this.queues
        .queueFor(EVENT_SERIES_QUEUE)
        .upsertJobScheduler(
          SERIES_MATERIALISE_SCHEDULER_ID,
          { pattern: seriesCron, tz: 'UTC' },
          { name: SERIES_MATERIALISE_JOB },
        );
      await this.queues
        .queueFor(CALENDAR_SYNC_QUEUE)
        .upsertJobScheduler(
          CALENDAR_SYNC_SCHEDULER_ID,
          { pattern: syncCron, tz: 'UTC' },
          { name: CALENDAR_RECONCILE_ALL_JOB },
        );
      await this.queues
        .queueFor(EVENT_CONTENT_RETENTION_QUEUE)
        .upsertJobScheduler(
          EVENT_CONTENT_RETENTION_SCHEDULER_ID,
          { pattern: retentionCron, tz: 'UTC' },
          { name: EVENT_CONTENT_RETENTION_JOB },
        );
      // TASK-251b: friendly games too short of players inside their call-off window.
      await this.queues
        .queueFor(OCCASION_CALL_OFF_QUEUE)
        .upsertJobScheduler(
          OCCASION_CALL_OFF_SCHEDULER_ID,
          { pattern: callOffCron, tz: 'UTC' },
          { name: OCCASION_CALL_OFF_JOB },
        );
      this.logger.log(
        `occurrences scheduled "${seriesCron}", calendar reconciliation "${syncCron}", ` +
          `content retention "${retentionCron}", game call-off "${callOffCron}" (UTC)`,
      );
    } catch (error) {
      this.logger.error(
        'could not register the event schedules; they will be retried on the next boot: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}

@Module({
  imports: [
    BullModule.registerQueue({ name: EVENT_SERIES_QUEUE }),
    BullModule.registerQueue({ name: CALENDAR_SYNC_QUEUE }),
    BullModule.registerQueue({ name: EVENT_CONTENT_RETENTION_QUEUE }),
    BullModule.registerQueue({ name: OCCASION_CALL_OFF_QUEUE }),
  ],
  providers: [
    SeriesMaterialiseProcessor,
    CalendarSyncProcessor,
    EventContentRetentionProcessor,
    OccasionCallOffProcessor,
    EventJobsScheduler,
  ],
})
export class EventJobsModule {}
