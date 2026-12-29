/**
 * AI-drafted replies (TASK-333 · `INB-2`, `AI-1`).
 *
 * A model proposes words for a business to answer a message or a review. The
 * draft is **put in the reply box and nothing else**: there is no route that
 * sends one, so a person reads it, changes it and presses the same Send they
 * always press. This file holds the wire shape and the one rule about what a
 * model's answer may become.
 */

import { z } from 'zod';

/** The longest draft offered. A reply box takes no more. */
export const REPLY_DRAFT_MAX = 2000;

/** How many of a thread's latest messages a draft is grounded in. */
export const REPLY_DRAFT_THREAD_MESSAGES = 12;

/** `POST …/reply-draft`. `draft` is null whenever nothing usable came back. */
export const ReplyDraftSchema = z
  .object({
    draft: z.string().min(1).max(REPLY_DRAFT_MAX).nullable(),
    /** False when AI is switched off, unconfigured, refused or timed out. */
    aiAvailable: z.boolean(),
  })
  .strict();
export type ReplyDraft = z.infer<typeof ReplyDraftSchema>;

export const NO_REPLY_DRAFT: ReplyDraft = { draft: null, aiAvailable: false };

/**
 * The words a `…/reply-draft` answer holds for the reply box, or `null`: no
 * draft came back, or the answer is not the wire shape. Both clients read the
 * route with this, so neither offers a draft the other would call none.
 */
export function replyDraftTextOf(answer: unknown): string | null {
  const parsed = ReplyDraftSchema.loose().safeParse(answer);
  return parsed.success ? parsed.data.draft : null;
}

/**
 * The reply box once a draft arrives. An empty box takes the draft, and so does
 * a box still holding the last draft untouched (asking again is asking for
 * another). Words a person typed are never replaced: the draft goes below them.
 */
export function replyBoxWithDraft(
  current: string,
  draft: string,
  previousDraft: string | null = null,
): string {
  if (current.trim().length === 0 || current === previousDraft) return draft;
  return `${current.trimEnd()}\n\n${draft}`;
}

const QUOTES: readonly (readonly [string, string])[] = [
  ['"', '"'],
  ['\u201C', '\u201D'],
  ["'", "'"],
];

/**
 * What a model answered, as a draft: trimmed, with one pair of wrapping quotes
 * removed (models like to quote the reply they were asked for), and cut at the
 * limit on a word where there is one. Nothing but whitespace is no draft.
 */
export function cleanReplyDraft(text: string | null | undefined): string | null {
  let draft = (text ?? '').trim();
  for (const [open, close] of QUOTES) {
    if (draft.length >= 2 && draft.startsWith(open) && draft.endsWith(close)) {
      const inner = draft.slice(1, -1);
      // Only when the quotes wrap the whole answer, not when it merely starts and ends with one.
      if (!inner.includes(open) && !inner.includes(close)) draft = inner.trim();
      break;
    }
  }
  if (draft.length === 0) return null;
  if (draft.length <= REPLY_DRAFT_MAX) return draft;
  const cut = draft.slice(0, REPLY_DRAFT_MAX);
  const space = cut.lastIndexOf(' ');
  return (space > REPLY_DRAFT_MAX / 2 ? cut.slice(0, space) : cut).trimEnd();
}
