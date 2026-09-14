/**
 * Telling attendees about their event (`RSVP-1`; feature map §32 "update",
 * "cancel"), as two domain-event subscriptions.
 *
 * | Event | Effect |
 * | --- | --- |
 * | `event.updated` (`details` or `schedule`) | `events.updated` to Yes and Maybe; reminders rescheduled for a new start |
 * | `event.cancelled` | `events.cancelled` to Yes and Maybe |
 *
 * `event.updated` is also published for themes, hosts, participants and status
 * moves (archive, restore); none of those is news to an attendee, so they only
 * reschedule. Nobody fired `events.updated` or `events.cancelled` before P48: the
 * attendees they are addressed to did not exist.
 *
 * In `api-core`, the `VenueBookingTriggerListener` arrangement: the consumer group
 * shares deliveries across replicas. **Idempotent** — the notification key is the
 * envelope id and the reminder key the start instant — **and it never rethrows**,
 * because a throw leaves the message redelivered for ever behind a failure that
 * will not change.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { EVENT_RSVPS, type EventRsvpsPort } from '../../event/rsvps/event-rsvps.port.js';
import { RsvpReminders } from '../reminders/rsvp-reminders.service.js';
import { RsvpStore } from '../rsvp.store.js';
import { RsvpNotifier } from './rsvp-notifier.service.js';

/** The `payload.change` values an attendee would notice. */
const NEWSWORTHY_CHANGES: ReadonlySet<string> = new Set(['details', 'schedule']);

@Injectable()
export class RsvpEventChangeListener {
  private readonly logger = new Logger(RsvpEventChangeListener.name);

  constructor(
    @Inject(EVENT_RSVPS) private readonly events: EventRsvpsPort,
    private readonly store: RsvpStore,
    private readonly notifier: RsvpNotifier,
    private readonly reminders: RsvpReminders,
  ) {}

  @OnDomainEvent('event.updated')
  async onUpdated(envelope: DomainEventEnvelope): Promise<void> {
    await this.handle(envelope, async (eventId) => {
      const facts = await this.events.factsFor(eventId);
      if (facts === undefined) return;
      const userIds = await this.store.userIdsWith(eventId, ['going', 'maybe']);
      if (userIds.length === 0) return;
      const change = (envelope.payload as { change?: unknown } | null)?.change;
      if (
        typeof change === 'string' &&
        NEWSWORTHY_CHANGES.has(change) &&
        facts.status === 'published'
      ) {
        await this.notifier.eventUpdated(facts, userIds, envelope.id);
      }
      await this.reminders.schedule(facts);
    });
  }

  @OnDomainEvent('event.cancelled')
  async onCancelled(envelope: DomainEventEnvelope): Promise<void> {
    await this.handle(envelope, async (eventId) => {
      const facts = await this.events.factsFor(eventId);
      if (facts === undefined) return;
      const userIds = await this.store.userIdsWith(eventId, ['going', 'maybe']);
      await this.notifier.eventCancelled(facts, userIds, envelope.id);
    });
  }

  private async handle(
    envelope: DomainEventEnvelope,
    work: (eventId: string) => Promise<void>,
  ): Promise<void> {
    const eventId =
      envelope.subject.type === 'event'
        ? envelope.subject.id
        : (envelope.payload as { eventId?: unknown } | null)?.eventId;
    if (typeof eventId !== 'string') {
      this.logger.error(`${envelope.name} ${envelope.id} names no event; ignored`);
      return;
    }
    try {
      await work(eventId);
    } catch (error) {
      this.logger.error(
        `could not handle ${envelope.name} for ${eventId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
