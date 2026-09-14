/**
 * PDD §8.5's trigger, as four domain-event subscriptions (`EVT-4`, `RST-4`).
 *
 * | Event | Effect |
 * | --- | --- |
 * | `event.sent` | request the venue and send theme notices **if** `venue.request_on_send` is on |
 * | `event.confirmed` | request the venue and send theme notices (no-ops if done at send) |
 * | `event.updated` | withdraw a booking whose venue or slot moved; request again if due — or at once when `payload.reverifyVenue` (P47) |
 * | `event.cancelled` | withdraw the standing booking and release its capacity |
 *
 * `event.sent` and `event.confirmed` are catalogued since P05 and published by
 * P45–P47's state machine; this consumer exists first so that no event
 * confirmed on the day that machine ships misses its venue.
 *
 * Every consumer here is in `api-core` (`app.module.ts`), the
 * `GroupEnforcementListener` arrangement: the consumer group shares deliveries
 * across replicas, so each event is handled once.
 *
 * ## Idempotent, and it never rethrows
 *
 * Every path is safe to run twice (`VenueBookingService`'s header says how).
 * Nothing is rethrown: a throw leaves the message unacknowledged and redelivered
 * forever behind a failure that will not change. Failures are logged at error
 * level, because a venue that was never asked is an organizer who will turn up
 * to a room nobody prepared.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../infra/event-bus/on-domain-event.decorator.js';
import { VenueBookingService } from './venue-booking.service.js';

@Injectable()
export class VenueBookingTriggerListener {
  private readonly logger = new Logger(VenueBookingTriggerListener.name);

  constructor(private readonly bookings: VenueBookingService) {}

  @OnDomainEvent('event.sent')
  async onSent(envelope: DomainEventEnvelope): Promise<void> {
    await this.handle(envelope, async (eventId) => this.bookings.onTrigger(eventId, 'sent'));
  }

  @OnDomainEvent('event.confirmed')
  async onConfirmed(envelope: DomainEventEnvelope): Promise<void> {
    await this.handle(envelope, async (eventId) => this.bookings.onTrigger(eventId, 'confirmed'));
  }

  @OnDomainEvent('event.updated')
  async onUpdated(envelope: DomainEventEnvelope): Promise<void> {
    const payload = (envelope.payload ?? {}) as { reverifyVenue?: unknown };
    await this.handle(envelope, async (eventId) =>
      this.bookings.reconcile(eventId, envelope.actor.id ?? null, {
        reverifyVenue: payload.reverifyVenue === true,
      }),
    );
  }

  @OnDomainEvent('event.cancelled')
  async onCancelled(envelope: DomainEventEnvelope): Promise<void> {
    await this.handle(envelope, async (eventId) =>
      this.bookings.cancelForEvent(eventId, 'the event was cancelled', envelope.actor.id ?? null),
    );
  }

  private async handle(
    envelope: DomainEventEnvelope,
    work: (eventId: string) => Promise<unknown>,
  ): Promise<void> {
    const eventId = eventIdOf(envelope);
    if (eventId === null) {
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

/** The event an envelope is about: its subject, or `payload.eventId`. */
function eventIdOf(envelope: DomainEventEnvelope): string | null {
  if (envelope.subject.type === 'event') return envelope.subject.id;
  const payload = (envelope.payload ?? {}) as { eventId?: unknown };
  return typeof payload.eventId === 'string' ? payload.eventId : null;
}
