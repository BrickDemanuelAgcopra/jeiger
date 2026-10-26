/**
 * Schedules a Meetup's reminders when it is published or changes (TASK-174 ·
 * `NOT-4`; PRD §12 q1280). In `api-core`, the `RsvpEventChangeListener`
 * arrangement: idempotent (the job keys name the start), and it never
 * rethrows — a throw would redeliver for ever behind a failure that will not
 * change.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { EVENT_RSVPS, type EventRsvpsPort } from '../../event/rsvps/event-rsvps.port.js';
import { MeetupReminders } from './meetup-reminders.service.js';

@Injectable()
export class MeetupReminderListener {
  private readonly logger = new Logger(MeetupReminderListener.name);

  constructor(
    @Inject(EVENT_RSVPS) private readonly events: EventRsvpsPort,
    private readonly reminders: MeetupReminders,
  ) {}

  @OnDomainEvent('event.published')
  async onPublished(envelope: DomainEventEnvelope): Promise<void> {
    await this.reschedule(envelope);
  }

  @OnDomainEvent('event.updated')
  async onUpdated(envelope: DomainEventEnvelope): Promise<void> {
    await this.reschedule(envelope);
  }

  private async reschedule(envelope: DomainEventEnvelope): Promise<void> {
    const eventId =
      envelope.subject.type === 'event'
        ? envelope.subject.id
        : (envelope.payload as { eventId?: unknown } | null)?.eventId;
    if (typeof eventId !== 'string') return;
    try {
      const facts = await this.events.factsFor(eventId);
      if (facts !== undefined) await this.reminders.schedule(facts);
    } catch (error) {
      this.logger.error(
        `could not schedule Meetup reminders after ${envelope.name} for ${eventId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
