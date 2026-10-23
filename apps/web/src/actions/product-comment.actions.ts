'use server';

/**
 * `HOME-9`'s product comments, from the product page (TASK-132).
 *
 * One action per act, each with the guard every action in this app runs
 * (same origin, CSRF, a session) and the API as the only judge of whether the
 * act is allowed — the page draws a control only where the comment's own
 * `can*` says so, and the API refuses the rest.
 *
 * Every write the page must show calls `revalidatePath` **and** `refresh()`
 * (P85e's rule: on a dynamic page the first alone has nothing to expire and a
 * navigation alone is served from the router's cached segment).
 */

import { refresh, revalidatePath } from 'next/cache';
import { IdSchema, ProductCommentWriteSchema } from '@jeiger/contracts';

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

async function guard(form: FormData): Promise<ActionFailure | { token: string }> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }

  const token = await accessToken();
  if (token === undefined)
    return failure('Please sign in to do that.', { code: 'unauthenticated' });
  return { token };
}

function isFailure(value: ActionFailure | { token: string }): value is ActionFailure {
  return 'ok' in value;
}

/**
 * The API's own sentence, or the fallback. A 5xx arrives with no message
 * (`AllExceptionsFilter` strips it, q680), so it is worded by its status.
 */
function fromApi(error: unknown, fallback: string): ActionFailure {
  if (error instanceof ApiError) {
    if (error.status >= 500) return failure(`${fallback} Please try again.`, { code: error.code });
    return failure(error.envelope.message || fallback, {
      fieldErrors: error.fieldErrors,
      code: error.code,
    });
  }
  return failure(fallback);
}

function field(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  return value.trim();
}

function idOf(form: FormData, name: string): string | undefined {
  const parsed = IdSchema.safeParse(field(form, name));
  return parsed.success ? parsed.data : undefined;
}

/** Show the write on the page it was made from. */
function reshow(productId: string): void {
  revalidatePath(`/products/${productId}`);
  refresh();
}

/** A comment, or a reply under `parentId`. */
export async function postProductComment(
  _previous: ActionResult<{ id: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ id: string }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const productId = idOf(form, 'productId');
  if (productId === undefined) return failure('That product could not be identified.');

  const parentId = field(form, 'parentId');
  const parsed = ProductCommentWriteSchema.safeParse({
    body: form.get('body'),
    ...(parentId === undefined ? {} : { parentId }),
  });
  if (!parsed.success) return fromZod(parsed.error, 'Write something first.');

  try {
    const created = await apiFetch<{ id: string }>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `/products/${productId}/comments`,
      body: parsed.data,
      accessToken: guarded.token,
    });
    reshow(productId);
    return success({ id: created.id });
  } catch (error) {
    return fromApi(error, 'Your comment could not be posted.');
  }
}

/** The author withdrawing their own comment. */
export async function deleteProductComment(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const productId = idOf(form, 'productId');
  const commentId = idOf(form, 'commentId');
  if (productId === undefined || commentId === undefined) {
    return failure('That comment could not be identified.');
  }

  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'DELETE',
      path: `/product-comments/${commentId}`,
      accessToken: guarded.token,
    });
    reshow(productId);
    return success(null);
  } catch (error) {
    return fromApi(error, 'That comment could not be deleted.');
  }
}

/** Like, or take a like back (`liked` is the state the viewer is leaving). */
export async function toggleProductCommentLike(
  _previous: ActionResult<{ likeCount: number }> | undefined,
  form: FormData,
): Promise<ActionResult<{ likeCount: number }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const commentId = idOf(form, 'commentId');
  if (commentId === undefined) return failure('That comment could not be identified.');
  const unlike = field(form, 'liked') === 'true';

  try {
    const answer = await apiFetch<{ likeCount: number }>({
      forward: await forwardedFromHeaders(),
      method: unlike ? 'DELETE' : 'PUT',
      path: `/product-comments/${commentId}/like`,
      accessToken: guarded.token,
    });
    return success({ likeCount: answer.likeCount });
  } catch (error) {
    return fromApi(error, 'That like could not be saved.');
  }
}

/** Report a comment to Trust & Safety. */
export async function reportProductComment(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const commentId = idOf(form, 'commentId');
  if (commentId === undefined) return failure('That comment could not be identified.');
  const reason = field(form, 'reason');
  if (reason === undefined) {
    return failure('Choose a reason.', {
      fieldErrors: [{ path: 'reason', code: 'required', message: 'Choose a reason.' }],
    });
  }
  const note = field(form, 'note');

  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `/product-comments/${commentId}/report`,
      body: { reason, ...(note === undefined ? {} : { note }) },
      accessToken: guarded.token,
    });
    return success(null);
  } catch (error) {
    return fromApi(error, 'That report could not be sent.');
  }
}

/** The product's business taking a comment down from its own product. */
export async function removeProductComment(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const productId = idOf(form, 'productId');
  const commentId = idOf(form, 'commentId');
  if (productId === undefined || commentId === undefined) {
    return failure('That comment could not be identified.');
  }
  const reason = field(form, 'reason');
  if (reason === undefined) {
    return failure('Say why it is being removed.', {
      fieldErrors: [{ path: 'reason', code: 'required', message: 'Say why it is being removed.' }],
    });
  }

  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `/product-comments/${commentId}/remove`,
      body: { reason },
      accessToken: guarded.token,
    });
    reshow(productId);
    return success(null);
  } catch (error) {
    return fromApi(error, 'That comment could not be removed.');
  }
}
