/**
 * The friendly-game call-off sweep — TASK-251b (`EVT-23`; PRD §12 q1479,
 * owner 2026-12-02).
 *
 * A game the organizer set to call itself off (`autoCancelHours`) is cancelled
 * once it is inside that window with fewer than its fewest players in. The
 * window is whole hours, so a sweep every `event.occasion_call_off_cron` (a
 * quarter of an hour) is the guarantee, with no delayed job per game to keep in
 * step with a start that moves: each pass reads the games as they are now and
 * asks `gameCallOffDue`. A pass that finds a full batch queues another.
 */

import { Processor } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { UnrecoverableError, type Job } from 'bullmq';

import { JeigerWorkerHost } from '../../../infra/queue/base.processor.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { EventOccasionService } from './event-occasion.service.js';

export const OCCASION_CALL_OFF_QUEUE = 'event-occasion-call-off' as const;
export const OCCASION_CALL_OFF_JOB = 'sweep';
export const OCCASION_CALL_OFF_SCHEDULER_ID = 'event-occasion-call-off:v1';
const BATCH = 100;

@Injectable()
@Processor(OCCASION_CALL_OFF_QUEUE)
export class OccasionCallOffProcessor extends JeigerWorkerHost<unknown, { calledOff: number }> {
  protected readonly queue = OCCASION_CALL_OFF_QUEUE;

  constructor(
    queues: QueueService,
    private readonly occasions: EventOccasionService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<unknown>): Promise<{ calledOff: number }> {
    if (job.name !== OCCASION_CALL_OFF_JOB) {
      throw new UnrecoverableError(
        `the ${OCCASION_CALL_OFF_QUEUE} queue has no handler for job "${job.name}"`,
      );
    }
    const calledOff = await this.occasions.callOffShortGames(new Date(), BATCH);
    if (calledOff.length === BATCH) {
      await this.queues.add(OCCASION_CALL_OFF_QUEUE, OCCASION_CALL_OFF_JOB, {});
    }
    return { calledOff: calledOff.length };
  }
}
