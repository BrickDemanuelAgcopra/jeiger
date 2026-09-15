/**
 * `rsvp.updated` → out of the event chat (`SOC-4`; P50 · TASK-050).
 *
 * An RSVP that became `not_going` or `removed` is somebody who is no longer
 * coming, and the chat is for the people who are. `EventChats` checks they do
 * not still attend another way first. A Yes or Maybe adds nobody: the chat is
 * joined, not assigned.
 *
 * Best-effort and idempotent: a person already out, or an event with no chat,
 * is nothing to do; a failure is logged, never rethrown.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { EventChats } from './event-chat.service.js';

const NO_LONGER_COMING = new Set(['not_going', 'removed']);

@Injectable()
export class RsvpChatListener {
  private readonly logger = new Logger(RsvpChatListener.name);

  constructor(private readonly chats: EventChats) {}

  @OnDomainEvent('rsvp.updated')
  async handle(envelope: DomainEventEnvelope): Promise<void> {
    const payload = (envelope.payload ?? {}) as {
      readonly eventId?: unknown;
      readonly userId?: unknown;
      readonly status?: unknown;
    };
    if (typeof payload.status !== 'string' || !NO_LONGER_COMING.has(payload.status)) return;
    if (typeof payload.eventId !== 'string' || typeof payload.userId !== 'string') return;

    try {
      await this.chats.leaveIfNotAttending(payload.eventId, payload.userId);
    } catch (error) {
      this.logger.warn(
        `could not take ${payload.userId} out of the chat for ${payload.eventId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
