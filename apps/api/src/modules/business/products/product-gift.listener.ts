/**
 * `gift.updated` → the product's `gifts` counter (P76 · `HOME-6`; ADR-084).
 *
 * `modules/commerce` owns the gift and announces it; this module owns the
 * action log and the counters, and counts a gift when its payment has arrived
 * (`change: 'sent'`). The sender is the envelope's actor — the payload carries
 * ids of the gift, the product and the business only.
 *
 * At-least-once, like every consumer (ADR-003): a redelivered envelope writes
 * a second log row, which is an engagement metric off by one, not money — the
 * failure policy `ProductActionService`'s header already states for the log.
 * A failure is logged and acknowledged for the same reason.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { ProductActionService } from './product-action.service.js';

@Injectable()
export class ProductGiftListener {
  private readonly logger = new Logger(ProductGiftListener.name);

  constructor(private readonly actions: ProductActionService) {}

  @OnDomainEvent('gift.updated')
  async handle(envelope: DomainEventEnvelope): Promise<void> {
    const payload = (envelope.payload ?? {}) as {
      readonly productId?: unknown;
      readonly change?: unknown;
    };
    if (payload.change !== 'sent' || typeof payload.productId !== 'string') return;
    const senderId = envelope.actor.type === 'user' ? envelope.actor.id : undefined;
    if (senderId === undefined) return;

    try {
      await this.actions.recordGift(payload.productId, senderId, new Date(envelope.occurredAt));
    } catch (error) {
      this.logger.warn(
        `could not count the gift of ${payload.productId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
