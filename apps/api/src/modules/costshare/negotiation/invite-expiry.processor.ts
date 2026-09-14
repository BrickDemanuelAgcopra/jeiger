/**
 * The `costshare` queue's worker — PDD §8.1's `Sent ─ invite_expiry_hours ▶
 * Expired` (`CS-7`).
 *
 * Registered only in `api-worker` (`CostShareModule.forRoot({processors: true})`),
 * the `DunningProcessor` arrangement: `api-core` enqueues at send and returns.
 *
 * **It re-checks before acting.** Seventy-two hours pass between scheduling and
 * running, and in that time the event may have been confirmed or cancelled.
 * `NegotiationService.expire` moves the state only if `invite_expired` may still
 * fire from it and the row's `invite_expires_at` is the one this job carries and
 * has passed; anything else is a no-op, not a failure. What does fail — and is
 * retried, then dead-lettered — is an expiry that could not even be attempted.
 */

import { Processor } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { Job } from 'bullmq';

import { JeigerWorkerHost } from '../../../infra/queue/base.processor.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import {
  COSTSHARE_QUEUE,
  INVITE_EXPIRY_JOB,
  NegotiationService,
  type InviteExpiryJob,
} from './negotiation.service.js';

@Injectable()
@Processor(COSTSHARE_QUEUE)
export class InviteExpiryProcessor extends JeigerWorkerHost<InviteExpiryJob> {
  protected readonly queue = COSTSHARE_QUEUE;

  constructor(
    queues: QueueService,
    private readonly negotiation: NegotiationService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<InviteExpiryJob>): Promise<void> {
    if (job.name !== INVITE_EXPIRY_JOB) return;
    await this.negotiation.expire(job.data);
  }
}
