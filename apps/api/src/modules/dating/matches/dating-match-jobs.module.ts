/**
 * The `dating-match` worker (P67 · `DATE-4`; PDD §10 "delayed jobs").
 *
 * Imported by `api-worker.module.ts` alone — the `EventJobsModule`
 * arrangement: `DatingModule` is in every process that serves or erases,
 * and the processor must not be. `BullModule.registerQueue` here is what
 * makes `@Processor()` an actual BullMQ worker; without it every delayed
 * expiry waits forever and nothing says so (CLAUDE.md, Notifications).
 *
 * A job name this worker does not know is a **failure**, not a silent
 * success — the rule P48 established for a shared queue.
 */

import { BullModule, Processor } from '@nestjs/bullmq';
import { Injectable, Logger, Module } from '@nestjs/common';
import type { Job } from 'bullmq';

import { JeigerWorkerHost } from '../../../infra/queue/base.processor.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { DatingModule } from '../dating.module.js';
import {
  DATING_MATCH_QUEUE,
  MATCH_EXPIRE_JOB,
  MATCH_EXPIRING_JOB,
  type MatchExpireJob,
  type MatchExpiringJob,
} from './match.jobs.js';
import { MatchService } from './match.service.js';

@Injectable()
@Processor(DATING_MATCH_QUEUE)
export class DatingMatchProcessor extends JeigerWorkerHost<
  MatchExpireJob | MatchExpiringJob | undefined
> {
  protected readonly queue = DATING_MATCH_QUEUE;
  private readonly log = new Logger(DatingMatchProcessor.name);

  constructor(
    queues: QueueService,
    private readonly matches: MatchService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<MatchExpireJob | MatchExpiringJob | undefined>): Promise<void> {
    if (job.name === MATCH_EXPIRE_JOB && job.data !== undefined) {
      const outcome = await this.matches.expire(job.data);
      this.log.debug(`expire ${job.id ?? '?'}: ${outcome}`);
      return;
    }
    if (job.name === MATCH_EXPIRING_JOB && job.data !== undefined) {
      const outcome = await this.matches.remindExpiring(job.data as MatchExpiringJob);
      this.log.debug(`expiring notice ${job.id ?? '?'}: ${outcome}`);
      return;
    }
    throw new Error(`${DATING_MATCH_QUEUE} received an unknown job name: ${job.name}`);
  }
}

@Module({
  imports: [DatingModule, BullModule.registerQueue({ name: DATING_MATCH_QUEUE })],
  providers: [DatingMatchProcessor],
})
export class DatingMatchJobsModule {}
