/**
 * "An event you saved changed" (`EVT-9`; feature map §32 Events "saved-event
 * update"; PRD §12 q265, q277).
 *
 * | Event | Effect |
 * |---|---|
 * | `event.updated` (`details` or `schedule`) on a published event | `events.saved_event_updated` to savers, `cancelled: ''` |
 * | `event.cancelled` | the same, `cancelled: 'yes'` |
 *
 * **Savers who are attending are left out**: they already hear through
 * `events.updated` / `events.cancelled` from the RSVP module, and two notices for
 * one change is one too many. The organizer is left out as well. Recipients go
 * in batches of `SAVED_NOTICE_BATCH`, each batch's idempotency key built from the
 * envelope id, so a redelivered event enqueues nothing twice. **It never
 * rethrows** — a redelivered failure that will not change is a stuck message.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { NotificationsService } from '../../notification/notifications.service.js';
import { EventAttendanceRegistry } from '../calendar/event-attendance.registry.js';
import { EventStore } from '../event.store.js';
import { SavedEvents } from './saved-events.service.js';

export const SAVED_NOTICE_BATCH = 500;
const NEWSWORTHY: ReadonlySet<string> = new Set(['details', 'schedule']);

@Injectable()
export class SavedEventChangeListener {
  private readonly logger = new Logger(SavedEventChangeListener.name);

  constructor(
    private readonly saved: SavedEvents,
    private readonly store: EventStore,
    private readonly attendance: EventAttendanceRegistry,
    private readonly notifications: NotificationsService,
  ) {}

  @OnDomainEvent('event.updated')
  async onUpdated(envelope: DomainEventEnvelope): Promise<void> {
    const change = (envelope.payload as { change?: unknown } | null)?.change;
    if (typeof change !== 'string' || !NEWSWORTHY.has(change)) return;
    await this.notify(envelope, false);
  }

  @OnDomainEvent('event.cancelled')
  async onCancelled(envelope: DomainEventEnvelope): Promise<void> {
    await this.notify(envelope, true);
  }

  private async notify(envelope: DomainEventEnvelope, cancelled: boolean): Promise<void> {
    const eventId = envelope.subject.type === 'event' ? envelope.subject.id : undefined;
    if (eventId === undefined) return;
    try {
      const event = await this.store.findById(eventId);
      if (event === undefined) return;
      if (!cancelled && event.status !== 'published') return;

      let after: string | null = null;
      let batch = 0;
      for (;;) {
        // oxlint-disable-next-line no-await-in-loop -- keyset pages, in order
        const page = await this.saved.saverIds(eventId, after, SAVED_NOTICE_BATCH);
        if (page.length === 0) break;
        after = page.at(-1) ?? null;

        // oxlint-disable-next-line no-await-in-loop
        const attending = await Promise.all(
          page.map(async (userId) => (await this.attendance.eventIdsFor(userId)).includes(eventId)),
        );
        const recipients = page.filter(
          (userId, index) => !attending[index] && userId !== event.organizerUserId,
        );
        if (recipients.length > 0) {
          // oxlint-disable-next-line no-await-in-loop -- each call only enqueues
          await this.notifications.trigger({
            templateKey: 'events.saved_event_updated',
            recipients: recipients.map((userId) => ({ userId })),
            variables: {
              eventTitle: event.title ?? '',
              startsAt: event.startsAt?.toISOString() ?? '',
              eventUrl: `/events/${event.id}`,
              cancelled: cancelled ? 'yes' : '',
            },
            idempotencyKey: `saved-event:${envelope.id}:${batch}`,
          });
        }
        batch += 1;
        if (page.length < SAVED_NOTICE_BATCH) break;
      }
    } catch (error) {
      this.logger.error(
        `could not tell the savers of ${eventId} about ${envelope.name}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
