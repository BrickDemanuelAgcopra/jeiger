/**
 * The phone's words for an event's registration form (`RSVP-1`, `NET-1`;
 * P100j · TASK-100j; ADR-139).
 *
 * What is asked and what a refusal names are the contracts' (`visibleFieldIds`,
 * `registrationAnswersOf`, `answerRefusalOf`), shared with the web; the
 * sentences are the web's English (`events.registration.problems`), because
 * the phone has no message catalogue (the TASK-088g rule).
 */

import { answerRefusalOf, type AnswerProblemCode } from '@jeiger/contracts';

import { ApiError } from '@/lib/api/client';

export const ANSWER_PROBLEM_COPY: Readonly<Record<AnswerProblemCode, string>> = {
  unknown_field: 'This question is no longer on the form. Open the event again.',
  duplicate_answer: 'This question was answered twice.',
  not_asked: 'This question is not asked of you. Open the event again.',
  wrong_type: 'That answer does not fit this question.',
  too_long: 'That answer is too long.',
  single_line: 'Keep this answer to one line.',
  not_an_option: 'That is not one of the choices.',
  duplicate_option: 'A choice was picked twice.',
  too_many_selections: 'Choose fewer.',
  not_a_number: 'That is not a number.',
  out_of_range: 'That number is out of range.',
  not_an_email: 'That is not an email address.',
  not_a_phone: 'That is not a phone number.',
  not_a_date: 'Give a date as YYYY-MM-DD.',
  required: 'Please answer this question.',
};

export interface AnswerProblem {
  readonly fieldId: string;
  readonly code: AnswerProblemCode;
}

/** The question a refused RSVP named, or `null` when the refusal was about something else. */
export function answerProblemOf(caught: unknown): AnswerProblem | null {
  return caught instanceof ApiError ? answerRefusalOf(caught.envelope.details) : null;
}

/** P48's yes/no options read as words; any other option is shown as the organizer wrote it. */
export function optionLabel(option: string, legacyYesNo: boolean): string {
  if (!legacyYesNo) return option;
  return option === 'yes' ? 'Yes' : 'No';
}
