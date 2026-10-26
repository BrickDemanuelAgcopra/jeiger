/**
 * The `reminder` queue's worker, for RSVP reminders (`RSVP-1`).
 *
 * Registered only in `api-worker` (`RsvpModule.forRoot({processors: true})`),
 * the `InviteExpiryProcessor` arrangement. **It re-checks before acting** — see
 * `RsvpReminders.send`; a stale job is a no-op, not a failure.
 *
 * The queue is catalogued for "event, RSVP and RPS-cycle reminders", and this is
 * its first worker. A job name it does not know is **failed, not swallowed**:
 * when RPS reminders arrive they need their own handler here or their own queue,
 * and a silently completed job would be a reminder nobody sent.
 */

import { Processor } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { UnrecoverableError, type Job } from 'bullmq';

import { JeigerWorkerHost } from '../../../infra/queue/base.processor.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import {
  RSVP_REMINDER_JOB,
  RSVP_REMINDER_QUEUE,
  RsvpReminders,
  type RsvpReminderJob,
} from './rsvp-reminders.service.js';
import {
  MEETUP_REMINDER_JOB,
  MeetupReminders,
  type MeetupReminderJob,
} from '../meetup/meetup-reminders.service.js';

@Injectable()
@Processor(RSVP_REMINDER_QUEUE)
export class RsvpReminderProcessor extends JeigerWorkerHost<RsvpReminderJob | MeetupReminderJob> {
  protected readonly queue = RSVP_REMINDER_QUEUE;

  constructor(
    queues: QueueService,
    private readonly reminders: RsvpReminders,
    private readonly meetupReminders: MeetupReminders,
  ) {
    super(queues);
  }

  protected async handle(job: Job<RsvpReminderJob | MeetupReminderJob>): Promise<void> {
    if (job.name === RSVP_REMINDER_JOB) {
      await this.reminders.send(job.data);
      return;
    }
    // TASK-174 · `NOT-4`: a Meetup's per-guest reminders.
    if (job.name === MEETUP_REMINDER_JOB) {
      await this.meetupReminders.send(job.data as MeetupReminderJob);
      return;
    }
    throw new UnrecoverableError(`the reminder queue has no handler for job "${job.name}"`);
  }
}
