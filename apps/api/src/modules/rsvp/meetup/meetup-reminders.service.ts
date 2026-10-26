/**
 * A Meetup reminds its guests before the start (TASK-174 · `NOT-4`; PRD §12
 * q1265, q1280).
 *
 * The `RsvpReminders` arrangement, on the same `reminder` queue:
 *
 * - **scheduled** when a Meetup is published or changes (`event.published`,
 *   `event.updated`): one delayed job per (start, audience, offset) from
 *   `event.meetup_reminders` — `unansweredMinutes` for Maybe and the
 *   unanswered, `goingMinutes` for Going — keyed so a second schedule of the
 *   same start is a no-op and a moved start schedules a fresh set;
 * - **re-checked when it runs**: still published, still that start, still a
 *   Meetup with `meetup_rsvp` and `meetup_reminders` on and its own
 *   `reminders_enabled` on — otherwise nothing;
 * - **one notification per guest**, keyed `(event, guest, offset, start)`, so a
 *   redelivered job reminds nobody twice. An account holder is reminded as an
 *   account (their preferences apply) with the event page; an emailed invitee
 *   by email with their own invitation link; a share-link visitor by email
 *   with the event page, where their pass cookie still answers.
 *
 * The RSVP deadline does not move a reminder (q1280); declined, waitlisted,
 * pending and withdrawn guests get none.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { MeetupGuestStatus } from '@jeiger/contracts';

import { QueueService } from '../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import {
  EVENT_RSVPS,
  type EventRsvpFacts,
  type EventRsvpsPort,
} from '../../event/rsvps/event-rsvps.port.js';
import { FlagsService } from '../../flags/flags.service.js';
import { CONTACT_VAULT, type ContactVault } from '../../identity/crypto/contact-vault.port.js';
import {
  CREDENTIAL_VAULT,
  type CredentialVault,
} from '../../identity/crypto/credential-vault.port.js';
import { NotificationsService } from '../../notification/notifications.service.js';
import { RsvpStore } from '../rsvp.store.js';
import { RSVP_REMINDER_QUEUE } from '../reminders/rsvp-reminders.service.js';
import type { MeetupGuestRow } from './meetup-guest.entity.js';
import { MeetupGuestStore } from './meetup-guest.store.js';
import { inviteUrlFor, startsAtText } from './meetup-invitation.service.js';

export const MEETUP_REMINDER_JOB = 'meetup-reminder';
export const MEETUP_REMINDER_TEMPLATE = 'events.meetup_reminder';

export type MeetupReminderAudience = 'going' | 'unanswered';

export interface MeetupReminderJob {
  readonly eventId: string;
  /** The start this reminder was scheduled for, ISO. */
  readonly startsAt: string;
  readonly offsetMinutes: number;
  readonly audience: MeetupReminderAudience;
}

const AUDIENCE_STATUSES: Readonly<Record<MeetupReminderAudience, readonly MeetupGuestStatus[]>> = {
  going: ['going', 'approved'],
  unanswered: ['maybe', 'invited', 'sent', 'send_error'],
};

@Injectable()
export class MeetupReminders {
  private readonly logger = new Logger(MeetupReminders.name);

  constructor(
    private readonly queues: QueueService,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    @Inject(EVENT_RSVPS) private readonly events: EventRsvpsPort,
    private readonly rsvps: RsvpStore,
    private readonly guests: MeetupGuestStore,
    private readonly notifications: NotificationsService,
    @Inject(CONTACT_VAULT) private readonly vault: ContactVault,
    @Inject(CREDENTIAL_VAULT) private readonly credentials: CredentialVault,
  ) {}

  /** Enqueue the reminders still in the future for this Meetup's current start. */
  async schedule(facts: EventRsvpFacts, now: Date = new Date()): Promise<number> {
    if (facts.type !== 'meetup' || facts.status !== 'published' || facts.startsAt === null) {
      return 0;
    }
    const startsAt = facts.startsAt;
    let scheduled = 0;
    try {
      const offsets = await this.config.get('event.meetup_reminders');
      const plan: [MeetupReminderAudience, readonly number[]][] = [
        ['unanswered', offsets.unansweredMinutes],
        ['going', offsets.goingMinutes],
      ];
      for (const [audience, minutes] of plan) {
        for (const offsetMinutes of new Set(minutes)) {
          const at = startsAt.getTime() - offsetMinutes * 60_000;
          if (at <= now.getTime()) continue;
          const job: MeetupReminderJob = {
            eventId: facts.eventId,
            startsAt: startsAt.toISOString(),
            offsetMinutes,
            audience,
          };
          // oxlint-disable-next-line no-await-in-loop -- a handful of offsets; stop at the first failure
          await this.queues.add(RSVP_REMINDER_QUEUE, MEETUP_REMINDER_JOB, job, {
            idempotencyKey: `meetup-reminder:${facts.eventId}:${String(startsAt.getTime())}:${audience}:${String(offsetMinutes)}`,
            delay: at - now.getTime(),
          });
          scheduled += 1;
        }
      }
    } catch (error) {
      this.logger.error(
        `could not schedule Meetup reminders for ${facts.eventId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
    return scheduled;
  }

  /** Run one reminder, if it is still the reminder it was scheduled as. Answers how many were sent. */
  async send(job: MeetupReminderJob): Promise<number> {
    const facts = await this.events.factsFor(job.eventId);
    if (
      facts === undefined ||
      facts.type !== 'meetup' ||
      facts.status !== 'published' ||
      facts.startsAt === null ||
      facts.startsAt.toISOString() !== job.startsAt
    ) {
      return 0;
    }
    const [rsvp, reminders] = await Promise.all([
      this.flags.isOn('meetup_rsvp'),
      this.flags.isOn('meetup_reminders'),
    ]);
    if (!rsvp || !reminders) return 0;
    const settings = await this.rsvps.settingsFor(job.eventId);
    if (settings !== undefined && !settings.remindersEnabled) return 0;

    const statuses = new Set(AUDIENCE_STATUSES[job.audience]);
    const rows = (await this.guests.guestsOf(job.eventId)).filter((row) =>
      statuses.has(row.status),
    );
    const webBaseUrl = await this.config.get('notification.web_base_url', {});
    const eventPage = new URL(`/events/${encodeURIComponent(job.eventId)}`, webBaseUrl).toString();
    let sent = 0;
    for (const row of rows) {
      const recipient = this.recipientOf(row);
      if (recipient === null) continue;
      try {
        // oxlint-disable-next-line no-await-in-loop -- each enqueue is one Redis round trip
        await this.notifications.trigger({
          templateKey: MEETUP_REMINDER_TEMPLATE,
          recipients: [recipient],
          variables: {
            eventId: job.eventId,
            eventTitle: facts.title ?? 'Your Meetup',
            startsAt: startsAtText(facts),
            eventUrl:
              row.inviteTokenEncrypted === null
                ? eventPage
                : inviteUrlFor(
                    webBaseUrl,
                    job.eventId,
                    this.credentials.open('event_guests.invite_token', row.inviteTokenEncrypted),
                  ),
          },
          idempotencyKey: `meetup-reminder:${job.eventId}:${row.id}:${String(job.offsetMinutes)}:${String(facts.startsAt.getTime())}`,
          correlationId: job.eventId,
        });
        sent += 1;
      } catch (error) {
        this.logger.error(
          `could not enqueue a Meetup reminder for guest ${row.id}: ` +
            (error instanceof Error ? error.message : 'unknown error'),
        );
      }
    }
    return sent;
  }

  private recipientOf(
    row: MeetupGuestRow,
  ): { readonly userId: string } | { readonly email: string; readonly displayName: string } | null {
    if (row.userId !== null) return { userId: row.userId };
    if (row.emailEncrypted === null) return null;
    return {
      email: this.vault.open('event_guests.email', row.emailEncrypted),
      displayName: row.name,
    };
  }
}
