/**
 * `message.sent` in a `match` chat → the first move (P67 · `DATE-4`).
 *
 * The at-least-once backstop behind the synchronous `afterSent` hook
 * (`MatchChatGate`): the hook runs inside the send and can be lost with a
 * crashed process, the stream is redelivered until acknowledged. Both call
 * `recordFirstMove`, which writes `first_message_at` once and does nothing
 * the second time.
 */

import { Injectable, Logger } from '@nestjs/common';
import { isFirstMoveKind, type DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { MatchService } from './match.service.js';

@Injectable()
export class MatchFirstMoveListener {
  private readonly logger = new Logger(MatchFirstMoveListener.name);

  constructor(private readonly matches: MatchService) {}

  @OnDomainEvent('message.sent')
  async onMessageSent(envelope: DomainEventEnvelope): Promise<void> {
    await this.handle(envelope);
  }

  async handle(envelope: DomainEventEnvelope): Promise<'recorded' | 'already' | 'not_a_match'> {
    const payload = (envelope.payload ?? {}) as {
      conversationId?: unknown;
      kind?: unknown;
      messageKind?: unknown;
      senderId?: unknown;
    };
    if (
      payload.kind !== 'match' ||
      // P71: a platform line on somebody's behalf (a verification request) is
      // not a move. An envelope from before the field existed is a move, as
      // it always was.
      (typeof payload.messageKind === 'string' && !isFirstMoveKind(payload.messageKind)) ||
      typeof payload.conversationId !== 'string' ||
      typeof payload.senderId !== 'string'
    ) {
      return 'not_a_match';
    }
    const recorded = await this.matches.recordFirstMove(
      payload.conversationId,
      payload.senderId,
      new Date(envelope.occurredAt),
    );
    if (recorded)
      this.logger.debug(`first move recorded for conversation ${payload.conversationId}`);
    return recorded ? 'recorded' : 'already';
  }
}
