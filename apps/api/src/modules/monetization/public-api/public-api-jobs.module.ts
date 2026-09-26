/**
 * The public API's queue (P91 · `MON-3`), drained by `api-worker` alone.
 *
 * - `public-api-flush` (`public_api.flush_cron`, minutely) — copy the Redis call
 *   counters into `api_usage_daily`;
 * - `public-api-rollup` (`public_api.rollup_cron`, hourly) — flush what is left,
 *   then recompute each application's month and close the months that ended
 *   (and, P91b, tell billing members about usage thresholds reached);
 * - `public-api-billing` (`public_api.billing_cron`, hourly, P91b) — invoice the
 *   closed months, charge them, reconcile charges in flight;
 * - `public-api-abuse-scan` (`public_api.abuse_scan_cron`, hourly, P91b) — the
 *   burst and scrape detectors, which ask nothing while no threshold is set.
 *
 * The ads shape (P79): a scheduler upserts both at boot, a failure to do so is
 * logged and retried on the next boot, and a job name this worker does not know
 * is a producer bug that fails (P48).
 */

import { BullModule, Processor } from '@nestjs/bullmq';
import { Injectable, Logger, Module, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job } from 'bullmq';

import { JeigerWorkerHost } from '../../../infra/queue/base.processor.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { ApiAbuseScanService } from './abuse/api-abuse-scan.service.js';
import { ApiInvoiceService } from './billing/api-invoice.service.js';
import {
  METER_FLUSH_BATCH,
  PUBLIC_API_ABUSE_SCAN_JOB,
  PUBLIC_API_ABUSE_SCAN_SCHEDULER_ID,
  PUBLIC_API_BILLING_JOB,
  PUBLIC_API_BILLING_SCHEDULER_ID,
  PUBLIC_API_FLUSH_JOB,
  PUBLIC_API_FLUSH_SCHEDULER_ID,
  PUBLIC_API_QUEUE,
  PUBLIC_API_ROLLUP_JOB,
  PUBLIC_API_ROLLUP_SCHEDULER_ID,
} from './public-api.constants.js';
import { PublicApiBillingModule } from './public-api-billing.module.js';
import { PublicApiDataModule } from './public-api-data.module.js';
import { MeterService } from './usage/meter.service.js';
import { UsageAlertService } from './usage/usage-alert.service.js';
import { UsageRollupService } from './usage/usage-rollup.service.js';

export interface PublicApiJobResult {
  readonly job: string;
  readonly count: number;
}

@Injectable()
@Processor(PUBLIC_API_QUEUE)
export class PublicApiProcessor extends JeigerWorkerHost<undefined, PublicApiJobResult> {
  protected readonly queue = PUBLIC_API_QUEUE;

  constructor(
    queues: QueueService,
    private readonly meter: MeterService,
    private readonly rollup: UsageRollupService,
    private readonly invoices: ApiInvoiceService,
    private readonly abuse: ApiAbuseScanService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<undefined>): Promise<PublicApiJobResult> {
    const now = new Date();
    if (job.name === PUBLIC_API_FLUSH_JOB) {
      const flushed = await this.meter.flush(METER_FLUSH_BATCH);
      if (flushed.more) {
        await this.queues.add(PUBLIC_API_QUEUE, PUBLIC_API_FLUSH_JOB, undefined, {
          idempotencyKey: `${PUBLIC_API_FLUSH_JOB}:more:${String(Math.floor(now.getTime() / 1000))}`,
        });
      }
      return { job: job.name, count: flushed.flushed };
    }
    if (job.name === PUBLIC_API_ROLLUP_JOB) {
      // Copy the last counters first, so the rollup sees every served call.
      let more = true;
      while (more) {
        // oxlint-disable-next-line no-await-in-loop -- drain the dirty set before rolling up.
        more = (await this.meter.flush(METER_FLUSH_BATCH)).more;
      }
      const result = await this.rollup.run(now);
      return { job: job.name, count: result.written };
    }
    if (job.name === PUBLIC_API_BILLING_JOB) {
      const result = await this.invoices.run(now);
      return { job: job.name, count: result.raised + result.charged + result.reconciled };
    }
    if (job.name === PUBLIC_API_ABUSE_SCAN_JOB) {
      // Copy the latest signals first, so the scan sees this minute's refusals.
      let more = true;
      while (more) {
        // oxlint-disable-next-line no-await-in-loop -- drain the dirty set before scanning.
        more = (await this.meter.flush(METER_FLUSH_BATCH)).more;
      }
      const result = await this.abuse.scan(now);
      return { job: job.name, count: result.findings };
    }
    throw new Error(`${PUBLIC_API_QUEUE} received an unknown job name: ${job.name}`);
  }
}

@Injectable()
export class PublicApiScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(PublicApiScheduler.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.schedule(
      PUBLIC_API_FLUSH_SCHEDULER_ID,
      PUBLIC_API_FLUSH_JOB,
      'public_api.flush_cron',
    );
    await this.schedule(
      PUBLIC_API_ROLLUP_SCHEDULER_ID,
      PUBLIC_API_ROLLUP_JOB,
      'public_api.rollup_cron',
    );
    await this.schedule(
      PUBLIC_API_BILLING_SCHEDULER_ID,
      PUBLIC_API_BILLING_JOB,
      'public_api.billing_cron',
    );
    await this.schedule(
      PUBLIC_API_ABUSE_SCAN_SCHEDULER_ID,
      PUBLIC_API_ABUSE_SCAN_JOB,
      'public_api.abuse_scan_cron',
    );
  }

  private async schedule(
    id: string,
    name: string,
    key:
      | 'public_api.flush_cron'
      | 'public_api.rollup_cron'
      | 'public_api.billing_cron'
      | 'public_api.abuse_scan_cron',
  ): Promise<void> {
    try {
      const pattern = await this.config.get(key);
      await this.queues
        .queueFor(PUBLIC_API_QUEUE)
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
  imports: [
    BullModule.registerQueue({ name: PUBLIC_API_QUEUE }),
    PublicApiDataModule,
    PublicApiBillingModule,
  ],
  providers: [
    PublicApiProcessor,
    PublicApiScheduler,
    MeterService,
    UsageRollupService,
    UsageAlertService,
    ApiAbuseScanService,
  ],
})
export class PublicApiJobsModule {}
