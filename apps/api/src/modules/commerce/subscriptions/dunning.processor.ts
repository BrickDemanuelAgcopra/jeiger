/**
 * The `billing` queue's worker — one dunning retry per job (`PLAN-3`).
 *
 * Registered only in `api-worker` (`CommerceModule.forRoot({processors: true})`),
 * because PDD §16 keeps background work out of `api-core` and because a
 * schedule registered by twenty API replicas for work none of them drains is a
 * queue that fills up silently.
 *
 * **It is idempotent and it re-checks before acting.** `JeigerWorkerHost`
 * requires the first; the second is what makes a delayed job safe: a week can
 * pass between scheduling and running, and in that time the subscriber may have
 * paid, cancelled or snoozed. `DunningService.retry` compares the job's attempt
 * number against the row before it touches Stripe, so a stale job is a no-op
 * rather than a charge nobody expected.
 *
 * **A declined card is not a job failure.** `retry` swallows the provider
 * error, and this processor therefore rarely fails — which is correct: the
 * outcome of a retry arrives as a webhook, and letting BullMQ retry the *job*
 * would attempt the same card again in a second, outside the schedule an
 * operator configured. What does reach the dead-letter queue is a retry that
 * could not even be attempted — an unreachable database — which is a thing an
 * operator should see.
 */

import { Processor } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { Job } from 'bullmq';

import { JeigerWorkerHost } from '../../../infra/queue/base.processor.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { DUNNING_JOB, DunningService, type DunningJob } from './dunning.service.js';
import { ORGANIZER_SEAT_SWEEP_JOB } from './organizer-seats.jobs.js';
import { OrganizerSeatsService } from './organizer-seats.service.js';

@Injectable()
@Processor('billing')
export class DunningProcessor extends JeigerWorkerHost<DunningJob> {
  protected readonly queue = 'billing' as const;

  constructor(
    queues: QueueService,
    private readonly dunning: DunningService,
    private readonly seats: OrganizerSeatsService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<DunningJob>): Promise<void> {
    switch (job.name) {
      case DUNNING_JOB:
        await this.dunning.retry(job.data);
        return;
      // TASK-092f · the daily per-group recount shares this queue.
      case ORGANIZER_SEAT_SWEEP_JOB: {
        const { accounts, failed } = await this.seats.sweep();
        this.logger.log(`per-group recount: ${accounts} account(s), ${failed} failed`);
        return;
      }
      default:
        // A job name this worker does not know is a producer bug: fail it (P48).
        throw new Error(`billing received an unknown job name: ${job.name}`);
    }
  }
}
