/**
 * The words of an AI-drafted reply on the phone (TASK-333 · `INB-2`, `AI-1`).
 *
 * The phone has no message catalogue, so these are the dashboard's English
 * (`apps/business/messages/en.json`, `inbox.draft*` and `reviews.draft*`), held
 * word for word by a test. The button says the draft is AI's, as it does there.
 */

import type { Refusal } from '@/lib/api/refusal';

export const DRAFT_BUTTON = 'Draft a reply with AI';

export interface DraftWords {
  /** Under the button, before anything is asked. */
  readonly hint: string;
  /** Once the draft is in the box. */
  readonly ready: string;
}

/** A customer thread: the person sends. */
export const THREAD_DRAFT_WORDS: DraftWords = {
  hint: 'The draft goes in the reply box. Nothing is sent until you press Send.',
  ready: 'Draft added to the reply box. Read it before you send.',
};

/** A review: the person posts. */
export const REVIEW_DRAFT_WORDS: DraftWords = {
  hint: 'The draft goes in the reply box. Nothing is posted until you post it.',
  ready: 'Draft added to the reply box. Read it before you post.',
};

/** AI is off, no prompt is written, or the model gave nothing: the dashboard's sentence. */
export const NO_DRAFT = 'No draft is available right now. Write your reply as usual.';

/** The draft and what is already typed are together longer than the box takes. */
export const DRAFT_TOO_LONG =
  'The draft does not fit below what you have written. Nothing was changed.';

/**
 * Why no draft came. A lost answer is said plainly, because asking wrote
 * nothing and there is nothing to check; anything else is the API's sentence.
 */
export function draftRefusal(refusal: Refusal): string {
  return refusal.code === 'network'
    ? 'No answer came back, so there is no draft. Write your reply as usual.'
    : refusal.message;
}
