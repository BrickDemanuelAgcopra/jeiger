/**
 * `questions_json` and `answers_json` as read (P100d; ADR-139).
 *
 * **Old rows read as the new shape and nothing rewrites them.** P48 wrote four
 * question types; reading a row upgrades each through the contracts schema
 * (`upgradeLegacyField`), so every service, view and export sees only the form
 * builder's types. The JSON on disk is left as it is, because the release
 * before this one parses it with P48's closed enum and a rewritten row would
 * break a rollback (`helm rollback` runs no migration).
 *
 * **Written in the oldest vocabulary that can say it.** A question P48 could
 * have asked (`needsFormBuilder` false: plain text, long text, a dropdown, a
 * yes/no) is stored under P48's type name, so while `registration_form_builder`
 * is off every row on disk is one the previous release can read — a rollback
 * breaks no event page. Only what the builder alone can say is stored in the
 * new names.
 *
 * A stored element the schema refuses — nothing any release wrote — is kept as
 * upgraded rather than dropped, so a read never silently loses a question or
 * an answer somebody gave. Answers are written as given: P48's questions only
 * ever take strings.
 */

import type { ValueTransformer } from 'typeorm';
import {
  FormAnswerSchema,
  FormFieldSchema,
  needsFormBuilder,
  upgradeLegacyField,
  type FormAnswer,
  type FormField,
} from '@jeiger/contracts';

export function readQuestions(raw: unknown): FormField[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((element) => {
    const parsed = FormFieldSchema.safeParse(element);
    return parsed.success ? parsed.data : (upgradeLegacyField(element) as FormField);
  });
}

export function readAnswers(raw: unknown): FormAnswer[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((element) => {
    const parsed = FormAnswerSchema.safeParse(element);
    return parsed.success ? parsed.data : (element as FormAnswer);
  });
}

/** A field as P48 would have stored it, when P48 could have; otherwise as it is. */
export function writeQuestion(field: FormField): Record<string, unknown> {
  if (needsFormBuilder(field)) return { ...field };
  const { type, options, ...rest } = field;
  switch (type) {
    case 'text':
      return { ...rest, type: 'short_text' };
    case 'textarea':
      return { ...rest, type: 'long_text' };
    case 'dropdown':
      return { ...rest, type: 'single_select', options };
    case 'radio':
      // `needsFormBuilder` let it through, so its options are exactly yes and no.
      return { ...rest, type: 'yes_no' };
    default:
      return { ...field };
  }
}

export function writeQuestions(value: unknown): unknown {
  return Array.isArray(value) ? (value as FormField[]).map(writeQuestion) : value;
}

export const questionsColumn: ValueTransformer = {
  to: (value: unknown) => writeQuestions(value),
  from: (value: unknown) => readQuestions(value),
};

export const answersColumn: ValueTransformer = {
  to: (value: unknown) => value,
  from: (value: unknown) => readAnswers(value),
};
