/**
 * The `brand-rev-share` queue (TASK-107i · `MON-4`; ADR-171): one job,
 * `brand-rev-share`, on a BullMQ job scheduler (`brand.rev_share_cron`,
 * hourly) — accrue every brand movement not yet decided, then decide and pay
 * what each brand's operator is owed, retrying failed transfers.
 *
 * Registered by `CommerceModule.forRoot({ processors: true })` alone, so only
 * `api-worker` creates the schedule it drains. The scheduler upserts at boot,
 * a failure to do so is logged and retried on the next boot, and a job name
 * this worker does not know is a producer bug that fails (P48).
 */

import { Processor } from '@nestjs/bullmq';
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job } from 'bullmq';

import { JeigerWorkerHost } from '../../../infra/queue/base.processor.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { BrandRevShareService, type BrandRevShareRunResult } from './brand-rev-share.service.js';

export const BRAND_REV_SHARE_QUEUE = 'brand-rev-share';
export const BRAND_REV_SHARE_JOB = 'brand-rev-share';
export const BRAND_REV_SHARE_SCHEDULER_ID = 'brand-rev-share:v1';

@Injectable()
@Processor(BRAND_REV_SHARE_QUEUE)
export class BrandRevShareProcessor extends JeigerWorkerHost<undefined, BrandRevShareRunResult> {
  protected readonly queue = BRAND_REV_SHARE_QUEUE;

  constructor(
    queues: QueueService,
    private readonly revShare: BrandRevShareService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<undefined>): Promise<BrandRevShareRunResult> {
    if (job.name !== BRAND_REV_SHARE_JOB) {
      throw new Error(`${BRAND_REV_SHARE_QUEUE} received an unknown job name: ${job.name}`);
    }
    const result = await this.revShare.run(new Date());
    this.logger.log(
      `brand rev-share: ${result.accrued} accrued, ${result.reversed} reversed, ` +
        `${result.made} payout(s) made, ${result.paid} paid`,
    );
    return result;
  }
}

@Injectable()
export class BrandRevShareScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(BrandRevShareScheduler.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const pattern = await this.config.get('brand.rev_share_cron');
      await this.queues
        .queueFor(BRAND_REV_SHARE_QUEUE)
        .upsertJobScheduler(
          BRAND_REV_SHARE_SCHEDULER_ID,
          { pattern, tz: 'UTC' },
          { name: BRAND_REV_SHARE_JOB },
        );
      this.logger.log(`${BRAND_REV_SHARE_JOB} scheduled "${pattern}" (UTC)`);
    } catch (error) {
      this.logger.error(
        `could not register ${BRAND_REV_SHARE_JOB}; it will be retried on the next boot: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
