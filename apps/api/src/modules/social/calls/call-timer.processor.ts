/**
 * The `calls` queue's worker — a ring nobody answered (`missed`) and a call
 * that reached `calls.limits.maxDurationMinutes` (`limit`) (`SOC-3`;
 * TASK-104a).
 *
 * Registered only in `api-worker` (`SocialModule.forRoot({ processors: true })`),
 * the `InviteExpiryProcessor` arrangement: `api-core` enqueues at ring and at
 * answer, and returns.
 *
 * **It re-checks before acting.** `CallService.settleTimer` moves the call
 * only if the machine says its timer is due from the state it is in now; an
 * answered ring or an ended call is a no-op, not a failure. A party's request
 * after the instant settles the same lapse first, so whichever comes second
 * finds nothing to do.
 */

import { Processor } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { Job } from 'bullmq';

import { JeigerWorkerHost } from '../../../infra/queue/base.processor.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { CALLS_QUEUE, CallService, type CallTimerJob } from './call.service.js';

@Injectable()
@Processor(CALLS_QUEUE)
export class CallTimerProcessor extends JeigerWorkerHost<CallTimerJob> {
  protected readonly queue = CALLS_QUEUE;

  constructor(
    queues: QueueService,
    private readonly calls: CallService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<CallTimerJob>): Promise<void> {
    await this.calls.settleTimer(job.data);
  }
}
