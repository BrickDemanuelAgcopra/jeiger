/**
 * Event reminders for attendees (`RSVP-1`; feature map §32 "reminder").
 *
 * ## One delayed job per event, per offset, per start time
 *
 * Scheduled whenever an RSVP is recorded and whenever `event.updated` arrives,
 * on the `reminder` queue, keyed `rsvp-reminder:<eventId>:<startsAt ms>:<offset>`.
 * A hundred Yes answers enqueue one job per offset (the key makes the rest
 * no-ops), and a moved event enqueues a new set under its new start.
 *
 * ## The job carries the instant it was scheduled for, and re-checks it
 *
 * The P47 rule. The superseded job for the old start still fires; it re-reads the
 * event through `EVENT_RSVPS`, finds a different `startsAt` — or a cancelled
 * event — and does nothing. The audience is read **when the job runs**, so
 * somebody who said Yes after it was scheduled is reminded and somebody who
 * cancelled is not.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { RsvpStatus } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import {
  EVENT_RSVPS,
  type EventRsvpFacts,
  type EventRsvpsPort,
} from '../../event/rsvps/event-rsvps.port.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { RsvpNotifier } from '../notifications/rsvp-notifier.service.js';
import { RsvpStore } from '../rsvp.store.js';

export const RSVP_REMINDER_QUEUE = 'reminder' as const;
export const RSVP_REMINDER_JOB = 'rsvp-reminder';

export interface RsvpReminderJob {
  readonly eventId: string;
  /** The start this reminder was scheduled for, ISO. */
  readonly startsAt: string;
  readonly offsetMinutes: number;
}

@Injectable()
export class RsvpReminders {
  private readonly logger = new Logger(RsvpReminders.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
    @Inject(EVENT_RSVPS) private readonly events: EventRsvpsPort,
    private readonly store: RsvpStore,
    private readonly notifier: RsvpNotifier,
  ) {}

  /** Enqueue the reminders still in the future for this event's current start. */
  async schedule(facts: EventRsvpFacts, now: Date = new Date()): Promise<number> {
    if (facts.status !== 'published' || facts.startsAt === null) return 0;
    const startsAt = facts.startsAt;

    let scheduled = 0;
    try {
      const offsets = await this.config.get('rsvp.reminder_offsets_minutes');
      for (const offsetMinutes of new Set(offsets)) {
        const at = startsAt.getTime() - offsetMinutes * 60_000;
        if (at <= now.getTime()) continue;
        const job: RsvpReminderJob = {
          eventId: facts.eventId,
          startsAt: startsAt.toISOString(),
          offsetMinutes,
        };
        // Sequential: a handful of offsets, and a failure should stop at the first.
        // oxlint-disable-next-line no-await-in-loop
        await this.queues.add(RSVP_REMINDER_QUEUE, RSVP_REMINDER_JOB, job, {
          idempotencyKey: `rsvp-reminder:${facts.eventId}:${startsAt.getTime()}:${offsetMinutes}`,
          delay: at - now.getTime(),
        });
        scheduled += 1;
      }
    } catch (error) {
      // The RSVP has committed; an unscheduled reminder is a nudge nobody gets,
      // which the next RSVP or edit schedules again. Loud, because nothing else notices.
      this.logger.error(
        `could not schedule reminders for ${facts.eventId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
    return scheduled;
  }

  /** Run one reminder, if it is still the reminder it was scheduled as. */
  async send(job: RsvpReminderJob): Promise<boolean> {
    const facts = await this.events.factsFor(job.eventId);
    if (
      facts === undefined ||
      facts.status !== 'published' ||
      facts.startsAt === null ||
      facts.startsAt.toISOString() !== job.startsAt
    ) {
      return false;
    }
    const statuses: RsvpStatus[] = (await this.config.get('rsvp.remind_maybe'))
      ? ['going', 'maybe']
      : ['going'];
    const userIds = await this.store.userIdsWith(job.eventId, statuses);
    await this.notifier.reminder(facts, userIds, job.offsetMinutes);
    return userIds.length > 0;
  }
}
