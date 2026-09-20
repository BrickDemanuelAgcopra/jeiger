'use server';

/**
 * Content ▸ Q&A's two decisions (`QA-1`, feature map §20, §40 · P83d).
 *
 * | Action | Route | Permission |
 * | --- | --- | --- |
 * | `removeQuestionAction` | `POST /admin/qa/questions/:id/remove` | `permission.content.moderate` |
 * | `removeAnswerAction` | `POST /admin/qa/answers/:id/remove` | `permission.content.moderate` |
 *
 * ## Removing is the only decision, and it is one way
 *
 * There is no "restore": a removal is `removed`, which keeps the row and its
 * reason so `TS-1`'s appeal has something to point at, and an appeal that
 * succeeds is decided in Trust & Safety ▸ Appeals rather than un-pressed here.
 * A question's answers stand when the question comes down — they are other
 * people's words.
 *
 * ## The reason is required, and the API's is too
 *
 * `ModerateQaDto` asks for three characters minimum; this asks for a real
 * sentence before sending, because an accusation with no reason cannot be
 * appealed and the moderator is the only person who has the reason.
 *
 * ## `applied: false` is a success, not a failure
 *
 * The route answers `false` when the post was already removed — a redelivered
 * decision writes no second audit row. The forms say "already removed" rather
 * than an error, because nothing went wrong and the outcome is the one asked
 * for.
 */

import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const MODERATE = 'permission.content.moderate';
const QUEUE_PATH = '/content/q-a';

export interface QaDecisionResult {
  /** False when it was already removed — see the header. */
  readonly applied: boolean;
}

const ReasonSchema = z.object({ reason: z.string().trim().min(3).max(500) });

async function remove(
  form: FormData,
  kind: 'questions' | 'answers',
  idField: string,
): Promise<ActionResult<QaDecisionResult>> {
  const guard = await authorise(form, MODERATE);
  if (!guard.ok) return guard;

  const id = z.uuid().safeParse(form.get(idField));
  if (!id.success) return failure('That post could not be identified.');

  const parsed = ReasonSchema.safeParse({ reason: String(form.get('reason') ?? '') });
  if (!parsed.success) {
    return fromZod(
      parsed.error,
      'Taking a post down needs a reason — an appeal has to point at something.',
    );
  }

  try {
    const result = await apiFetch<QaDecisionResult>({
      method: 'POST',
      path: `/admin/qa/${kind}/${id.data}/remove`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(QUEUE_PATH);
    revalidatePath(`${QUEUE_PATH}/[questionId]`, 'page');
    return success({ applied: result.applied });
  } catch (error) {
    return apiFailure(error, 'That post could not be taken down.');
  }
}

export async function removeQuestionAction(
  _previous: ActionResult<QaDecisionResult> | undefined,
  form: FormData,
): Promise<ActionResult<QaDecisionResult>> {
  return remove(form, 'questions', 'questionId');
}

export async function removeAnswerAction(
  _previous: ActionResult<QaDecisionResult> | undefined,
  form: FormData,
): Promise<ActionResult<QaDecisionResult>> {
  return remove(form, 'answers', 'answerId');
}

/** The API's own message, so a 403 or a 400 says what actually happened. */
function apiFailure(error: unknown, fallback: string): ActionResult<never> {
  if (error instanceof ApiError) {
    return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
  }
  return failure(fallback);
}
