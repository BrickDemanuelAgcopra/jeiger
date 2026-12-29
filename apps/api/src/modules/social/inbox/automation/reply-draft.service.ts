/**
 * An AI draft of a reply to a customer thread (TASK-333 · `INB-2`, `AI-1`).
 *
 * **It proposes words and sends nothing.** There is no method here, and no
 * route anywhere, that posts a draft: the answer goes back to the reply box,
 * and the message is sent by the person through the route every message uses.
 * That is the whole of "no draft is sent without an approval".
 *
 * The engine applies its own gates — the global kill switch, the prompt's
 * feature key and daily limit, the PII scrubber — and any refusal is "no
 * draft", never an error: a console that cannot draft still replies.
 */

import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  NO_REPLY_DRAFT,
  REPLY_DRAFT_THREAD_MESSAGES,
  cleanReplyDraft,
  type ReplyDraft,
} from '@jeiger/contracts';

import { AI_ENGINE, type AiCallContext, type AiEnginePort } from '../../../ai/ai.port.js';
import { runBounded } from '../../../ai/bounded-run.js';
import { ConfigStore } from '../../../config/config-store.service.js';
import { MessageStore } from '../../messaging/message.store.js';
import { BusinessInboxService } from '../business-inbox.service.js';

@Injectable()
export class ReplyDraftService {
  constructor(
    private readonly inbox: BusinessInboxService,
    private readonly messages: MessageStore,
    private readonly config: ConfigStore,
    // A root without `AiModule` drafts nothing.
    @Optional() @Inject(AI_ENGINE) private readonly ai: AiEnginePort | null = null,
  ) {}

  /** A draft for this business's thread. Throws only what reading the thread throws (not found). */
  async draftFor(
    businessId: string,
    conversationId: string,
    context: AiCallContext,
  ): Promise<ReplyDraft> {
    // First, and not caught: a thread that is not this business's is a 404, not "no draft".
    const conversation = await this.inbox.thread(businessId, conversationId);
    if (this.ai === null) return NO_REPLY_DRAFT;

    try {
      const [promptKey, timeoutMs, team, recent] = await Promise.all([
        this.config.get('inbox.reply_draft_prompt_key'),
        this.config.get('inbox.reply_draft_timeout_ms'),
        this.inbox.teamOf(businessId),
        this.messages.page(
          conversationId,
          REPLY_DRAFT_THREAD_MESSAGES,
          undefined,
          conversation.createdAt,
        ),
      ]);
      const written = recent
        .filter((message) => message.deletedAt === null && message.body.trim().length > 0)
        .toReversed()
        .map((message) => ({
          // Who spoke, never who they are: no name, no id.
          from:
            message.senderId === null
              ? 'system'
              : team.includes(message.senderId)
                ? 'business'
                : 'customer',
          text: message.body,
        }));
      // Nothing from the customer is nothing to answer.
      if (!written.some((line) => line.from === 'customer')) {
        return { draft: null, aiAvailable: true };
      }

      const text = await runBounded(
        this.ai,
        promptKey,
        { title: conversation.title ?? '', conversation: JSON.stringify(written) },
        context,
        timeoutMs,
      );
      const draft = cleanReplyDraft(text);
      return draft === null ? NO_REPLY_DRAFT : { draft, aiAvailable: true };
    } catch {
      return NO_REPLY_DRAFT;
    }
  }
}
