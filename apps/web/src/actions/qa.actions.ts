'use server';

/**
 * Asking, answering, voting, following and reporting — `QA-1`, feature map §20.
 *
 * ## Nothing here is optimistic
 *
 * Every write returns what the API now holds — the whole refreshed question
 * for an answer, the new count for a vote — and the page renders that. The
 * argument is `review-card.tsx`'s: a vote the server refuses but the screen
 * accepted disagrees with the next page load, and nobody can tell which was
 * right. Following is the one route that answers **204 with no body**, so it
 * revalidates the path and lets the re-render carry `followedByViewer`.
 *
 * ## The AI answer is a write, and that is not an accident
 *
 * `POST /businesses/:id/qa/ai` costs a model call, needs a session, and is
 * gated by the `ai_prompts` row's own `feature_key` inside `AiService`. It is
 * therefore an action somebody presses, never something a page fetches while
 * rendering — a per-page-view vendor bill is one nobody decided (P83b's rule).
 * Its `available: false` is rendered as an absent section, not an error: the
 * six ways it can fail are collapsed into one for the reason the contract
 * gives, that no reader could act on any of them.
 */

import { revalidatePath } from 'next/cache';
import {
  QaAiAnswerSchema,
  QaAnswerWriteSchema,
  QaQuestionSchema,
  QaQuestionWriteSchema,
  type QaAiAnswer,
  type QaQuestion,
} from '@jeiger/contracts';
import { z } from 'zod';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';
import {
  failure,
  fromZod,
  success,
  type ActionFailure,
  type ActionResult,
} from '@/actions/action-result';

/* ------------------------------------------------------------------ helpers */

async function guard(form: FormData): Promise<ActionFailure | { token: string }> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }

  const token = await accessToken();
  if (token === undefined) {
    return failure('Please sign in to take part in this listing’s Q&A.', {
      code: 'unauthenticated',
    });
  }
  return { token };
}

function isFailure(value: ActionFailure | { token: string }): value is ActionFailure {
  return 'ok' in value;
}

/**
 * An API refusal, with the pipeline's own reason as the code.
 *
 * `denyReason` is `'quota'` on a spent daily allowance — the one Q&A refusal
 * the API makes machine-readable — and `undefined` on the category and
 * authorship 403s, which carry their sentence in `message` instead. Both are
 * rendered as they arrive: this surface does not translate a 403 into a plan
 * upgrade, because §29 sells no Q&A tier and there is nothing to upgrade to.
 */
function fromApi(error: unknown, fallback: string): ActionFailure {
  if (error instanceof ApiError) {
    return failure(error.envelope.message || fallback, {
      fieldErrors: error.fieldErrors,
      code: error.denyReason ?? error.code,
    });
  }
  return failure(fallback);
}

/** Re-render whatever page carried the form. Same-origin absolute paths only. */
function revalidateSubject(form: FormData): void {
  const path = form.get('returnTo');
  if (typeof path !== 'string') return;
  if (!path.startsWith('/') || path.startsWith('//')) return;
  revalidatePath(path);
}

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

const IdSchema = z.uuid();

/* ---------------------------------------------------------------- the asks */

/** `POST /businesses/:businessId/qa`. */
export async function askQuestion(
  _previous: ActionResult<QaQuestion> | undefined,
  form: FormData,
): Promise<ActionResult<QaQuestion>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const businessId = IdSchema.safeParse(text(form, 'businessId'));
  if (!businessId.success) return failure('That listing could not be found.');

  const parsed = QaQuestionWriteSchema.safeParse({ body: text(form, 'body').trim() });
  if (!parsed.success) return fromZod(parsed.error, 'That question could not be asked as written.');

  try {
    const payload = await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `/businesses/${businessId.data}/qa`,
      body: parsed.data,
      accessToken: guarded.token,
    });
    const question = QaQuestionSchema.parse(payload);
    revalidateSubject(form);
    return success(question);
  } catch (error) {
    return fromApi(error, 'That question could not be asked.');
  }
}

/** `POST /qa/questions/:questionId/answers`. Answers with the whole question. */
export async function answerQuestion(
  _previous: ActionResult<QaQuestion> | undefined,
  form: FormData,
): Promise<ActionResult<QaQuestion>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const questionId = IdSchema.safeParse(text(form, 'questionId'));
  if (!questionId.success) return failure('That question could not be found.');

  const parsed = QaAnswerWriteSchema.safeParse({ body: text(form, 'body').trim() });
  if (!parsed.success) return fromZod(parsed.error, 'That answer could not be saved as written.');

  try {
    const payload = await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `/qa/questions/${questionId.data}/answers`,
      body: parsed.data,
      accessToken: guarded.token,
    });
    const question = QaQuestionSchema.parse(payload);
    revalidateSubject(form);
    return success(question);
  } catch (error) {
    return fromApi(error, 'That answer could not be saved.');
  }
}

/* ------------------------------------------------------------------ voting */

/**
 * `POST /qa/answers/:answerId/helpful` — one route, both directions.
 *
 * The form carries the direction it wants (`helpful=true|false`), so pressing
 * a pressed button withdraws the vote rather than casting a second one.
 */
export async function voteAnswerHelpful(
  _previous: ActionResult<{ helpfulCount: number }> | undefined,
  form: FormData,
): Promise<ActionResult<{ helpfulCount: number }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const answerId = IdSchema.safeParse(text(form, 'answerId'));
  if (!answerId.success) return failure('That answer could not be found.');

  try {
    const payload = await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `/qa/answers/${answerId.data}/helpful`,
      body: { helpful: text(form, 'helpful') === 'true' },
      accessToken: guarded.token,
    });
    const parsed = z.object({ helpfulCount: z.int().min(0) }).safeParse(payload);
    if (!parsed.success) return failure('That vote could not be recorded.');
    revalidateSubject(form);
    return success(parsed.data);
  } catch (error) {
    return fromApi(error, 'That vote could not be recorded.');
  }
}

/* --------------------------------------------------------------- following */

/**
 * `PUT`/`DELETE /qa/questions/:questionId/follow` — 204, no body.
 *
 * So the new state is not returned and cannot be rendered from the result.
 * The path is revalidated and the re-read carries `followedByViewer`, which is
 * the same arrangement as everything else here: the server's answer, not the
 * client's guess.
 */
export async function followQuestion(
  _previous: ActionResult<{ following: boolean }> | undefined,
  form: FormData,
): Promise<ActionResult<{ following: boolean }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const questionId = IdSchema.safeParse(text(form, 'questionId'));
  if (!questionId.success) return failure('That question could not be found.');

  const following = text(form, 'following') === 'true';

  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: following ? 'PUT' : 'DELETE',
      path: `/qa/questions/${questionId.data}/follow`,
      accessToken: guarded.token,
    });
    revalidateSubject(form);
    return success({ following });
  } catch (error) {
    return fromApi(error, 'That could not be changed.');
  }
}

/* --------------------------------------------------------------- reporting */

/** `POST /qa/questions/:id/reports` or `POST /qa/answers/:id/reports`. */
export async function reportQaPost(
  _previous: ActionResult<{ caseId: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ caseId: string }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const kind = text(form, 'kind');
  if (kind !== 'question' && kind !== 'answer') return failure('That could not be reported.');

  const postId = IdSchema.safeParse(text(form, 'postId'));
  if (!postId.success) return failure('That could not be reported.');

  const parsed = z
    .object({
      reason: z.string().trim().min(1).max(120),
      note: z.string().trim().min(1).max(2_000).optional(),
    })
    .safeParse({
      reason: text(form, 'reason').trim(),
      ...(text(form, 'note').trim().length === 0 ? {} : { note: text(form, 'note').trim() }),
    });
  if (!parsed.success) return fromZod(parsed.error, 'Please choose a reason.');

  const collection = kind === 'question' ? 'questions' : 'answers';

  try {
    const payload = await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `/qa/${collection}/${postId.data}/reports`,
      body: parsed.data,
      accessToken: guarded.token,
    });
    const answered = z.object({ caseId: z.uuid() }).safeParse(payload);
    if (!answered.success) return failure('That report could not be filed.');
    return success(answered.data);
  } catch (error) {
    return fromApi(error, 'That report could not be filed.');
  }
}

/* ------------------------------------------------------------ the AI answer */

/** `POST /businesses/:businessId/qa/ai` — a grounded answer, or nothing. */
export async function askAiQuestion(
  _previous: ActionResult<QaAiAnswer> | undefined,
  form: FormData,
): Promise<ActionResult<QaAiAnswer>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const businessId = IdSchema.safeParse(text(form, 'businessId'));
  if (!businessId.success) return failure('That listing could not be found.');

  const question = text(form, 'question').trim();
  if (question.length === 0 || question.length > 1_000) {
    return failure('Please type a question first.');
  }

  try {
    const payload = await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `/businesses/${businessId.data}/qa/ai`,
      body: { question },
      accessToken: guarded.token,
    });
    const parsed = QaAiAnswerSchema.safeParse(payload);
    // An unrecognised shape is the same as no answer: there is a section to
    // hide, and nothing a reader could do about the difference.
    return success(
      parsed.success ? parsed.data : { available: false, answer: null, citations: [] },
    );
  } catch (error) {
    return fromApi(error, 'No answer could be put together for that.');
  }
}
