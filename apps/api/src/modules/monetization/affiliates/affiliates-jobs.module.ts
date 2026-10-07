/**
 * The affiliate program's background work, for `api-worker` alone
 * (TASK-106c, TASK-106i). It imports `AffiliatesModule` — static, so the
 * instance is the one the root already built — which also brings the
 * data-rights contributor into the process erasure runs in, and adds:
 *
 * - the `gift.updated` listener that attributes and reverses conversions
 *   (P106c);
 * - the `affiliates` queue's one job, `affiliate-payouts`
 *   (`affiliates.payout_cron`, hourly, P106i): decide what each partner is
 *   owed, then pay every payout not yet paid.
 *
 * The partners queue's shape (P106b): the scheduler upserts at boot, a failure
 * to do so is logged and retried on the next boot, and a job name this worker
 * does not know is a producer bug that fails (P48).
 */

import { BullModule, Processor } from '@nestjs/bullmq';
import { Injectable, Logger, Module, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job } from 'bullmq';

import { JeigerWorkerHost } from '../../../infra/queue/base.processor.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { AffiliateGiftsListener } from './affiliate-gifts.listener.js';
import { AffiliatePayoutsService } from './affiliate-payouts.service.js';
import {
  AFFILIATE_PAYOUT_JOB,
  AFFILIATE_PAYOUT_SCHEDULER_ID,
  AFFILIATES_QUEUE,
} from './affiliates.constants.js';
import { AffiliatesModule } from './affiliates.module.js';

export interface AffiliatesJobResult {
  readonly job: string;
  readonly count: number;
}

@Injectable()
@Processor(AFFILIATES_QUEUE)
export class AffiliatesProcessor extends JeigerWorkerHost<undefined, AffiliatesJobResult> {
  protected readonly queue = AFFILIATES_QUEUE;

  constructor(
    queues: QueueService,
    private readonly payouts: AffiliatePayoutsService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<undefined>): Promise<AffiliatesJobResult> {
    if (job.name === AFFILIATE_PAYOUT_JOB) {
      const result = await this.payouts.run(new Date());
      return { job: job.name, count: result.made + result.paid };
    }
    throw new Error(`${AFFILIATES_QUEUE} received an unknown job name: ${job.name}`);
  }
}

@Injectable()
export class AffiliatesScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(AffiliatesScheduler.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const pattern = await this.config.get('affiliates.payout_cron');
      await this.queues
        .queueFor(AFFILIATES_QUEUE)
        .upsertJobScheduler(
          AFFILIATE_PAYOUT_SCHEDULER_ID,
          { pattern, tz: 'UTC' },
          { name: AFFILIATE_PAYOUT_JOB },
        );
      this.logger.log(`${AFFILIATE_PAYOUT_JOB} scheduled "${pattern}" (UTC)`);
    } catch (error) {
      this.logger.error(
        `could not register ${AFFILIATE_PAYOUT_JOB}; it will be retried on the next boot: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}

@Module({
  imports: [BullModule.registerQueue({ name: AFFILIATES_QUEUE }), AffiliatesModule],
  providers: [AffiliateGiftsListener, AffiliatesProcessor, AffiliatesScheduler],
})
export class AffiliatesJobsModule {}
