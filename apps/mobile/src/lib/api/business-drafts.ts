/**
 * AI drafts of a reply, from the phone (TASK-333 · `INB-2`, `AI-1`).
 *
 * The dashboard's own two routes with the member's own session. Each answers
 * words for the reply box and **sends nothing**: no route sends a draft, so the
 * screen's own Send or Post reply stays the approval. The API asks
 * `permission.inbox.manage` for a thread and whoever may reply for a review.
 *
 * `null` is "no draft": AI is switched off, no prompt is written, the model
 * refused or timed out, or the answer is not the wire shape. What reads the
 * answer is the contracts' `replyDraftTextOf` (`ReplyDraftSchema.loose()`), the
 * dashboard's too, so the transport is asked for the body unjudged.
 *
 * A module of its own: the screens' earlier suites mock `business-desk`,
 * `business-counter` and `social` whole, and a function added to one of those
 * would be `undefined` there.
 */

import { replyDraftTextOf } from '@jeiger/contracts';
import { z } from 'zod';

import { api } from './client';

const Unjudged = z.unknown();

/** A draft of a reply to a customer thread. Nothing is sent. */
export async function draftThreadReply(
  businessId: string,
  conversationId: string,
): Promise<string | null> {
  return replyDraftTextOf(
    await api(
      {
        method: 'POST',
        path: `/businesses/${encodeURIComponent(businessId)}/inbox/${encodeURIComponent(conversationId)}/reply-draft`,
      },
      Unjudged,
    ),
  );
}

/** A draft of a reply to a review. Nothing is posted. */
export async function draftReviewReply(reviewId: string): Promise<string | null> {
  return replyDraftTextOf(
    await api(
      { method: 'POST', path: `/reviews/${encodeURIComponent(reviewId)}/reply-draft` },
      Unjudged,
    ),
  );
}
