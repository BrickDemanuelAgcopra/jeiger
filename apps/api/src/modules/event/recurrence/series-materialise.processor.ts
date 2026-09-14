/**
 * The `event-series` queue's worker (`EVT-8`; feature map §11 "materialised-occurrence
 * job"). Registered only in `api-worker` (`EventJobsModule`).
 *
 * `materialise-due` creates the next occurrences of every active series whose
 * window has fallen behind `event.recurrence_horizon_days`. Re-running it is
 * harmless: `EventSeriesService.materialise` holds each series `FOR UPDATE` and
 * skips every date that exists. A job name this worker does not know is
 * **failed, not swallowed**.
 */

import { Processor } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { UnrecoverableError, type Job } from 'bullmq';

import { JeigerWorkerHost } from '../../../infra/queue/base.processor.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { EventSeriesService } from './event-series.service.js';

export const EVENT_SERIES_QUEUE = 'event-series' as const;
export const SERIES_MATERIALISE_JOB = 'materialise-due';
export const SERIES_MATERIALISE_SCHEDULER_ID = 'event-series-materialise:v1';

@Injectable()
@Processor(EVENT_SERIES_QUEUE)
export class SeriesMaterialiseProcessor extends JeigerWorkerHost<unknown, number> {
  protected readonly queue = EVENT_SERIES_QUEUE;

  constructor(
    queues: QueueService,
    private readonly series: EventSeriesService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<unknown>): Promise<number> {
    if (job.name !== SERIES_MATERIALISE_JOB) {
      throw new UnrecoverableError(`the event-series queue has no handler for job "${job.name}"`);
    }
    return this.series.materialiseDue();
  }
}
