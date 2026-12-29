/**
 * `message.sent` → inbox automation (TASK-332 · `INB-2`).
 *
 * Only a **person's** message in a business thread: a system line has no
 * sender (`senderId: null`), which is also what keeps an automatic line from
 * answering itself. A failure is logged and **not** rethrown — the message was
 * sent and delivered, and an automatic reply that could not be worked out is
 * not a reason to redeliver somebody's message through every other listener.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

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
