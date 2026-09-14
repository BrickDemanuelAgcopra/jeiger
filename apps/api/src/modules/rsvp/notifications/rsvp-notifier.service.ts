/**
 * Everything the RSVP module tells anybody (`RSVP-1`; feature map §14, §32
 * "RSVP confirm", "reminder", "update", "cancel").
 *
 * | Template | To | When |
 * |---|---|---|
 * | `events.rsvp_confirmed` | the attendee | a Yes or Maybe is recorded, by them or an organizer |
 * | `events.reminder` | Yes (and Maybe with `rsvp.remind_maybe`) | each `rsvp.reminder_offsets_minutes` before the start |
 * | `events.updated` | Yes and Maybe | `event.updated` with a details or schedule change |
 * | `events.cancelled` | Yes and Maybe | `event.cancelled` |
 *
 * `events.saved_event_updated` is not here: saving an event is P49's (q265).
 *
 * **Every trigger carries an idempotency key** naming what it is about and the
 * instant that made it true, so a retried request or a redelivered domain event
 * sends once. **A failed trigger is logged, never thrown**: the RSVP has
 * committed, and a notification engine that is unwell must not turn a recorded
 * Yes into an error.
 *
 * `startsAt` is an ISO instant, rendered as given (the reason `event-copy.ts`
 * gives: formatting in the recipient's zone is P49's calendar work).
 */

import { Injectable, Logger } from '@nestjs/common';

import { NotificationsService } from '../../notification/notifications.service.js';
import type { EventRsvpFacts } from '../../event/rsvps/event-rsvps.port.js';
import type { RsvpRow } from '../entities/rsvp.entity.js';
import { eventPath } from '../rsvp.types.js';

@Injectable()
export class RsvpNotifier {
  private readonly logger = new Logger(RsvpNotifier.name);

  constructor(private readonly notifications: NotificationsService) {}

  async confirmed(rsvp: RsvpRow, facts: EventRsvpFacts): Promise<void> {
    await this.send('events.rsvp_confirmed', [rsvp.userId], {
      variables: {
        ...baseVariables(facts),
        response: rsvp.status === 'going' ? 'Yes' : 'Maybe',
        guests: rsvp.guests,
      },
      idempotencyKey: `rsvp-confirmed:${rsvp.id}:${rsvp.status}:${rsvp.guests}:${rsvp.updatedAt.getTime()}`,
    });
  }

  async reminder(
    facts: EventRsvpFacts,
    userIds: readonly string[],
    offsetMinutes: number,
  ): Promise<void> {
    await this.send('events.reminder', userIds, {
      variables: baseVariables(facts),
      idempotencyKey: `rsvp-reminder:${facts.eventId}:${facts.startsAt?.getTime() ?? 0}:${offsetMinutes}`,
    });
  }

  /** `envelopeId` is the domain event's id: one notice per delivery of one change. */
  async eventUpdated(
    facts: EventRsvpFacts,
    userIds: readonly string[],
    envelopeId: string,
  ): Promise<void> {
    await this.send('events.updated', userIds, {
      variables: baseVariables(facts),
      idempotencyKey: `rsvp-event-updated:${envelopeId}`,
    });
  }

  async eventCancelled(
    facts: EventRsvpFacts,
    userIds: readonly string[],
    envelopeId: string,
  ): Promise<void> {
    await this.send('events.cancelled', userIds, {
      variables: { ...baseVariables(facts), reason: facts.cancelReason ?? '' },
      idempotencyKey: `rsvp-event-cancelled:${envelopeId}`,
    });
  }

  private async send(
    templateKey: string,
    userIds: readonly string[],
    options: { readonly variables: Record<string, unknown>; readonly idempotencyKey: string },
  ): Promise<void> {
    if (userIds.length === 0) return;
    try {
      await this.notifications.trigger({
        templateKey,
        recipients: userIds.map((userId) => ({ userId })),
        variables: options.variables,
        idempotencyKey: options.idempotencyKey,
      });
    } catch (error) {
      this.logger.error(
        `could not trigger ${templateKey} for ${userIds.length} attendee(s): ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}

function baseVariables(facts: EventRsvpFacts): Record<string, unknown> {
  return {
    eventTitle: facts.title ?? 'An event',
    startsAt: facts.startsAt?.toISOString() ?? '',
    eventUrl: eventPath(facts.eventId),
  };
}
