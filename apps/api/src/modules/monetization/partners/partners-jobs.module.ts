/**
 * The Certified Partner Program's background work, for `api-worker` alone
 * (TASK-106a, TASK-106b). It imports `PartnersModule` — static, so the instance
 * is the one the root already built — and adds:
 *
 * - the `service_lead.updated` listener that opens referred jobs (P106a);
 * - the `partners` queue's one job, `partner-billing` (`partners.billing_cron`,
 *   hourly, P106b): raise this month's statements, charge them, reconcile
 *   charges in flight.
 *
 * The public API's shape (P91b): the scheduler upserts at boot, a failure to do
 * so is logged and retried on the next boot, and a job name this worker does
 * not know is a producer bug that fails (P48).
 */

import { BullModule, Processor } from '@nestjs/bullmq';
import { Injectable, Logger, Module, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job } from 'bullmq';

import { JeigerWorkerHost } from '../../../infra/queue/base.processor.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { PartnerStatementsService } from './billing/partner-statements.service.js';
import {
  PARTNER_BILLING_JOB,
  PARTNER_BILLING_SCHEDULER_ID,
  PARTNERS_QUEUE,
} from './partners.constants.js';
import { PartnersModule } from './partners.module.js';
import { ReferralJobsListener } from './referral-jobs.listener.js';

export interface PartnersJobResult {
  readonly job: string;
  readonly count: number;
}

@Injectable()
@Processor(PARTNERS_QUEUE)
export class PartnersProcessor extends JeigerWorkerHost<undefined, PartnersJobResult> {
  protected readonly queue = PARTNERS_QUEUE;

  constructor(
    queues: QueueService,
    private readonly statements: PartnerStatementsService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<undefined>): Promise<PartnersJobResult> {
    if (job.name === PARTNER_BILLING_JOB) {
      const result = await this.statements.run(new Date());
      return { job: job.name, count: result.raised + result.charged + result.reconciled };
    }
    throw new Error(`${PARTNERS_QUEUE} received an unknown job name: ${job.name}`);
  }
}

@Injectable()
export class PartnersScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(PartnersScheduler.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const pattern = await this.config.get('partners.billing_cron');
      await this.queues
        .queueFor(PARTNERS_QUEUE)
        .upsertJobScheduler(
          PARTNER_BILLING_SCHEDULER_ID,
          { pattern, tz: 'UTC' },
          { name: PARTNER_BILLING_JOB },
        );
      this.logger.log(`${PARTNER_BILLING_JOB} scheduled "${pattern}" (UTC)`);
    } catch (error) {
      this.logger.error(
        `could not register ${PARTNER_BILLING_JOB}; it will be retried on the next boot: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}

@Module({
  imports: [BullModule.registerQueue({ name: PARTNERS_QUEUE }), PartnersModule],
  providers: [ReferralJobsListener, PartnersProcessor, PartnersScheduler],
})
export class PartnersJobsModule {}
