/**
 * The words the phone's Q&A and voice-search screens say (TASK-094g).
 *
 * The web's English (`apps/web/messages/en.json`, `qa`, `search.voice` and
 * `search.interpreted`), because the phone has no message catalogue — wording
 * stays per surface, the decisions are `@jeiger/contracts`' (P88g's rule).
 */

import type { CommunityPostStatus, InterpretedField, QaCitationKind } from '@jeiger/contracts';

export const QA_COPY = {
  title: 'Questions & answers',
  someone: 'Someone',
  edited: 'edited',
  fromTheBusiness: 'From the business',
  noAnswersYet: 'No answers yet.',
  answer: 'Answer',
  follow: 'Follow',
  following: 'Following',
  report: 'Report',
  askHeading: (name: string): string => `Ask ${name} a question`,
  categoryOff: 'This kind of listing does not take questions on JEIGER.',
  signInToAsk: 'Questions and answers are open to anyone with an account.',
  noSection: 'There is no questions section on this listing.',
  noQuestionsYet: 'Nobody has asked anything yet. Be the first.',
  moreQuestions: 'More questions',
  backToAll: 'All questions about this listing',
  sortLabel: 'Order the questions',
  sort: { helpful: 'Most helpful', newest: 'Newest' },
  askLabel: 'Your question',
  askPlaceholder: 'Is there parking nearby?',
  askSubmit: 'Ask',
  answerLabel: 'Your answer',
  answerPlaceholder: 'Answer from what you know first-hand.',
  answerSubmit: 'Post answer',
} as const;

export function questionCountTitle(count: number): string {
  if (count === 0) return 'Questions';
  return count === 1 ? '1 question' : `${String(count)} questions`;
}

export function seeAllAnswers(count: number): string {
  return `See all ${String(count)} answers`;
}

export function charactersLeft(count: number): string {
  return count === 1 ? '1 character left' : `${String(count)} characters left`;
}

/** The vote button's label: the count once anybody has voted. */
export function helpfulButton(count: number): string {
  return count === 0 ? 'Helpful' : `Helpful · ${String(count)}`;
}

/** The count alone, where this reader may not vote (their own answer). */
export function helpfulCountSentence(count: number): string {
  if (count === 0) return 'No one has found this helpful yet';
  return count === 1 ? '1 person found this helpful' : `${String(count)} people found this helpful`;
}

/** A tombstone keeps its place, and says who took the words away. */
export function tombstoneSentence(
  kind: 'question' | 'answer',
  status: CommunityPostStatus,
): string {
  const removed = status === 'removed';
  if (kind === 'question') {
    return removed
      ? 'This question was removed by Trust & Safety.'
      : 'This question was withdrawn by whoever asked it.';
  }
  return removed
    ? 'This answer was removed by Trust & Safety.'
    : 'This answer was withdrawn by whoever wrote it.';
}

export const QA_REPORT_COPY = {
  title: { question: 'Report this question', answer: 'Report this answer' },
  reason: 'Reason',
  note: 'What is wrong with it',
  noteOptional: 'Anything else (optional)',
  submit: 'Send report',
  filed: 'Thank you. Trust & Safety will look at it.',
  // A question is *about* the listing, so the listing is not the one reading it (q558).
  goesToTrustAndSafety: "Reports go to JEIGER's Trust & Safety team, not to this business.",
} as const;

export const QA_AI_COPY = {
  title: (name: string): string => `Ask about ${name}`,
  intro:
    'An answer put together from this listing, its reviews and the answers people have already given — with the exact words it came from, so you can check it.',
  label: 'What do you want to know?',
  placeholder: 'Do they take walk-ins?',
  submit: 'Get an answer',
  unavailable:
    'No answer could be put together for that. The questions below are answered by people.',
  sources: 'Where this came from',
} as const;

export const CITATION_KIND_LABEL: Record<QaCitationKind, string> = {
  listing: 'From the listing',
  review: 'From a review',
  answer: 'From an earlier answer',
};

/* ------------------------------------------------------------ voice search */

export const VOICE_COPY = {
  start: 'Search by voice',
  stop: 'Stop recording',
  recording: 'Recording. Press again when you have finished.',
  sending: 'Listening to what you said…',
  heardNothing: 'Nothing was heard. Try again, or type it.',
  noMicrophone: 'No microphone is available, so typing it is the way in.',
  failed: 'That recording could not be sent. Try typing instead.',
} as const;

/**
 * A refused recording, worded by **status** (TASK-094g).
 *
 * Voice is the one AI call on the search path that refuses rather than
 * degrading (q567). A 4xx carries the API's own sentence ("That recording is
 * too long.") and that is advice a reader can act on, so it is used; a **5xx
 * carries no message at all** — `AllExceptionsFilter` replaces it (q680) — so
 * `off` and `unavailable` are worded here, by what the reader can still do.
 */
export function voiceRefusalSentence(status: number, apiMessage: string): string {
  if (status === 401) return 'Sign in to search by voice. Typing works either way.';
  if (status === 429) return 'Too many voice searches just now. Try again shortly, or type it.';
  if (status >= 500) return 'Voice search is not available right now. Typing works either way.';
  if (apiMessage.trim().length > 0) return apiMessage;
  if (status === 413) return 'That recording is too long. Try a shorter search.';
  if (status === 415) return 'That recording could not be read. Try again, or type it.';
  return VOICE_COPY.failed;
}

/** "Understood as …" — one chip per field the interpretation filled. */
export const INTERPRETED_HEADING = 'Understood as';

export function interpretedChipLabel(field: InterpretedField, count: number): string {
  const plural = (one: string, many: string): string =>
    count === 1 ? one : `${String(count)} ${many}`;
  switch (field) {
    case 'categoryIds':
      return plural('a category', 'categories');
    case 'locationId':
      return 'a place';
    case 'types':
      return plural('one kind of result', 'kinds of result');
    case 'openNow':
      return 'open now';
    case 'priceLevels':
      return plural('a price', 'prices');
    case 'minRating':
      return 'a minimum rating';
    case 'formats':
      return plural('a format', 'formats');
    case 'timesOfDay':
      return plural('a time of day', 'times of day');
  }
}

export function interpretedRemoveLabel(field: InterpretedField): string {
  return `Search without ${interpretedChipLabel(field, 1)}`;
}

export function inferredSentence(inferred: readonly string[]): string {
  return `Read as: ${inferred.join(' · ')}`;
}
