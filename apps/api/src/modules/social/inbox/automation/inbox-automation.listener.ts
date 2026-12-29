/**
 * `message.sent` → inbox automation (TASK-332 · `INB-2`).
 *
 * Only a **person's** message in a business thread: a system line has no
 * sender (`senderId: null`), which is also what keeps an automatic line from
 * answering itself. A failure is logged and **not** rethrown — the message was
 * sent and delivered, and an automatic reply that could not be worked out is
 * not a reason to redeliver somebody's message through every other listener.
 *
 * `reservation.updated`, `service_appointment.updated`, `venue.booking.updated`
 * → a customer booked, which ends the follow-ups waiting in their thread
 * (`inboxBookingOf` reads the three payloads). Those modules' tables are
 * theirs; their events are how this one hears. A failure here **is**
 * rethrown: the handler only stamps a row and stops rows, both safe to do
 * again, and a booking that was never heard is a follow-up sent to somebody
 * who already booked.
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  inboxBookingOf,
  type DomainEventEnvelope,
  type InboxBookingEvent,
} from '@jeiger/contracts';

import { OnDomainEvent } from '../../../../infra/event-bus/on-domain-event.decorator.js';
import { InboxAutomationService } from './inbox-automation.service.js';

@Injectable()
export class InboxAutomationListener {
  private readonly logger = new Logger(InboxAutomationListener.name);

  constructor(private readonly automation: InboxAutomationService) {}

  @OnDomainEvent('message.sent')
  async onMessageSent(envelope: DomainEventEnvelope): Promise<void> {
    await this.handle(envelope);
  }

  @OnDomainEvent('reservation.updated')
  async onReservation(envelope: DomainEventEnvelope): Promise<void> {
    await this.booked('reservation.updated', envelope);
  }

  @OnDomainEvent('service_appointment.updated')
  async onAppointment(envelope: DomainEventEnvelope): Promise<void> {
    await this.booked('service_appointment.updated', envelope);
  }

  @OnDomainEvent('venue.booking.updated')
  async onVenueBooking(envelope: DomainEventEnvelope): Promise<void> {
    await this.booked('venue.booking.updated', envelope);
  }

  async booked(
    name: InboxBookingEvent,
    envelope: DomainEventEnvelope,
  ): Promise<'ignored' | 'recorded'> {
    const actorId = envelope.actor.type === 'user' ? (envelope.actor.id ?? null) : null;
    const booking = inboxBookingOf(name, envelope.payload, actorId);
    if (booking === null) return 'ignored';
    try {
      return await this.automation.onBooking({ ...booking, at: new Date(envelope.occurredAt) });
    } catch (error) {
      this.logger.error(
        `inbox automation could not record a booking at ${booking.businessId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      throw error;
    }
  }

  async handle(envelope: DomainEventEnvelope): Promise<'ignored' | 'customer' | 'business'> {
    const payload = (envelope.payload ?? {}) as {
      conversationId?: unknown;
      messageId?: unknown;
      kind?: unknown;
      senderId?: unknown;
    };
    if (
      payload.kind !== 'user_business' ||
      typeof payload.conversationId !== 'string' ||
      typeof payload.messageId !== 'string' ||
      typeof payload.senderId !== 'string'
    ) {
      return 'ignored';
    }
    try {
      return await this.automation.onMessage({
        conversationId: payload.conversationId,
        messageId: payload.messageId,
        senderId: payload.senderId,
        at: new Date(envelope.occurredAt),
      });
    } catch (error) {
      this.logger.error(
        `inbox automation could not act on a message in ${payload.conversationId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return 'ignored';
    }
  }
}
