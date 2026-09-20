'use server';

/**
 * Answering a question about this listing (`QA-1`, feature map §20 · P83d).
 *
 * | Action | Route | Permission |
 * | --- | --- | --- |
 * | `answerQuestionAction` | `POST /qa/questions/:questionId/answers` | — |
 * | `editAnswerAction` | `PATCH /qa/answers/:answerId` | — |
 * | `withdrawAnswerAction` | `DELETE /qa/answers/:answerId` | — |
 *
 * ## The permission column is empty because the API's is
 *
 * None of the three routes carries `@Requires()` or `@RequiresPermission()`:
 * answering a question about a business is something **any** account may do,
 * from the listing's own page, and what marks the shop's answer as the shop's
 * is the role label derived when somebody reads it (PRD §12 q560). So the
 * guard here is `authoriseAccount` — same origin, CSRF, a session — and not
 * `authorise(…, permission)`, which would claim a check the API does not make
 * and would refuse staff who demonstrably may answer.
 *
 * What gates the *screen* is separate and unchanged: the layout 404s anybody
 * with no membership at this listing, so a person who does not work here never
 * navigates to it. That is presentation, and the two are not the same thing.
 *
 * ## Editing and withdrawing are your own answer only
 *
 * `PATCH` and `DELETE` are author-only and refuse with `not_author`, which is
 * the right shape: "the business" is not an account, and an Owner cannot
 * rewrite what a staff member wrote under their own name any more than a
 * visitor can. Taking the listing's own bad answer down is the author's job or
 * Trust & Safety's.
 */

import { revalidatePath } from 'next/cache';
import { QaAnswerWriteSchema, type QaQuestion } from '@jeiger/contracts';
import { z } from 'zod';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authoriseAccount } from '@/actions/guard';
import { businessPath } from '@/lib/routes';
import { apiFetch } from '@/lib/server/api-client';
import { apiFailure } from '@/lib/server/api-failure';
import { forwardedFromHeaders } from '@/lib/server/bff';

const SEGMENT = 'qa';

function revalidateSection(form: FormData): void {
  const businessId = z.uuid().safeParse(form.get('businessId'));
  if (businessId.success) revalidatePath(businessPath(businessId.data, SEGMENT));
}

const idOf = (form: FormData, field: string): z.ZodSafeParseResult<string> =>
  z.uuid().safeParse(form.get(field));

function bodyOf(form: FormData): string {
  const value = form.get('body');
  return typeof value === 'string' ? value.trim() : '';
}

export async function answerQuestionAction(
  _previous: ActionResult<QaQuestion> | undefined,
  form: FormData,
): Promise<ActionResult<QaQuestion>> {
  const allowed = await authoriseAccount(form);
  if (!allowed.ok) return allowed;

  const questionId = idOf(form, 'questionId');
  if (!questionId.success) return failure('That question could not be found.');

  const parsed = QaAnswerWriteSchema.safeParse({ body: bodyOf(form) });
  if (!parsed.success) return fromZod(parsed.error, 'That answer could not be saved as written.');

  try {
    // The route answers with the **whole refreshed question**, so the screen
    // does not have to guess what the list now looks like.
    const question = await apiFetch<QaQuestion>({
      method: 'POST',
      path: `/qa/questions/${questionId.data}/answers`,
      body: parsed.data,
      accessToken: allowed.token,
      forward: await forwardedFromHeaders(),
    });
    revalidateSection(form);
    return success(question);
  } catch (error) {
    return apiFailure(error);
  }
}

export async function editAnswerAction(
  _previous: ActionResult<QaQuestion> | undefined,
  form: FormData,
): Promise<ActionResult<QaQuestion>> {
  const allowed = await authoriseAccount(form);
  if (!allowed.ok) return allowed;

  const answerId = idOf(form, 'answerId');
  if (!answerId.success) return failure('That answer could not be found.');

  const parsed = QaAnswerWriteSchema.safeParse({ body: bodyOf(form) });
  if (!parsed.success) return fromZod(parsed.error, 'That answer could not be saved as written.');

  try {
    const question = await apiFetch<QaQuestion>({
      method: 'PATCH',
      path: `/qa/answers/${answerId.data}`,
      body: parsed.data,
      accessToken: allowed.token,
      forward: await forwardedFromHeaders(),
    });
    revalidateSection(form);
    return success(question);
  } catch (error) {
    return apiFailure(error);
  }
}

export async function withdrawAnswerAction(
  _previous: ActionResult<{ readonly withdrawn: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly withdrawn: true }>> {
  const allowed = await authoriseAccount(form);
  if (!allowed.ok) return allowed;

  const answerId = idOf(form, 'answerId');
  if (!answerId.success) return failure('That answer could not be found.');

  try {
    // 204, no body. The re-read is what shows the tombstone in its place.
    await apiFetch<void>({
      method: 'DELETE',
      path: `/qa/answers/${answerId.data}`,
      accessToken: allowed.token,
      forward: await forwardedFromHeaders(),
    });
    revalidateSection(form);
    return success({ withdrawn: true } as const);
  } catch (error) {
    return apiFailure(error);
  }
}
