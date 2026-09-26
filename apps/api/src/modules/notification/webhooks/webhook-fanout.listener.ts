/**
 * Every catalogued webhook topic, heard on the bus and fanned out (P91c ·
 * `INT-1`; ADR-120 §3). `api-worker` only (`OutboundWebhooksJobsModule`).
 *
 * The one place a handler per topic is written by hand: `@OnDomainEvent` is a
 * method decorator, so a topic the catalogue gains needs a method here too —
 * and `test/modules/notification/webhooks.test.ts` fails until it has one.
 * A failure rethrows so the bus redelivers; the delivery's UNIQUE key makes a
 * second run create nothing.
 */

import { Injectable } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { WebhookDeliveryService } from './webhook-delivery.service.js';

@Injectable()
export class WebhookFanoutListener {
  constructor(private readonly deliveries: WebhookDeliveryService) {}

  @OnDomainEvent('business.updated')
  async onBusinessUpdated(envelope: DomainEventEnvelope): Promise<void> {
    await this.deliveries.fanOut(envelope);
  }

  @OnDomainEvent('review.created')
  async onReviewCreated(envelope: DomainEventEnvelope): Promise<void> {
    await this.deliveries.fanOut(envelope);
  }

  @OnDomainEvent('reservation.updated')
  async onReservationUpdated(envelope: DomainEventEnvelope): Promise<void> {
    await this.deliveries.fanOut(envelope);
  }

  @OnDomainEvent('waitlist.updated')
  async onWaitlistUpdated(envelope: DomainEventEnvelope): Promise<void> {
    await this.deliveries.fanOut(envelope);
  }

  @OnDomainEvent('service_lead.updated')
  async onLeadUpdated(envelope: DomainEventEnvelope): Promise<void> {
    await this.deliveries.fanOut(envelope);
  }

  @OnDomainEvent('service_appointment.updated')
  async onAppointmentUpdated(envelope: DomainEventEnvelope): Promise<void> {
    await this.deliveries.fanOut(envelope);
  }

  @OnDomainEvent('gift.redeemed')
  async onGiftRedeemed(envelope: DomainEventEnvelope): Promise<void> {
    await this.deliveries.fanOut(envelope);
  }

  @OnDomainEvent('gift.updated')
  async onGiftUpdated(envelope: DomainEventEnvelope): Promise<void> {
    await this.deliveries.fanOut(envelope);
  }
}
