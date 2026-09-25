'use server';

/**
 * Starting, rewording, withdrawing, answering and reporting on the Talk forum
 * (`SOC-4`, feature map §19; P88e · TASK-088e, over P88b's API).
 *
 * ## A success navigates, and a refusal keeps the draft
 *
 * The thread page is dynamic and uncached, so `revalidatePath` alone refreshes
 * nothing (P83d) and an action whose write the page must show calls
 * `redirect()` — to the new thread, or to the page of replies the new reply
 * sits on — and an action whose write the *current* page shows (an edit, a
 * withdrawn reply) calls `refresh()` (see `stay`). `redirect()` throws, so it
 * sits outside every `try`. A refusal returns normally and the form, still mounted,
 * renders it beside the words that were typed.
 *
 * A withdrawal cannot redirect to the thread it withdrew: a thread nobody
 * answered is gone afterwards, and one with replies is a tombstone whose own
 * controls are gone. It lands on the board with `?done=withdrawn` (a closed
 * list, `FORUM_OUTCOMES`), which the board words.
 *
 * ## The API's refusal is named by `forumRefusalOf`
 *
 * `code` is the forum's own closed list, not the envelope's generic code, so a
 * form branches on "flag" or "locked" the way the phone will (TASK-088g). A
 * 422's field errors ride in `details.fieldErrors` keyed `field`
 * (`detailFieldErrorsOf`), and a spent allowance's `resetsAt` goes back as a
 * scalar detail for the form to word as a duration.
 */

import { refresh, revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  detailFieldErrorsOf,
  ForumReplySchema,
  ForumReplyPageSchema,
  ForumReplyWriteSchema,
  ForumThreadSchema,
  ForumThreadUpdateSchema,
  ForumThreadWriteSchema,
  forumQuotaOf,
  forumRefusalOf,
  forumThreadPath,
} from '@jeiger/contracts';
import { z } from 'zod';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { FORUM_REPLY_PAGE_SIZE } from '@/lib/server/forum';
import { accessToken } from '@/lib/server/session';
import { boardHref, replyPageOffset } from '@/lib/forum-view';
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
    return failure('Please sign in to take part in Talk.', { code: 'unauthenticated' });
  }
  return { token };
}

function isFailure(value: ActionFailure | { token: string }): value is ActionFailure {
  return 'ok' in value;
}

function fromApi(error: unknown, fallback: string): ActionFailure {
  if (!(error instanceof ApiError)) return failure(fallback);
  const refusal = forumRefusalOf(error.status, error.denyReason);
  const quota = forumQuotaOf(error.envelope.details);
  return failure(error.envelope.message || fallback, {
    fieldErrors: [...error.fieldErrors, ...detailFieldErrorsOf(error.envelope.details)],
    code: refusal,
    ...(quota === undefined
      ? {}
      : { details: { resetsAt: quota.resetsAt, max: String(quota.max) } }),
  });
}

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

const IdSchema = z.uuid();

/**
 * Re-render the page the reader is on, where they are.
 *
 * `refresh()` rather than a `redirect()` back to the thread: the write is
 * shown on the page the form is already on, so there is nowhere to go — and
 * a redirect would have to rebuild the URL the reader is on, including the
 * reply page (`?offset=`) and any `#reply-…` anchor a new reply landed them
 * on. `refresh()` re-reads the current route whatever its URL.
 */
function stay(): ActionResult<null> {
  refresh();
  return success(null);
}

/* ------------------------------------------------------------------ threads */

/** `POST /forum/threads`, then open it. */
export async function startForumThread(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const parsed = ForumThreadWriteSchema.safeParse({
    cityId: text(form, 'cityId'),
    categoryId: text(form, 'categoryId'),
    title: text(form, 'title').trim(),
    body: text(form, 'body').trim(),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That thread could not be started as written.');

  let threadId: string;
  try {
    const payload = await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: '/forum/threads',
      body: parsed.data,
      accessToken: guarded.token,
    });
    threadId = ForumThreadSchema.parse(payload).id;
  } catch (error) {
    return fromApi(error, 'That thread could not be started.');
  }

  redirect(forumThreadPath(threadId));
}

/** `PATCH /forum/threads/:threadId` — the title, the body, or both. */
export async function editForumThread(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const threadId = IdSchema.safeParse(text(form, 'threadId'));
  if (!threadId.success) return failure('That thread could not be found.');

  const parsed = ForumThreadUpdateSchema.safeParse({
    title: text(form, 'title').trim(),
    body: text(form, 'body').trim(),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That thread could not be saved as written.');

  try {
    const payload = await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'PATCH',
      path: `/forum/threads/${threadId.data}`,
      body: parsed.data,
      accessToken: guarded.token,
    });
    ForumThreadSchema.parse(payload);
  } catch (error) {
    return fromApi(error, 'That thread could not be saved.');
  }

  return stay();
}

/** `DELETE /forum/threads/:threadId`, then the board — the thread may be gone. */
export async function withdrawForumThread(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const threadId = IdSchema.safeParse(text(form, 'threadId'));
  if (!threadId.success) return failure('That thread could not be found.');

  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'DELETE',
      path: `/forum/threads/${threadId.data}`,
      accessToken: guarded.token,
    });
  } catch (error) {
    return fromApi(error, 'That thread could not be withdrawn.');
  }

  revalidatePath(forumThreadPath(threadId.data));
  redirect(`${boardHref({})}?done=withdrawn`);
}

/* ------------------------------------------------------------------ replies */

/**
 * `POST /forum/threads/:threadId/replies`, then the page the reply sits on.
 *
 * Replies are oldest first, so a new one is on the last page. Which page that
 * is comes from the replies read's `total` (tombstones included, which is what
 * the list pages over) — asked after the write rather than computed from the
 * thread's `replyCount`, which counts published replies only and would land a
 * reader one page early on a thread with removed replies.
 */
export async function replyToForumThread(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const threadId = IdSchema.safeParse(text(form, 'threadId'));
  if (!threadId.success) return failure('That thread could not be found.');

  const parsed = ForumReplyWriteSchema.safeParse({ body: text(form, 'body').trim() });
  if (!parsed.success) return fromZod(parsed.error, 'That reply could not be posted as written.');

  let replyId: string;
  try {
    const payload = await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `/forum/threads/${threadId.data}/replies`,
      body: parsed.data,
      accessToken: guarded.token,
    });
    replyId = ForumReplySchema.parse(payload).id;
  } catch (error) {
    return fromApi(error, 'That reply could not be posted.');
  }

  let offset = 0;
  try {
    const page = ForumReplyPageSchema.parse(
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        path: `/forum/threads/${threadId.data}/replies?limit=1&offset=0`,
        accessToken: guarded.token,
      }),
    );
    offset = replyPageOffset(page.total - 1, FORUM_REPLY_PAGE_SIZE);
  } catch {
    // The reply is posted; the first page is a fine place to land if the
    // count cannot be read.
  }

  const path = forumThreadPath(threadId.data);
  revalidatePath(path);
  redirect(`${offset === 0 ? path : `${path}?offset=${String(offset)}`}#reply-${replyId}`);
}

/** `PATCH /forum/replies/:replyId`. */
export async function editForumReply(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const replyId = IdSchema.safeParse(text(form, 'replyId'));
  const threadId = IdSchema.safeParse(text(form, 'threadId'));
  if (!replyId.success || !threadId.success) return failure('That reply could not be found.');

  const parsed = ForumReplyWriteSchema.safeParse({ body: text(form, 'body').trim() });
  if (!parsed.success) return fromZod(parsed.error, 'That reply could not be saved as written.');

  try {
    const payload = await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'PATCH',
      path: `/forum/replies/${replyId.data}`,
      body: parsed.data,
      accessToken: guarded.token,
    });
    ForumReplySchema.parse(payload);
  } catch (error) {
    return fromApi(error, 'That reply could not be saved.');
  }

  return stay();
}

/** `DELETE /forum/replies/:replyId` — a tombstone stays in its place. */
export async function withdrawForumReply(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const replyId = IdSchema.safeParse(text(form, 'replyId'));
  const threadId = IdSchema.safeParse(text(form, 'threadId'));
  if (!replyId.success || !threadId.success) return failure('That reply could not be found.');

  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'DELETE',
      path: `/forum/replies/${replyId.data}`,
      accessToken: guarded.token,
    });
  } catch (error) {
    return fromApi(error, 'That reply could not be withdrawn.');
  }

  return stay();
}

/* ---------------------------------------------------------------- reporting */

const ReportSchema = z.object({
  reason: z.string().trim().min(1).max(120),
  note: z.string().trim().min(1).max(2_000).optional(),
});

/**
 * `POST /forum/threads/:id/reports` or `POST /forum/replies/:id/reports`.
 *
 * Returns rather than redirects: the post is still there and still the
 * reader's to read, and the form replaces itself with "filed" — nothing else
 * on the page changes, so there is nothing to re-render.
 */
export async function reportForumPost(
  _previous: ActionResult<{ caseId: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ caseId: string }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const kind = text(form, 'kind');
  if (kind !== 'thread' && kind !== 'reply') return failure('That could not be reported.');

  const postId = IdSchema.safeParse(text(form, 'postId'));
  if (!postId.success) return failure('That could not be reported.');

  const note = text(form, 'note').trim();
  const parsed = ReportSchema.safeParse({
    reason: text(form, 'reason').trim(),
    ...(note.length === 0 ? {} : { note }),
  });
  if (!parsed.success) return fromZod(parsed.error, 'Please choose a reason.');

  try {
    const payload = await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `/forum/${kind === 'thread' ? 'threads' : 'replies'}/${postId.data}/reports`,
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
