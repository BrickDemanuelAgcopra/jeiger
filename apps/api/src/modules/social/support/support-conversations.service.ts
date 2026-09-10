/**
 * `SUPPORT_CONVERSATIONS` — feature map §38's restricted conversation viewer,
 * implemented where the rows are (`SOC-1`, `TS-1`).
 *
 * `modules/trust` owns the console and may not read `conversations` or
 * `messages`; this module owns both and must not decide who may see them. So
 * the split is the one every port in this repository makes: the console asks a
 * question, this class answers it, and the *authorisation* — the permission,
 * the mandatory reason, the `admin_audit` row written before a single message
 * is returned — is `AdminSupportController`'s.
 *
 * ## What it will not do
 *
 * **It has no filters and no search.** `thread(id, limit)` and
 * `listFor(userId, limit)`, and that is the whole surface. A support console
 * that could search message bodies platform-wide would be a surveillance tool
 * with a customer-service label on it, and the arguments for adding one always
 * sound reasonable.
 *
 * **A deleted message stays deleted.** `softDelete` sets `deleted_at` and the
 * body is not returned; this reports `removed: true` with an empty body rather
 * than reaching past it. An agent needs to know a message was there — a
 * conversation with a hole in it is unreadable — and does not need to know what
 * it said.
 *
 * **It reads the newest page and no further.** No cursor, no pagination. The
 * question a support ticket asks is "what happened recently", and an endpoint
 * that could walk a thread to its beginning is an export.
 */

import { Injectable } from '@nestjs/common';

import { ConversationStore } from '../messaging/conversation.store.js';
import { MessageStore } from '../messaging/message.store.js';
import type {
  SupportConversationView,
  SupportConversationsPort,
} from '../../trust/support/support-conversations.port.js';

/**
 * How far back a page may reach.
 *
 * `MessageStore.page` walks month buckets and needs a floor; a year is well
 * past what a support ticket is about and short enough that the scan is
 * bounded.
 */
const LOOKBACK_MS = 365 * 24 * 60 * 60 * 1000;

@Injectable()
export class SupportConversationsService implements SupportConversationsPort {
  constructor(
    private readonly conversations: ConversationStore,
    private readonly messages: MessageStore,
  ) {}

  /** The threads this account is in — metadata only, no bodies. */
  async listFor(userId: string, limit: number): Promise<readonly SupportConversationView[]> {
    const ids = (await this.conversations.conversationIdsFor(userId, { includeLeft: true })).slice(
      0,
      limit,
    );
    const rows = await this.conversations.hydrate(ids);

    return ids
      .map((id) => rows.get(id))
      .filter((row): row is NonNullable<typeof row> => row !== undefined)
      .map((row) => ({
        conversationId: row.id,
        kind: row.kind,
        /*
         * Empty on the list, populated on the thread. Listing every participant
         * of every thread would hand an agent the whole of somebody's social
         * graph for a page whose job is "find the conversation you were told
         * about"; the thread they then open names its own.
         */
        participantIds: [],
        messages: [],
      }));
  }

  async thread(conversationId: string, limit: number): Promise<SupportConversationView | null> {
    const rows = await this.conversations.hydrate([conversationId]);
    const conversation = rows.get(conversationId);
    if (conversation === undefined) return null;

    const [participants, messages] = await Promise.all([
      // Everyone who was ever in the thread, including those who left: a reader
      // has to be able to resolve every `senderId` against something.
      this.conversations.participantsOf(conversationId),
      this.messages.page(conversationId, limit, undefined, new Date(Date.now() - LOOKBACK_MS)),
    ]);

    return {
      conversationId,
      kind: conversation.kind,
      participantIds: participants.map((row) => row.userId),
      messages: messages.map((message) => ({
        id: message.id,
        senderId: message.senderId,
        body: message.deletedAt === null ? message.body : '',
        sentAt: message.sentAt.toISOString(),
        removed: message.deletedAt !== null,
      })),
    };
  }
}
