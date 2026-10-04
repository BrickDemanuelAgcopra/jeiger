/**
 * Dates powered by Bee, as the web draws it — pure rules, no I/O (TASK-105c ·
 * `DATE-7`; ADR-161). The server answers every decision; this module only
 * turns those answers into labels, form fields and which buttons a card shows.
 */

import {
  cmsLocalized,
  type BeeAnswer,
  type BeeAnswerValue,
  type BeeProposal,
  type BeeQuestionKind,
  type BeeQuestionView,
  type FieldError,
} from '@jeiger/contracts';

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

/* --------------------------------------------------------------- the form */

/**
 * The control name of a question's answer. The kind rides in the name, so the
 * action reads the form without a second request for the questions; a name
 * edited to another kind only changes the shape sent, which the API checks
 * against the question it has (`beeAnswerIssue`).
 */
export function beeFieldName(question: {
  readonly key: string;
  readonly kind: BeeQuestionKind;
}): string {
  return `bee.${question.kind}.${question.key}`;
}

const FIELD = /^bee\.(single|multi|scale)\.([a-z][a-z0-9_]{1,62})$/u;

/**
 * Every answered question in the form, in the order it was drawn. An empty
 * control is no answer (left out — the API keeps the previous one), never a
 * zero. A scale's value is sent as the number it reads as; the contracts
 * schema refuses anything that is not a whole number on `BEE_SCALE`.
 */
export function beeAnswersFromForm(form: FormData): BeeAnswer[] {
  const byKey = new Map<string, BeeAnswer>();
  for (const [name, raw] of form.entries()) {
    if (typeof raw !== 'string' || raw.length === 0) continue;
    const match = FIELD.exec(name);
    if (match === null) continue;
    const [, kind, key] = match as unknown as [string, BeeQuestionKind, string];
    if (kind === 'scale') {
      byKey.set(key, { questionKey: key, value: Number(raw) });
      continue;
    }
    const previous = byKey.get(key)?.value;
    const picked = kind === 'multi' && Array.isArray(previous) ? previous : [];
    byKey.set(key, { questionKey: key, value: [...picked, raw] });
  }
  return [...byKey.values()];
}

/** A question's answer as the form holds it: option keys, a scale point, or nothing yet. */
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
 * position in the list sent (`answers.2`, `answers.2.value`); the action knows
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
