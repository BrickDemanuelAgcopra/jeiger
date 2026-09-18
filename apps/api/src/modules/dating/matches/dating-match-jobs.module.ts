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
import { DatingVisibilityService } from '../visibility/dating-visibility.service.js';
import {
  DATING_MATCH_QUEUE,
  INCOGNITO_RECHECK_JOB,
  MATCH_EXPIRE_JOB,
  MATCH_EXPIRING_JOB,
  SNOOZE_END_JOB,
  type IncognitoRecheckJob,
  type MatchExpireJob,
  type MatchExpiringJob,
  type SnoozeEndJob,
} from './match.jobs.js';
import { MatchService } from './match.service.js';

type DatingTimerJob = MatchExpireJob | MatchExpiringJob | SnoozeEndJob | IncognitoRecheckJob;

@Injectable()
@Processor(DATING_MATCH_QUEUE)
export class DatingMatchProcessor extends JeigerWorkerHost<DatingTimerJob | undefined> {
  protected readonly queue = DATING_MATCH_QUEUE;
  private readonly log = new Logger(DatingMatchProcessor.name);

  constructor(
    queues: QueueService,
    private readonly matches: MatchService,
    private readonly visibility: DatingVisibilityService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<DatingTimerJob | undefined>): Promise<void> {
    if (job.name === MATCH_EXPIRE_JOB && job.data !== undefined) {
      const outcome = await this.matches.expire(job.data as MatchExpireJob);
      this.log.debug(`expire ${job.id ?? '?'}: ${outcome}`);
      return;
    }
    if (job.name === MATCH_EXPIRING_JOB && job.data !== undefined) {
      const outcome = await this.matches.remindExpiring(job.data as MatchExpiringJob);
      this.log.debug(`expiring notice ${job.id ?? '?'}: ${outcome}`);
      return;
    }
    // P71 · `DATE-7`.
    if (job.name === SNOOZE_END_JOB && job.data !== undefined) {
      const outcome = await this.visibility.lapse(job.data as SnoozeEndJob);
      this.log.debug(`snooze end ${job.id ?? '?'}: ${outcome}`);
      return;
    }
    if (job.name === INCOGNITO_RECHECK_JOB && job.data !== undefined) {
      const outcome = await this.visibility.recheckIncognito(job.data as IncognitoRecheckJob);
      this.log.debug(`incognito re-check ${job.id ?? '?'}: ${outcome}`);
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
