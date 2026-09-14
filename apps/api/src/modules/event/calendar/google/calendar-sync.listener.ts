/**
 * What makes a Google Calendar sync happen (`EVT-9`).
 *
 * | Event | Whose calendar |
 * |---|---|
 * | `rsvp.updated` | the person who answered (`payload.userId`) |
 * | `event.published`, `event.updated`, `event.cancelled`, `event.participant.responded`, `event.confirmed` | everyone holding the event already, its organizer, its hosts and its participants with an account |
 *
 * Only people with an active Google Calendar connection are enqueued, and each
 * sync reconciles the whole calendar (`GoogleCalendarSync`), so what changed does
 * not matter — only whose calendar might have. **It never rethrows.**
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../../infra/event-bus/on-domain-event.decorator.js';
import { EventStore } from '../../event.store.js';
import { CalendarSyncJobs } from './calendar-sync.jobs.js';
import { CalendarSyncStore } from './calendar-sync.store.js';

@Injectable()
export class CalendarSyncListener {
  private readonly logger = new Logger(CalendarSyncListener.name);

  constructor(
    private readonly events: EventStore,
    private readonly items: CalendarSyncStore,
    private readonly jobs: CalendarSyncJobs,
  ) {}

  @OnDomainEvent('rsvp.updated')
  async onRsvp(envelope: DomainEventEnvelope): Promise<void> {
    await this.guard(envelope, async () => {
      const userId = (envelope.payload as { userId?: unknown } | null)?.userId;
      if (typeof userId !== 'string') return;
      const connected = await this.items.withActiveGoogleConnection([userId]);
      await this.jobs.enqueue(connected, envelope.id);
    });
  }

  @OnDomainEvent('event.published')
  async onPublished(envelope: DomainEventEnvelope): Promise<void> {
    await this.forEvent(envelope);
  }

  @OnDomainEvent('event.updated')
  async onUpdated(envelope: DomainEventEnvelope): Promise<void> {
    await this.forEvent(envelope);
  }

  @OnDomainEvent('event.cancelled')
  async onCancelled(envelope: DomainEventEnvelope): Promise<void> {
    await this.forEvent(envelope);
  }

  @OnDomainEvent('event.participant.responded')
  async onResponded(envelope: DomainEventEnvelope): Promise<void> {
    await this.forEvent(envelope);
  }

  @OnDomainEvent('event.confirmed')
  async onConfirmed(envelope: DomainEventEnvelope): Promise<void> {
    await this.forEvent(envelope);
  }

  private async forEvent(envelope: DomainEventEnvelope): Promise<void> {
    await this.guard(envelope, async () => {
      if (envelope.subject.type !== 'event') return;
      const eventId = envelope.subject.id;
      const event = await this.events.findById(eventId);
      const [holding, hosts, participants] = await Promise.all([
        this.items.userIdsHolding(eventId),
        event === undefined ? [] : this.events.hostsFor(eventId),
        event === undefined ? [] : this.events.participantsFor(eventId),
      ]);
      const candidates = [
        ...holding,
        ...(event?.organizerUserId == null ? [] : [event.organizerUserId]),
        ...hosts.flatMap((host) => (host.userId === null ? [] : [host.userId])),
        ...participants.flatMap((participant) =>
          participant.userId === null ? [] : [participant.userId],
        ),
      ];
      const connected = await this.items.withActiveGoogleConnection([...new Set(candidates)]);
      await this.jobs.enqueue(connected, envelope.id);
    });
  }

  private async guard(envelope: DomainEventEnvelope, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      this.logger.error(
        `could not schedule calendar syncs for ${envelope.name} ${envelope.id}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
