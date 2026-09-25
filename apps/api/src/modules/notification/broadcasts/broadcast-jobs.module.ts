/**
 * The `broadcast` worker (P88a): one fan-out page per job.
 *
 * Imported by `api-worker.module.ts` alone — the `BusinessPostJobsModule`
 * arrangement. `BullModule.registerQueue` here is what makes `@Processor()` an
 * actual BullMQ worker; without it a broadcast waits forever and nothing says
 * so. It imports nothing else: `BroadcastService` is the `@Global()`
 * `BroadcastModule`'s export.
 *
 * A page that runs out of retries marks its broadcast `failed` — the one
 * outcome a sender would otherwise never learn of, since a broadcast whose
 * third page cannot be read looks, from the campaign list, exactly like one
 * that is still sending. A job name this worker does not know is a failure,
 * not a silent success (the P48 rule).
 */

import { BullModule, Processor } from '@nestjs/bullmq';
import { Logger, Module } from '@nestjs/common';
import type { Job } from 'bullmq';

import { isFinalAttempt, JeigerWorkerHost } from '../../../infra/queue/base.processor.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import {
  BROADCAST_FANOUT_JOB,
  BROADCAST_QUEUE,
  fanoutKey,
  type BroadcastFanoutJob,
} from './broadcast.jobs.js';
import { BroadcastService } from './broadcast.service.js';

@Processor(BROADCAST_QUEUE)
export class BroadcastProcessor extends JeigerWorkerHost<BroadcastFanoutJob | undefined> {
  protected readonly queue = BROADCAST_QUEUE;
  private readonly log = new Logger(BroadcastProcessor.name);

  constructor(
    private readonly broadcasts: BroadcastService,
    queues: QueueService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<BroadcastFanoutJob | undefined>): Promise<void> {
    if (job.name !== BROADCAST_FANOUT_JOB || job.data === undefined) {
      throw new Error(`${BROADCAST_QUEUE} received an unknown job name: ${job.name}`);
    }
    const data = job.data;
    try {
      const result = await this.broadcasts.fanOutPage(data, new Date());
      this.log.debug(
        `broadcast ${data.broadcastId} page ${String(data.page)}: ${String(result.addressed)} addressed`,
      );
      if (result.next !== null) {
        // Self-enqueued rather than looped, so a large audience is many short
        // jobs with their own retries instead of one that can die halfway.
        await this.queues.add<BroadcastFanoutJob>(
          BROADCAST_QUEUE,
          BROADCAST_FANOUT_JOB,
          result.next,
          {
            idempotencyKey: fanoutKey(result.next.broadcastId, result.next.page),
          },
        );
      }
    } catch (error) {
      if (isFinalAttempt(job, error)) {
        try {
          await this.broadcasts.markFailed(data.broadcastId, new Date());
        } catch (markError) {
          this.log.error(
            `could not mark broadcast ${data.broadcastId} failed: ${
              markError instanceof Error ? markError.message : String(markError)
            }`,
          );
        }
      }
      throw error;
    }
  }
}

@Module({
  imports: [BullModule.registerQueue({ name: BROADCAST_QUEUE })],
  providers: [BroadcastProcessor],
})
export class BroadcastJobsModule {}
