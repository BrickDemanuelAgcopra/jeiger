/**
 * Answering an event's registration form on the web (`RSVP-1`, `NET-1`;
 * P100j · TASK-100j; ADR-139).
 *
 * What is asked, what is sent and what a refusal names are the contracts'
 * (`visibleFieldIds`, `registrationAnswersOf`, `answerRefusalOf`), shared with
 * the phone. This file is only how the web carries them: an answer's refusal
 * rides on an action's `fieldErrors` at `answers.<questionId>` with the
 * problem as its code, so the question can say it in this app's own words.
 */

import { ANSWER_PROBLEM_CODES, type AnswerProblemCode, type FieldError } from '@jeiger/contracts';

export const ANSWERS_PATH = 'answers';

/** Where a refusal about one question rides. */
export function answerPathOf(fieldId: string): string {
  return `${ANSWERS_PATH}.${fieldId}`;
}

/** The question a refused RSVP named, and its problem; `null` when it named none. */
export function answerProblemOf(
  fieldErrors: readonly FieldError[] | undefined,
): { readonly fieldId: string; readonly code: AnswerProblemCode } | null {
  for (const error of fieldErrors ?? []) {
    if (!error.path.startsWith(`${ANSWERS_PATH}.`)) continue;
    const code = (ANSWER_PROBLEM_CODES as readonly string[]).includes(error.code)
      ? (error.code as AnswerProblemCode)
      : 'wrong_type';
    return { fieldId: error.path.slice(ANSWERS_PATH.length + 1), code };
  }
  return null;
}

/**
 * The answers file, relayed by `app/api/events/[eventId]/answers` from
 * `GET /events/:id/attendees/answers/export` — the only file with an answer on
 * it (ADR-139 §4). A same-origin route rather than the API's URL, because the
 * session is an `HttpOnly` cookie the browser cannot put on a request to the API.
 */
export function eventAnswersExportHref(eventId: string): string {
  return `/api/events/${encodeURIComponent(eventId)}/answers`;
}
