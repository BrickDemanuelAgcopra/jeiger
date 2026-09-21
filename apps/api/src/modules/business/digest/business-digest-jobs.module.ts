/**
 * The `business-digest` worker (P84b · `AI-1`, `BIZ-6`; ADR-097).
 *
 * Imported by `api-worker.module.ts` alone — the `BusinessPostJobsModule`
 * arrangement, and here it is load-bearing twice over: `BusinessModule` is in
 * `api-core` and in the indexer, neither of which should hold a BullMQ worker
 * open, and neither of which should be the process that calls a vendor.
 *
 * **It imports nothing.** `BusinessModule` is `@Global()` and exports what this
 * needs, so importing `BusinessModule.forRoot(...)` here would key a *second*
 * dynamic module on different metadata (P64) — a second `@Processor`, a second
 * search contributor, a second media-owner registration.
 *
 * A job name this worker does not know is a **failure**, not a silent success
 * (the P48 rule). The sweep is registered at boot; a failure to register it is
 * logged and never fatal.
 */

import { BullModule, Processor } from '@nestjs/bullmq';
import { Injectable, Logger, Module, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job } from 'bullmq';

import { JeigerWorkerHost } from '../../../infra/queue/base.processor.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { BusinessDigestService } from './business-digest.service.js';
import {
  BUSINESS_DIGEST_QUEUE,
  DIGEST_REBUILD_JOB,
  DIGEST_SWEEP_JOB,
  DIGEST_SWEEP_SCHEDULER_ID,
  type DigestRebuildJob,
} from './business-digest.jobs.js';

type BusinessDigestJob = DigestRebuildJob | undefined;

@Processor(BUSINESS_DIGEST_QUEUE)
export class BusinessDigestProcessor extends JeigerWorkerHost<BusinessDigestJob> {
  protected readonly queue = BUSINESS_DIGEST_QUEUE;
  private readonly log = new Logger(BusinessDigestProcessor.name);

  constructor(
    private readonly digests: BusinessDigestService,
    private readonly config: ConfigStore,
    queues: QueueService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<BusinessDigestJob>): Promise<void> {
    const now = new Date();

    if (job.name === DIGEST_REBUILD_JOB && job.data !== undefined) {
      const { businessId } = job.data;
      const outcome = await this.digests.rebuild(businessId, now);
      this.log.debug(`digest ${businessId}: ${outcome}`);
      return;
    }

    if (job.name === DIGEST_SWEEP_JOB) {
      const max = await this.config.get('business.ai_digest_sweep_max');
      const { written, withdrawn } = await this.digests.sweep(now, max);
      this.log.log(
        `business digest sweep: ${String(written)} rewritten, ${String(withdrawn)} withdrawn`,
      );
      return;
    }

    throw new Error(`${BUSINESS_DIGEST_QUEUE} received an unknown job name: ${job.name}`);
  }
}

/** Upserts the sweep's schedule at boot (the `BusinessPostSweepScheduler` rule). */
@Injectable()
export class BusinessDigestSweepScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(BusinessDigestSweepScheduler.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const pattern = await this.config.get('business.ai_digest_sweep_cron');
      await this.queues
        .queueFor(BUSINESS_DIGEST_QUEUE)
        .upsertJobScheduler(
          DIGEST_SWEEP_SCHEDULER_ID,
          { pattern, tz: 'UTC' },
          { name: DIGEST_SWEEP_JOB },
        );
      this.logger.log(`business digest sweep scheduled "${pattern}" (UTC)`);
    } catch (error) {
      this.logger.error(
        'could not register the business digest sweep; it will be retried on the next boot: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}

@Module({
  imports: [BullModule.registerQueue({ name: BUSINESS_DIGEST_QUEUE })],
  providers: [BusinessDigestProcessor, BusinessDigestSweepScheduler],
})
export class BusinessDigestJobsModule {}
