/**
 * The `services` worker (P84b · `AI-1`, `INB-1`; ADR-097).
 *
 * Imported by `api-worker.module.ts` alone — the `BusinessPostJobsModule`
 * arrangement, so that `api-core` and the indexer hold no BullMQ worker open
 * and neither is the process that calls a vendor.
 *
 * Unlike `BusinessPostJobsModule` it **does** import its module, and that is
 * not an inconsistency: P64's hazard is a `forRoot({...})` dynamic module,
 * which Nest keys on its metadata, so importing one with different options
 * builds a second graph. `ServicesModule` is static, so this resolves to the
 * cached instance and `LeadSummaryService` is a single provider. It is not
 * `@Global()`, which is why the import is needed at all.
 *
 * A job name this worker does not know is a **failure**, not a silent success
 * (the P48 rule).
 */

import { BullModule, Processor } from '@nestjs/bullmq';
import { Logger, Module } from '@nestjs/common';
import type { Job } from 'bullmq';

import { ServicesModule } from './services.module.js';
import { JeigerWorkerHost } from '../../infra/queue/base.processor.js';
import { QueueService } from '../../infra/queue/queue.service.js';
import {
  LEAD_SUMMARY_JOB,
  SERVICES_QUEUE,
  type LeadSummaryJob,
} from './leads/lead-summary.jobs.js';
import { LeadSummaryService } from './leads/lead-summary.service.js';

type ServicesJob = LeadSummaryJob | undefined;

@Processor(SERVICES_QUEUE)
export class ServicesProcessor extends JeigerWorkerHost<ServicesJob> {
  protected readonly queue = SERVICES_QUEUE;
  private readonly log = new Logger(ServicesProcessor.name);

  constructor(
    private readonly summaries: LeadSummaryService,
    queues: QueueService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<ServicesJob>): Promise<void> {
    if (job.name === LEAD_SUMMARY_JOB && job.data !== undefined) {
      const outcome = await this.summaries.summarise(job.data.leadId);
      this.log.debug(`lead summary ${job.data.leadId}: ${outcome}`);
      return;
    }

    throw new Error(`${SERVICES_QUEUE} received an unknown job name: ${job.name}`);
  }
}

@Module({
  imports: [ServicesModule, BullModule.registerQueue({ name: SERVICES_QUEUE })],
  providers: [ServicesProcessor],
})
export class ServicesJobsModule {}
