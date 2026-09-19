/**
 * `message.sent` → a lead's first response (P80 · `SVC-1`; feature map §21 row
 * 4, "auto-measured").
 *
 * A business that answers a quote request by writing in its thread has
 * responded as surely as one that sent a quote. The listener asks whether the
 * conversation is a lead's and the author is not the customer, and records the
 * instant once — the conditional update in `markFirstResponse` makes a
 * redelivered envelope harmless. A `system` line (the platform writing on
 * somebody's behalf, `senderId: null`) is never an answer.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../infra/event-bus/on-domain-event.decorator.js';
import { LeadService } from './leads/lead.service.js';

@Injectable()
export class ServicesMessageListener {
  private readonly logger = new Logger(ServicesMessageListener.name);

  constructor(private readonly leads: LeadService) {}

  @OnDomainEvent('message.sent')
  async onMessageSent(envelope: DomainEventEnvelope): Promise<void> {
    await this.handle(envelope);
  }

  async handle(envelope: DomainEventEnvelope): Promise<'recorded' | 'ignored'> {
    const payload = (envelope.payload ?? {}) as {
      conversationId?: unknown;
      kind?: unknown;
      senderId?: unknown;
    };
    if (
      payload.kind !== 'user_business' ||
      typeof payload.conversationId !== 'string' ||
      typeof payload.senderId !== 'string'
    ) {
      return 'ignored';
    }
    try {
      const recorded = await this.leads.onThreadMessage(
        payload.conversationId,
        payload.senderId,
        new Date(envelope.occurredAt),
      );
      return recorded ? 'recorded' : 'ignored';
    } catch (error) {
      // Rethrown: a lost first response would understate a business's response
      // rate for good, and the bus redelivers.
      this.logger.error(
        `could not record a response in ${payload.conversationId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      throw error;
    }
  }
}
