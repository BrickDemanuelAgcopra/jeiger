/* oxlint-disable no-await-in-loop -- one contributor per kind; the loop is over at most a handful. */
/**
 * "May this person write into this conversation right now?" — the half of
 * the question `modules/social` cannot answer for a kind another module
 * governs (P67 · `DATE-4`; feature map §15 "chat unlock"; ADR-075 §3).
 *
 * `GATED_CONVERSATION_KINDS` names the kinds whose every send needs the
 * owning module's decision: a `match` chat is locked until the first-move
 * rule, the timer, Date Mode and the match's own status say otherwise, and
 * all four are `matches` columns this module may not read. So it is the
 * contributor pattern (`ViewerRelationRegistry`, `DateEventMatchRegistry`):
 * the owner registers one hook for its kind in its own `onModuleInit`, and
 * `MessageService` and the chat gateway ask here.
 *
 * ## It fails closed, everywhere it can
 *
 * - a **gated kind with nobody registered refuses** — that is every
 *   deployment where `DatingModule` is absent, and a locked kind with no lock
 *   would be the `DATE-4` bypass the "catalogued, not creatable" note in
 *   `CONVERSATION_KINDS` exists to prevent;
 * - a contributor that **throws refuses**, with the reason `locked` and no
 *   detail — a message delivered into a chat whose rule could not be read
 *   cannot be taken back, while one refused for the length of an outage is
 *   sent later;
 * - an **ungated kind** (`direct`, `group`, …) is allowed here and governed
 *   by the checks `MessageService` already makes.
 *
 * `afterSent` is the owner's chance to learn that a message landed — the
 * first move is what stops a match's timer — and is best-effort: the message
 * is durable by then, and the owner also subscribes to `message.sent` as the
 * at-least-once backstop.
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  GATED_CONVERSATION_KINDS,
  type ConversationKind,
  type MatchChatLockReason,
} from '@jeiger/contracts';

/** What a contributor is told about the conversation. Never the messages. */
export interface GatedConversation {
  readonly id: string;
  readonly kind: ConversationKind;
  readonly subjectType: string | null;
  readonly subjectId: string | null;
}

export type SendDecision =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      /** The owner's closed reason, or `null` when the owner could not answer. */
      readonly reason: MatchChatLockReason | null;
    };

export interface ConversationRulesContributor {
  /** The kind this contributor governs — one contributor per kind. */
  readonly kind: ConversationKind;
  maySend(conversation: GatedConversation, senderId: string, now: Date): Promise<SendDecision>;
  /** A message landed. Optional; a throw is logged and never fails the send. */
  afterSent?(conversation: GatedConversation, senderId: string, sentAt: Date): Promise<void>;
}

const GATED: ReadonlySet<string> = new Set(GATED_CONVERSATION_KINDS);

@Injectable()
export class ConversationRulesRegistry {
  private readonly logger = new Logger(ConversationRulesRegistry.name);
  private readonly contributors = new Map<ConversationKind, ConversationRulesContributor>();

  register(contributor: ConversationRulesContributor): void {
    if (this.contributors.has(contributor.kind)) {
      throw new Error(
        `a conversation-rules contributor for "${contributor.kind}" is already registered`,
      );
    }
    this.contributors.set(contributor.kind, contributor);
    this.logger.log(`Registered conversation-rules contributor for "${contributor.kind}"`);
  }

  /** The kinds something answers for. Empty means every gated kind refuses. */
  claimed(): ConversationKind[] {
    return [...this.contributors.keys()].toSorted();
  }

  isGated(kind: ConversationKind): boolean {
    return GATED.has(kind);
  }

  async maySend(
    conversation: GatedConversation,
    senderId: string,
    now: Date = new Date(),
  ): Promise<SendDecision> {
    const contributor = this.contributors.get(conversation.kind);
    if (contributor === undefined) {
      if (!GATED.has(conversation.kind)) return { allowed: true };
      this.logger.warn(
        `conversation ${conversation.id} is a "${conversation.kind}" and nothing governs that kind; refusing`,
      );
      return { allowed: false, reason: null };
    }
    try {
      return await contributor.maySend(conversation, senderId, now);
    } catch (error) {
      this.logger.error(
        `conversation-rules contributor for "${conversation.kind}" could not answer for ${conversation.id}; refusing: ` +
          (error instanceof Error ? error.message : String(error)),
      );
      return { allowed: false, reason: null };
    }
  }

  /** Tell the owner a message landed. Never throws. */
  async afterSent(conversation: GatedConversation, senderId: string, sentAt: Date): Promise<void> {
    const contributor = this.contributors.get(conversation.kind);
    if (contributor?.afterSent === undefined) return;
    try {
      await contributor.afterSent(conversation, senderId, sentAt);
    } catch (error) {
      this.logger.error(
        `conversation-rules contributor for "${conversation.kind}" failed afterSent for ${conversation.id}: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }
}
