/**
 * SDK licensing's queue (TASK-107c · `MON-4`; ADR-172 §5), drained by
 * `api-worker` alone.
 *
 * - `sdk-flush` (`sdk.flush_cron`, minutely) — copy the Redis engine-call
 *   counters into `sdk_usage_daily`;
 * - `sdk-rollup` (`sdk.rollup_cron`, hourly) — flush what is left, then
 *   recompute each licence's month per engine and close the months that ended;
 * - `sdk-billing` (`sdk.billing_cron`, hourly, TASK-107d) — raise each ended
 *   month's invoice, charge every pending bill, reconcile charges in flight.
 *
 * The public API's shape (P91): a scheduler upserts both at boot, a failure to
 * do so is logged and retried on the next boot, and a job name this worker
 * does not know is a producer bug that fails (P48).
 */

import { BullModule, Processor } from '@nestjs/bullmq';
import { Injectable, Logger, Module, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job } from 'bullmq';

import { JeigerWorkerHost } from '../../../infra/queue/base.processor.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { SdkInvoicesService } from './billing/sdk-invoices.service.js';
import { SdkMeterService } from './gateway/sdk-meter.service.js';
import { SdkDataModule } from './sdk-data.module.js';
import { SdkUsageService } from './sdk-usage.service.js';
import {
  SDK_BILLING_JOB,
  SDK_BILLING_SCHEDULER_ID,
  SDK_FLUSH_JOB,
  SDK_FLUSH_SCHEDULER_ID,
  SDK_METER_FLUSH_BATCH,
  SDK_QUEUE,
  SDK_ROLLUP_JOB,
  SDK_ROLLUP_SCHEDULER_ID,
} from './sdk.constants.js';

export interface SdkJobResult {
  readonly job: string;
  readonly count: number;
}

@Injectable()
@Processor(SDK_QUEUE)
export class SdkProcessor extends JeigerWorkerHost<undefined, SdkJobResult> {
  protected readonly queue = SDK_QUEUE;

  constructor(
    queues: QueueService,
    private readonly meter: SdkMeterService,
    private readonly usage: SdkUsageService,
    private readonly invoices: SdkInvoicesService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<undefined>): Promise<SdkJobResult> {
    const now = new Date();
    if (job.name === SDK_FLUSH_JOB) {
      const flushed = await this.meter.flush(SDK_METER_FLUSH_BATCH);
      if (flushed.more) {
        await this.queues.add(SDK_QUEUE, SDK_FLUSH_JOB, undefined, {
          idempotencyKey: `${SDK_FLUSH_JOB}:more:${String(Math.floor(now.getTime() / 1000))}`,
        });
      }
      return { job: job.name, count: flushed.flushed };
    }
    if (job.name === SDK_ROLLUP_JOB) {
      // Copy the last counters first, so the rollup sees every served call.
      let more = true;
      while (more) {
        // oxlint-disable-next-line no-await-in-loop -- drain the dirty set before rolling up.
        more = (await this.meter.flush(SDK_METER_FLUSH_BATCH)).more;
      }
      const result = await this.usage.run(now);
      return { job: job.name, count: result.written };
    }
    if (job.name === SDK_BILLING_JOB) {
      const result = await this.invoices.run(now);
      return { job: job.name, count: result.raised + result.charged + result.reconciled };
    }
    throw new Error(`${SDK_QUEUE} received an unknown job name: ${job.name}`);
  }
}

@Injectable()
export class SdkScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(SdkScheduler.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.schedule(SDK_FLUSH_SCHEDULER_ID, SDK_FLUSH_JOB, 'sdk.flush_cron');
    await this.schedule(SDK_ROLLUP_SCHEDULER_ID, SDK_ROLLUP_JOB, 'sdk.rollup_cron');
    await this.schedule(SDK_BILLING_SCHEDULER_ID, SDK_BILLING_JOB, 'sdk.billing_cron');
  }

  private async schedule(
    id: string,
    name: string,
    key: 'sdk.flush_cron' | 'sdk.rollup_cron' | 'sdk.billing_cron',
  ): Promise<void> {
    try {
      const pattern = await this.config.get(key);
      await this.queues
        .queueFor(SDK_QUEUE)
        .upsertJobScheduler(id, { pattern, tz: 'UTC' }, { name });
      this.logger.log(`${name} scheduled "${pattern}" (UTC)`);
    } catch (error) {
      this.logger.error(
        `could not register ${name}; it will be retried on the next boot: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}

@Module({
  imports: [BullModule.registerQueue({ name: SDK_QUEUE }), SdkDataModule],
  providers: [SdkProcessor, SdkScheduler, SdkMeterService, SdkUsageService, SdkInvoicesService],
})
export class SdkJobsModule {}
