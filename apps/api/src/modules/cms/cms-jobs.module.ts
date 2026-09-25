/**
 * The CMS's worker half (P90 · `CMS-1`) — imported by `api-worker.module.ts`
 * alone, the `AnalyticsJobsModule` arrangement: `CmsModule` is in every
 * composition root that serves the CMS, and a `@Processor()` in it would make
 * each of them drain the queue.
 *
 * | queue | job | does |
 * |---|---|---|
 * | `cms` | `revalidate` | POST the changed cache tags to every consumer-web pod |
 *
 * A job name the queue does not know **fails** rather than completing (P48).
 */

import { BullModule, Processor } from '@nestjs/bullmq';
import { Injectable, Module } from '@nestjs/common';
import { UnrecoverableError, type Job } from 'bullmq';
import { CmsRevalidationRequestSchema } from '@jeiger/contracts';

import { JeigerWorkerHost } from '../../infra/queue/base.processor.js';
import { QueueService } from '../../infra/queue/queue.service.js';
import { CMS_QUEUE, CMS_REVALIDATE_JOB } from './cms.constants.js';
import {
  CmsRevalidationPusher,
  type RevalidationOutcome,
} from './revalidation/cms-revalidation.pusher.js';
import {
  CMS_REVALIDATION_TRANSPORT,
  NodeRevalidationTransport,
} from './revalidation/cms-revalidation.transport.js';

@Injectable()
@Processor(CMS_QUEUE)
export class CmsProcessor extends JeigerWorkerHost<unknown, RevalidationOutcome> {
  protected readonly queue = CMS_QUEUE;

  constructor(
    queues: QueueService,
    private readonly pusher: CmsRevalidationPusher,
  ) {
    super(queues);
  }

  protected async handle(job: Job<unknown>): Promise<RevalidationOutcome> {
    if (job.name !== CMS_REVALIDATE_JOB) {
      throw new UnrecoverableError(`the cms queue has no handler for job "${job.name}"`);
    }
    const parsed = CmsRevalidationRequestSchema.safeParse(job.data);
    if (!parsed.success) {
      // A malformed job will be malformed on every attempt.
      throw new UnrecoverableError('a cms revalidate job carried no valid tag list');
    }
    return this.pusher.push(parsed.data.tags);
  }
}

@Module({
  imports: [BullModule.registerQueue({ name: CMS_QUEUE })],
  providers: [
    CmsProcessor,
    CmsRevalidationPusher,
    { provide: CMS_REVALIDATION_TRANSPORT, useFactory: () => new NodeRevalidationTransport() },
  ],
})
export class CmsJobsModule {}
