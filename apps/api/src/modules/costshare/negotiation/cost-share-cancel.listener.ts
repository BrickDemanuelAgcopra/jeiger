/**
 * PDD §8.1's "organizer cancel", as a subscription to `event.cancelled`.
 *
 * The organizer cancels an event in one place, `POST /events/:eventId/cancel`,
 * which the event module owns and which publishes `event.cancelled`. A second
 * cancel route here would be two doors to one decision, one of which forgets
 * the cut-off and the reason. So cost-share reacts instead: a negotiating event
 * (`Sent`, `PartiallyAccepted`, `Confirmed`) moves to `Cancelled` and the move is
 * logged; a `Draft`, or an event already `Cancelled` or `Expired`, is left alone
 * — which is also what makes a redelivery harmless.
 *
 * In both `api-core` and `api-worker`, sharing one consumer group as
 * `VenueBookingTriggerListener` does. It never rethrows: a throw leaves the
 * message pending and redelivered behind a failure that will not change.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { NegotiationService } from './negotiation.service.js';

@Injectable()
export class CostShareCancelListener {
  private readonly logger = new Logger(CostShareCancelListener.name);

  constructor(private readonly negotiation: NegotiationService) {}

  @OnDomainEvent('event.cancelled')
  async onCancelled(envelope: DomainEventEnvelope): Promise<void> {
    const eventId =
      envelope.subject.type === 'event'
        ? envelope.subject.id
        : ((envelope.payload ?? {}) as { eventId?: unknown }).eventId;
    if (typeof eventId !== 'string') {
      this.logger.error(`${envelope.name} ${envelope.id} names no event; ignored`);
      return;
    }
    try {
      await this.negotiation.onEventCancelled(eventId);
    } catch (error) {
      this.logger.error(
        `could not cancel the negotiation of ${eventId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
