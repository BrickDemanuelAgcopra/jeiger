/**
 * The events `modules/social` publishes (`SOC-1`, `INB-1`; `call.updated` for
 * `SOC-3` since TASK-104a).
 *
 * **A failed publish is logged and never thrown** — the trade every publisher
 * in this repository makes: the write is already committed, so the API's answer
 * is correct, and a lost event costs a stale cache until the next write rather
 * than a wrong one.
 *
 * ## `social.blocked` carries no reason, and that is the point
 *
 * Feature map §19 requires a block to hide both directions "everywhere —
 * search, dating, groups, events". Most of those modules ask `SOCIAL_GRAPH` at
 * query time. The ones that cannot are the ones holding a *derived* copy of the
 * graph — P65's `people_index` documents, a cached candidate list — because a
 * block has to take effect on an index built yesterday. This event is what
 * invalidates them.
 *
 * It names both accounts and whether the block was placed or lifted. It does
 * **not** say who blocked whom is interesting, or why: a Redis stream every
 * module's consumer group can read is not the place for the second, and the
 * first is already implied by the pair.
 *
 * ## `message.sent` carries no body
 *
 * It is the CRM-sync seam §24 asks for and the trigger P84's lead summaries
 * hang off, so it names the conversation, the sender and the business. Putting
 * the text on a stream that every consumer group in the platform can read would
 * be the one place private correspondence should not be — and no consumer needs
 * it: one that wants the message reads the thread it has just been told about,
 * through the module that owns it.
 *
 * ## `conversation.updated` is one name for everything that is not a message
 *
 * Opened, renamed, a participant added or gone, a business thread's status
 * moved. The `collection.updated` argument: the consumers all react the same
 * way — a cached inbox page revalidates, a CRM integration syncs the thread —
 * and `payload.change` says which part moved. Six names would be six
 * subscriptions doing one thing.
 */

import { Injectable, Logger } from '@nestjs/common';
import type {
  BusinessThreadStatus,
  CallEndReason,
  CallMedia,
  CallStatus,
  ConversationKind,
  MessageKind,
} from '@jeiger/contracts';

import { EventBusPublisher } from '../../infra/event-bus/event-bus.publisher.js';

/** Which part of a conversation moved. */
export type ConversationChange =
  | 'created'
  | 'renamed'
  | 'participant_added'
  | 'participant_left'
  | 'status_changed'
  | 'archived'
  | 'deleted';

@Injectable()
export class SocialEvents {
  private readonly logger = new Logger(SocialEvents.name);

  constructor(private readonly events: EventBusPublisher) {}

  /**
   * @param actorId Who placed or lifted the block. The *subject* is the pair,
   * so a consumer invalidating an index does not have to care which way round
   * it was.
   */
  async blocked(actorId: string, otherId: string, active: boolean): Promise<void> {
    await this.publish('social.blocked', {
      name: 'social.blocked' as const,
      actor: { type: 'user' as const, id: actorId },
      subject: { type: 'user', id: otherId },
      payload: { userIds: [actorId, otherId].toSorted(), active },
    });
  }

  async messageSent(input: {
    conversationId: string;
    messageId: string;
    senderId: string;
    kind: ConversationKind;
    /** P71: the message's own kind, so a consumer can tell a move from a platform line. */
    messageKind: MessageKind;
    businessId: string | null;
    recipientIds: readonly string[];
  }): Promise<void> {
    await this.publish('message.sent', {
      name: 'message.sent' as const,
      actor: { type: 'user' as const, id: input.senderId },
      subject: { type: 'conversation', id: input.conversationId },
      payload: {
        conversationId: input.conversationId,
        messageId: input.messageId,
        kind: input.kind,
        messageKind: input.messageKind,
        /*
         * P71. The author, which P67's first-move listener reads and which the
         * payload never carried — the backstop behind the send path's
         * `afterSent` was answering "not a match" for every envelope. `null`
         * for a `system` line: the envelope's actor is the conversation's
         * creator there, and nobody wrote it.
         */
        senderId: input.messageKind === 'system' ? null : input.senderId,
        businessId: input.businessId,
        // Ids only. Who was told, never what they were told.
        recipientIds: [...input.recipientIds],
      },
    });
  }

  async conversationUpdated(input: {
    conversationId: string;
    change: ConversationChange;
    actorId: string;
    kind: ConversationKind;
    businessId: string | null;
    status: BusinessThreadStatus | null;
    /** P101b: the subject a system thread is about; omitted (= `null`) for a person's own. */
    subjectType?: string | null;
  }): Promise<void> {
    await this.publish('conversation.updated', {
      name: 'conversation.updated' as const,
      actor: { type: 'user' as const, id: input.actorId },
      subject: { type: 'conversation', id: input.conversationId },
      payload: {
        change: input.change,
        conversationId: input.conversationId,
        kind: input.kind,
        businessId: input.businessId,
        status: input.status,
        subjectType: input.subjectType ?? null,
      },
    });
  }

  /**
   * TASK-104a · `SOC-3`. A call rang, was answered or ended. Ids and the state
   * only — never an SDP, a candidate or an address; `actorId` is `null` for a
   * transition the timer made.
   */
  async callUpdated(input: {
    callId: string;
    conversationId: string;
    callerId: string | null;
    calleeId: string | null;
    media: CallMedia;
    status: CallStatus;
    endReason: CallEndReason | null;
    actorId: string | null;
  }): Promise<void> {
    await this.publish('call.updated', {
      name: 'call.updated' as const,
      actor:
        input.actorId === null
          ? { type: 'system' as const }
          : { type: 'user' as const, id: input.actorId },
      subject: { type: 'call', id: input.callId },
      payload: {
        callId: input.callId,
        conversationId: input.conversationId,
        callerId: input.callerId,
        calleeId: input.calleeId,
        media: input.media,
        status: input.status,
        endReason: input.endReason,
      },
    });
  }

  private async publish(
    name: string,
    envelope: Parameters<EventBusPublisher['publish']>[0],
  ): Promise<void> {
    try {
      await this.events.publish(envelope);
    } catch (error) {
      this.logger.error(
        `Could not publish ${name}: ` + (error instanceof Error ? error.message : String(error)),
      );
    }
  }
}
