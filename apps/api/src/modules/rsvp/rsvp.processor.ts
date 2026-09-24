/**
 * The `rsvp` queue — `RSVP-2`'s claim windows and `RSVP-3`'s attendance
 * retention (P86a; ADR-103).
 *
 * | job | what it does |
 * |---|---|
 * | `waitlist-claim-expiry` | one offer's window has fallen due: settle it and offer the place on |
 * | `attendance-retention` | delete check-in history older than `rsvp.attendance_retention_days` |
 *
 * **An unknown job name is an `UnrecoverableError`**, not a quiet success: a
 * queue that completes work it cannot do looks exactly like a queue that did it
 * (`RsvpReminderProcessor`'s rule, which is why the claim expiry is here and
 * not a third name on the `reminder` queue).
 *
 * The retention half **does nothing until somebody decides**:
 * `rsvp.attendance_retention_days` has no catalogued default, for the reason
 * `event.comment_retention_days` has none — no document states a period, and a
 * guessed number would start deleting the evidence that somebody did or did not
 * turn up on a date this repository invented.
 */

import { Processor } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { UnrecoverableError, type Job } from 'bullmq';

import { JeigerWorkerHost } from '../../infra/queue/base.processor.js';
import { QueueService } from '../../infra/queue/queue.service.js';
import { ConfigStore } from '../config/config-store.service.js';
import {
  ATTENDANCE_RETENTION_JOB,
  RSVP_QUEUE,
  WAITLIST_CLAIM_JOB,
  type WaitlistClaimJob,
} from './waitlist/waitlist-timers.service.js';
import { EventWaitlistService } from './waitlist/waitlist.service.js';
import { RsvpStore } from './rsvp.store.js';

/** How many history rows one retention pass removes before asking for another. */
export const ATTENDANCE_RETENTION_BATCH = 1_000;

export interface RsvpJobResult {
  readonly job: string;
  /** Whether the job changed anything — false for a superseded claim expiry. */
  readonly acted: boolean;
  readonly rows?: number;
  readonly more?: boolean;
}

@Injectable()
@Processor(RSVP_QUEUE)
export class RsvpQueueProcessor extends JeigerWorkerHost<unknown, RsvpJobResult> {
  protected readonly queue = RSVP_QUEUE;

  constructor(
    queues: QueueService,
    private readonly waitlist: EventWaitlistService,
    private readonly store: RsvpStore,
    private readonly config: ConfigStore,
  ) {
    super(queues);
  }

  protected async handle(job: Job<unknown>): Promise<RsvpJobResult> {
    if (job.name === WAITLIST_CLAIM_JOB) {
      const acted = await this.waitlist.settleClaim(job.data as WaitlistClaimJob);
      return { job: job.name, acted };
    }
    if (job.name === ATTENDANCE_RETENTION_JOB) {
      return this.sweepAttendance(new Date());
    }
    throw new UnrecoverableError(`the rsvp queue has no handler for job "${job.name}"`);
  }

  /** One retention pass. Public for the fake-clock tests. */
  async sweepAttendance(now: Date): Promise<RsvpJobResult> {
    const days = await this.retentionDays();
    if (days === null) {
      return { job: ATTENDANCE_RETENTION_JOB, acted: false, rows: 0, more: false };
    }
    const before = new Date(now.getTime() - days * 86_400_000);
    const rows = await this.store.deleteCheckInsBefore(before, ATTENDANCE_RETENTION_BATCH);
    const more = rows === ATTENDANCE_RETENTION_BATCH;
    if (more) {
      await this.queues.add(RSVP_QUEUE, ATTENDANCE_RETENTION_JOB, { sweep: true });
    }
    this.logger.log(
      `check-in retention: ${rows} row(s) older than ${days} day(s)` +
        (more ? '; another pass enqueued' : ''),
    );
    return { job: ATTENDANCE_RETENTION_JOB, acted: rows > 0, rows, more };
  }

  /** The configured period, or `null` — the store refuses an undefaulted key with no row. */
  private async retentionDays(): Promise<number | null> {
    try {
      return await this.config.get('rsvp.attendance_retention_days');
    } catch {
      return null;
    }
  }
}
