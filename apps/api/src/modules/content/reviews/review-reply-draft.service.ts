/**
 * An AI draft of an owner's reply to a review (TASK-333 · `INB-2`, `AI-1`).
 *
 * **It proposes words and posts nothing.** The answer fills the reply box; the
 * reply is posted by the person through `POST /reviews/:id/replies`, where
 * they also choose who sees it — a draft never chooses an audience.
 *
 * Only somebody who may reply may ask (`canActAsOwner`, the reply route's own
 * rule), so a draft is never a way to read a review one could not answer. The
 * model is shown the rating and the words, and nothing about who wrote them.
 */

import { Inject, Injectable, Optional } from '@nestjs/common';
import { NO_REPLY_DRAFT, cleanReplyDraft, type ReplyDraft } from '@jeiger/contracts';

import { AI_ENGINE, type AiEnginePort } from '../../ai/ai.port.js';
import { runBounded } from '../../ai/bounded-run.js';
import { ConfigStore } from '../../config/config-store.service.js';
import type { Principal } from '../../identity/identity.types.js';
import { ContentSubjectRegistry } from '../subjects/content-subject.registry.js';
import { ReviewRejectedError } from './review.service.js';
import { ReviewNotFoundError, ReviewStore } from './review.store.js';

@Injectable()
export class ReviewReplyDraftService {
  constructor(
    private readonly store: ReviewStore,
    private readonly subjects: ContentSubjectRegistry,
    private readonly config: ConfigStore,
    // A root without `AiModule` drafts nothing.
    @Optional() @Inject(AI_ENGINE) private readonly ai: AiEnginePort | null = null,
  ) {}

  async draftFor(reviewId: string, principal: Principal): Promise<ReplyDraft> {
    const review = await this.store.require(reviewId).catch((error: unknown) => {
      if (error instanceof ReviewNotFoundError) {
        throw new ReviewRejectedError('not_found', 'No such review.');
      }
      throw error;
    });
    if (!(await this.subjects.canActAsOwner(review.entityType, review.entityId, principal))) {
      throw new ReviewRejectedError(
        'forbidden',
        'Only the owner of what was reviewed can reply to a review of it.',
      );
    }
    if (this.ai === null) return NO_REPLY_DRAFT;

    try {
      const [promptKey, timeoutMs] = await Promise.all([
        this.config.get('review.reply_draft_prompt_key'),
        this.config.get('inbox.reply_draft_timeout_ms'),
      ]);
      const text = await runBounded(
        this.ai,
        promptKey,
        { rating: String(review.rating), review: review.text ?? '' },
        { userId: principal.id, audience: 'business', roles: principal.roles },
        timeoutMs,
      );
      const draft = cleanReplyDraft(text);
      return draft === null ? NO_REPLY_DRAFT : { draft, aiAvailable: true };
    } catch {
      return NO_REPLY_DRAFT;
    }
  }
}
