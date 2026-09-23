'use server';

/**
 * Answering the guest experience survey (`REV-3`, feature map §16 row 8).
 *
 * ## No session, and that is not an oversight
 *
 * `POST /surveys/answer` is `@Public()` and binds the answer to the token it
 * was texted with. Whoever ate the meal is very often not the account that
 * booked the table, so demanding a sign-in here would ask the wrong person for
 * their opinion — P53 settled the same thing for an invitation and P77 for a
 * pay link.
 *
 * What still applies is the other half of that rule: **same origin and CSRF**.
 * A page elsewhere must not be able to spend somebody's link by posting to
 * this origin, and the token travels in the **form body** rather than in a URL
 * this app builds — so it never reaches a `Referer`, a log line or the browser
 * history of the page it lands on.
 *
 * ## The key is minted with the page
 *
 * `@RequiresIdempotencyKey()` is on the route because an answer spends a
 * single-use link. Minting the key here, inside the sender, would be the same
 * as having none (P56's rule), so it is minted when the form renders and
 * travels with it: a double submit replays the first answer instead of earning
 * a 409 for its own first press.
 *
 * ## Success navigates, and lands somewhere that reads nothing
 *
 * The answer spends the link, so the survey page would now say "already
 * answered". `/survey/thanks` carries no token, reads nothing and is safe to
 * reload, bookmark or forward — the P53 landing-page shape.
 */

import { redirect } from 'next/navigation';
import { z } from 'zod';

import { readSurveyAnswer, surveyFieldErrors } from '@/lib/survey-form';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { surveyByLink } from '@/lib/server/surveys';
import { failure, type ActionFailure, type ActionResult } from '@/actions/action-result';

const IdempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_.:-]{8,255}$/u);
const TokenSchema = z.string().min(1).max(64);

function field(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  return value.trim();
}

export async function answerSurvey(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }

  const token = TokenSchema.safeParse(field(form, 't'));
  const key = IdempotencyKeySchema.safeParse(field(form, 'idempotencyKey'));
  if (!token.success || !key.success) {
    return failure('This survey could not be read. Open the link again.', { code: 'not_found' });
  }

  /*
   * The template is re-read from the API, not carried in the form.
   *
   * The read costs one round trip and **never spends the link**, which is what
   * makes it free to do; and it means the set of questions this action will
   * read is one the server stated, rather than a structure a browser sent.
   * The form's own fields still drive nothing: a stray `ratings.food` on a
   * survey that did not ask about food is simply not read.
   *
   * `validateSurveyAnswer` runs here **and** again on the API, under the
   * survey's row lock, against the template frozen on the row at send. That
   * second one is the check that decides; this one exists so a guest is told
   * without waiting for it.
   */
  const survey = await surveyByLink(token.data);
  if (survey.kind !== 'ok') {
    return failure('This survey link is not valid.', { code: 'not_found' });
  }

  const read = readSurveyAnswer(form, survey.view.template);
  if (!read.ok) {
    return failure('Check your answers.', {
      /*
       * `SurveyFieldError.field` is `FieldError.path` — and the path is also
       * the control's `name`, which is what lets `errorFor` bind the message
       * to the input it came from (`lib/survey-form.ts` owns both halves).
       */
      fieldErrors: read.fieldErrors.map((entry) => ({
        path: entry.field,
        code: entry.code,
        message: entry.message,
      })),
      code: 'invalid',
    });
  }

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: '/surveys/answer',
      body: { t: token.data, answer: read.answer },
      forward: await forwardedFromHeaders(),
      idempotencyKey: key.data,
    });
  } catch (error) {
    return answerFailure(error);
  }
  redirect('/survey/thanks');
}

/**
 * The three ways an answer is refused, each said plainly.
 *
 * ADR-054's order, which P46 wrote down and P85d applied: a token that names
 * nothing is 404, a spent one is 409, a lapsed one is 410. The 400 keeps its
 * fields, so a rating the survey did not ask about lands under the control it
 * came from rather than as "something went wrong".
 */
function answerFailure(error: unknown): ActionFailure {
  if (!(error instanceof ApiError)) return failure('Your answer could not be sent.');

  if (error.status === 400) {
    const fieldErrors = surveyFieldErrors(error.envelope.details);
    if (fieldErrors !== undefined) {
      return failure(error.envelope.message || 'Check your answers.', {
        fieldErrors: fieldErrors.map((entry) => ({
          path: entry.field,
          code: entry.code,
          message: entry.message,
        })),
        code: 'invalid',
      });
    }
  }
  if (error.status === 409) {
    return failure('This survey has already been answered. Thank you.', {
      code: 'survey_answered',
    });
  }
  if (error.status === 410) {
    return failure('This survey link has expired. Thank you all the same.', {
      code: 'survey_expired',
    });
  }
  if (error.status === 404) {
    return failure('This survey link is not valid.', { code: 'not_found' });
  }
  return failure(error.envelope.message || 'Your answer could not be sent.', { code: error.code });
}
