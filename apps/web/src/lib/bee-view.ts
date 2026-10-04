/**
 * Dates powered by Bee, as the web draws it — pure rules, no I/O (TASK-105c ·
 * `DATE-7`; ADR-161). The server answers every decision; this module only
 * turns those answers into labels, form fields and which buttons a card shows.
 *
 * The rules a second client could decide differently (catalogue text, the
 * draft, refusals per question, a card's step, why Bee chose somebody) moved
 * to `@jeiger/contracts` (`bee-presentation.ts`) at TASK-105e and are
 * re-exported here; what stays is how the web's form is named and read.
 */

import type { BeeAnswer, BeeQuestionKind } from '@jeiger/contracts';

export {
  BEE_FALLBACK_LOCALE,
  beeDraftOf,
  beeErrorsByQuestion,
  beeProposalStepOf,
  beeText,
  beeUnansweredRequired,
  beeWhyOf,
  type BeeDraftValue,
  type BeeProposalStep,
  type BeeWhy,
} from '@jeiger/contracts';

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
