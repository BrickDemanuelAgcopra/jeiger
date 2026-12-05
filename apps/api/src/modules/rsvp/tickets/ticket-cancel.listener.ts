/**
 * `event.cancelled` — TASK-264 (`EVT-24`, `RSVP-1`, PRD §12 q1486): a
 * cancelled paid Meetup gives every buyer their money back.
 *
 * A ticketed kind's refunds stay the organizer's decision (P86b); a Meetup's
 * guests never chose a refund policy, so a cancel refunds them all. It
 * re-reads the event (a message can arrive late) and **rethrows** when an
 * order could not be refunded, because somebody is owed money and a
 * redelivery is wanted: `refundEvent` reads only orders still `paid`, so the
 * ones already refunded are not refunded twice.
 */

import { Inject, Injectable } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { EVENT_RSVPS, type EventRsvpsPort } from '../../event/rsvps/event-rsvps.port.js';
import { TicketOrderService } from './ticket-order.service.js';

@Injectable()
export class TicketCancelListener {
  constructor(
    private readonly orders: TicketOrderService,
    @Inject(EVENT_RSVPS) private readonly events: EventRsvpsPort,
  ) {}

  @OnDomainEvent('event.cancelled')
  async onCancelled(envelope: DomainEventEnvelope): Promise<void> {
    const eventId = envelope.subject.type === 'event' ? envelope.subject.id : undefined;
    if (eventId === undefined) return;
    const event = await this.events.factsFor(eventId);
    if (event?.type !== 'meetup' || event.status !== 'cancelled' || !event.isPaid) return;
    if (event.organizerUserId === null) return;
    await this.orders.refundEvent(eventId, event.organizerUserId);
  }
}
