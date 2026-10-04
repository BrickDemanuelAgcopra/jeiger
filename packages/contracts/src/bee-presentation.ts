/**
 * Dates powered by Bee, as a client draws it — pure rules, no I/O (TASK-105c ·
 * `DATE-7`; ADR-161).
 *
 * Born in `apps/web/src/lib/bee-view.ts` and moved here at TASK-105e, when the
 * phone needed the same answers: which buttons a proposal card shows, which
 * required questions a draft leaves open, which question a refusal belongs to,
 * and why Bee chose somebody. A second copy of any of these could _decide
 * differently_ — the phone offering Accept on a proposal the web says is
 * waiting — which is the bar for a rule living in contracts. What stays per
 * client is how the form is read (the web's `FormData` names) and the wording.
 *
 * The server answers every decision; this module only turns those answers
 * into what a screen draws.
 */

import type { BeeAnswer, BeeAnswerValue, BeeProposal, BeeQuestionView } from './bee.js';
import { cmsLocalized } from './cms.js';
import type { FieldError } from './errors.js';

/* ------------------------------------------------------------ catalogue text */

/** The language a question falls back to when the reader's is missing. */
export const BEE_FALLBACK_LOCALE = 'en';

/**
 * A question's or option's text in `locale`, else in English, else in
 * whatever language the administrator wrote it in — a question is never drawn
 * blank because the catalogue missed one language.
 */
export function beeText(entries: Readonly<Record<string, string>>, locale: string): string {
  return (
    cmsLocalized(entries, locale, BEE_FALLBACK_LOCALE)?.value ?? Object.values(entries)[0] ?? ''
  );
}

/* --------------------------------------------------------------- the draft */

/** A question's answer as a form holds it: option keys, a scale point, or nothing yet. */
export type BeeDraftValue = readonly string[] | number | null;

/** The form's starting state: each question's saved answer, or nothing. */
export function beeDraftOf(
  questions: readonly Pick<BeeQuestionView, 'key'>[],
  answers: readonly BeeAnswer[],
): Readonly<Record<string, BeeDraftValue>> {
  const saved = new Map<string, BeeAnswerValue>(
    answers.map((answer) => [answer.questionKey, answer.value]),
  );
  return Object.fromEntries(
    questions.map((question) => [question.key, saved.get(question.key) ?? null]),
  );
}

/**
 * The draft as the answers a save sends, in the questions' order. A question
 * with nothing picked is left out (the API keeps the previous answer), never
 * sent as a zero or an empty list.
 */
export function beeAnswersOfDraft(
  questions: readonly Pick<BeeQuestionView, 'key'>[],
  draft: Readonly<Record<string, BeeDraftValue>>,
): BeeAnswer[] {
  return questions.flatMap((question): BeeAnswer[] => {
    const value = draft[question.key] ?? null;
    if (value === null || (Array.isArray(value) && value.length === 0)) return [];
    return [
      {
        questionKey: question.key,
        value: typeof value === 'number' ? value : [...(value as readonly string[])],
      },
    ];
  });
}

/** The required questions the draft leaves unanswered — named before a save, decided by the API. */
export function beeUnansweredRequired(
  questions: readonly Pick<BeeQuestionView, 'key' | 'required'>[],
  draft: Readonly<Record<string, BeeDraftValue>>,
): string[] {
  return questions
    .filter((question) => {
      const value = draft[question.key] ?? null;
      return question.required && (value === null || (Array.isArray(value) && value.length === 0));
    })
    .map((question) => question.key);
}

/**
 * The API's refusal of a save, per question. It names an answer by its
 * position in the list sent (`answers.2`, `answers.2.value`); the caller knows
 * that list, so each message lands on its question. A path naming no answer
 * is the form's, under `''`.
 */
export function beeErrorsByQuestion(
  fieldErrors: readonly Pick<FieldError, 'path' | 'message'>[],
  sent: readonly Pick<BeeAnswer, 'questionKey'>[],
): Readonly<Record<string, string>> {
  const errors: Record<string, string> = {};
  for (const error of fieldErrors) {
    const index = /^answers\.(\d+)(?:\.|$)/u.exec(error.path)?.[1];
    const key = index === undefined ? undefined : sent[Number(index)]?.questionKey;
    const at = key ?? '';
    errors[at] = errors[at] === undefined ? error.message : `${errors[at]} ${error.message}`;
  }
  return errors;
}

/* -------------------------------------------------------------- proposals */

/**
 * What one proposal card shows:
 *
 * - `answer` — open, and this person has not answered: Accept and Decline;
 * - `waiting` — open, this person accepted: waiting for the other;
 * - `matched`, `declined`, `expired` — closed, said in a sentence.
 *
 * `answer` is exactly where the API's own table (`beeRespondDecision`) would
 * accept both answers, which the unit test sweeps.
 */
export type BeeProposalStep = 'answer' | 'waiting' | 'matched' | 'declined' | 'expired';

export function beeProposalStepOf(
  proposal: Pick<BeeProposal, 'status' | 'myDecision'>,
): BeeProposalStep {
  switch (proposal.status) {
    case 'matched':
      return 'matched';
    case 'declined':
      return 'declined';
    case 'expired':
      return 'expired';
    case 'open':
      if (proposal.myDecision === 'accepted') return 'waiting';
      // A decline closes a proposal for both, so an open one never carries it.
      return proposal.myDecision === 'declined' ? 'declined' : 'answer';
  }
}

/**
 * Why Bee chose this person: the model's one sentence, or "your answers are
 * alike" when Bee ranked by answers, or nothing — a model's reason that was
 * blank or too long arrives as `null` (q1084) and is never replaced by the
 * answers' sentence, which would claim a ranking Bee did not use.
 */
export type BeeWhy =
  { readonly kind: 'model'; readonly reason: string } | { readonly kind: 'answers' } | null;

export function beeWhyOf(proposal: Pick<BeeProposal, 'reason' | 'rankedBy'>): BeeWhy {
  if (proposal.reason !== null) return { kind: 'model', reason: proposal.reason };
  return proposal.rankedBy === 'answers' ? { kind: 'answers' } : null;
}
