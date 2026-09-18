/**
 * The `verification` worker (P70 · `VER-1`).
 *
 * Imported by `api-worker.module.ts` alone — the `EventJobsModule`
 * arrangement: `TrustModule` is in every process that serves or erases, and
 * the processor must not be. `BullModule.registerQueue` here is what makes
 * `@Processor()` an actual BullMQ worker; without it every selfie waits in
 * `processing` for ever and nothing says so (CLAUDE.md, Notifications).
 *
 * A job name this worker does not know is a **failure**, not a silent
 * success — the rule P48 established for a shared queue.
 */

import { BullModule, Processor } from '@nestjs/bullmq';
import { Injectable, Logger, Module } from '@nestjs/common';
import type { Job } from 'bullmq';

import { JeigerWorkerHost } from '../../infra/queue/base.processor.js';
import { QueueService } from '../../infra/queue/queue.service.js';
import { PersonVerificationService } from './verification/person-verification.service.js';
import {
  PHOTO_COMPARE_JOB,
  VERIFICATION_QUEUE,
  type PhotoCompareJob,
} from './verification/verification.jobs.js';

@Injectable()
@Processor(VERIFICATION_QUEUE)
export class VerificationProcessor extends JeigerWorkerHost<PhotoCompareJob | undefined> {
  protected readonly queue = VERIFICATION_QUEUE;
  private readonly log = new Logger(VerificationProcessor.name);

  constructor(
    queues: QueueService,
    private readonly verification: PersonVerificationService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<PhotoCompareJob | undefined>): Promise<void> {
    if (job.name === PHOTO_COMPARE_JOB && job.data !== undefined) {
      const outcome = await this.verification.compare(job.data);
      this.log.debug(`photo compare ${job.id ?? '?'}: ${outcome}`);
      return;
    }
    throw new Error(`${VERIFICATION_QUEUE} received an unknown job name: ${job.name}`);
  }
}

@Module({
  imports: [BullModule.registerQueue({ name: VERIFICATION_QUEUE })],
  providers: [VerificationProcessor],
})
export class TrustJobsModule {}
