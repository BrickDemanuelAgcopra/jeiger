/**
 * The rollups' schedule (P89 · `ANA-1`) — imported by `api-worker.module.ts`
 * alone, the `ContentJobsModule` arrangement: `AnalyticsModule` is in every
 * composition root, and a `@Processor()` in it would make all of them drain
 * the queue.
 *
 * | queue | job | schedule | does |
 * |---|---|---|---|
 * | `analytics` | `hourly` | `analytics.hourly_cron` | rolls the previous UTC hour of the event stream |
 * | `analytics` | `nightly` | `analytics.nightly_cron` | recomputes the last `analytics.recompute_days` days from every source |
 *
 * Both are safe to run twice or late — every write is a replace of the
 * source's own rows for a bucket — so a redelivered job or an overlapping
 * manual run changes nothing. A job name the queue does not know **fails**
 * rather than completing (the P48 rule), and a schedule that cannot be
 * registered is logged and does not stop boot.
 */

import { BullModule, Processor } from '@nestjs/bullmq';
import { Injectable, Logger, Module, type OnApplicationBootstrap } from '@nestjs/common';
import { UnrecoverableError, type Job } from 'bullmq';

import { JeigerWorkerHost } from '../../infra/queue/base.processor.js';
import { QueueService } from '../../infra/queue/queue.service.js';
import { ConfigStore } from '../config/config-store.service.js';
import { NightlyRollupService } from './rollup/nightly-rollup.service.js';
import { StreamRollupService } from './rollup/stream-rollup.service.js';

export const ANALYTICS_QUEUE = 'analytics' as const;
export const ANALYTICS_HOURLY_JOB = 'hourly';
export const ANALYTICS_NIGHTLY_JOB = 'nightly';
const HOURLY_SCHEDULER_ID = 'analytics-hourly:v1';
const NIGHTLY_SCHEDULER_ID = 'analytics-nightly:v1';
const HOUR_MS = 3_600_000;

/** The start of the UTC hour before the one `now` is in. */
export function previousHourStart(now: Date): Date {
  return new Date(Math.floor(now.getTime() / HOUR_MS) * HOUR_MS - HOUR_MS);
}

@Injectable()
@Processor(ANALYTICS_QUEUE)
export class AnalyticsProcessor extends JeigerWorkerHost<unknown, unknown> {
  protected readonly queue = ANALYTICS_QUEUE;

  private readonly log = new Logger(AnalyticsProcessor.name);

  constructor(
    queues: QueueService,
    private readonly stream: StreamRollupService,
    private readonly nightly: NightlyRollupService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<unknown>): Promise<unknown> {
    const now = new Date();
    switch (job.name) {
      case ANALYTICS_HOURLY_JOB: {
        const hour = previousHourStart(now);
        const facts = await this.stream.rollHour(hour, now);
        this.log.log(`rolled ${hour.toISOString()}: ${facts} facts`);
        return { hour: hour.toISOString(), facts };
      }
      case ANALYTICS_NIGHTLY_JOB: {
        const outcomes = await this.nightly.runRecent(now);
        return { days: outcomes };
      }
      default: {
        throw new UnrecoverableError(`the analytics queue has no handler for job "${job.name}"`);
      }
    }
  }
}

@Injectable()
export class AnalyticsJobsScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(AnalyticsJobsScheduler.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.schedule(HOURLY_SCHEDULER_ID, 'analytics.hourly_cron', ANALYTICS_HOURLY_JOB);
    await this.schedule(NIGHTLY_SCHEDULER_ID, 'analytics.nightly_cron', ANALYTICS_NIGHTLY_JOB);
  }

  private async schedule(
    id: string,
    key: 'analytics.hourly_cron' | 'analytics.nightly_cron',
    name: string,
  ): Promise<void> {
    try {
      const pattern = await this.config.get(key);
      await this.queues
        .queueFor(ANALYTICS_QUEUE)
        .upsertJobScheduler(id, { pattern, tz: 'UTC' }, { name });
      this.logger.log(`analytics ${name} scheduled "${pattern}" (UTC)`);
    } catch (error) {
      this.logger.error(
        `could not register the analytics ${name} schedule; it will be retried on the next boot: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}

@Module({
  imports: [BullModule.registerQueue({ name: ANALYTICS_QUEUE })],
  providers: [AnalyticsProcessor, AnalyticsJobsScheduler],
})
export class AnalyticsJobsModule {}
