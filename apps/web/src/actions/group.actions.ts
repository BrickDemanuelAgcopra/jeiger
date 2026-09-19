'use server';

/**
 * Joining a group and taking part in its discussions — feature map §10's
 * Consumer column ("Join, answer", "Participate"), `GRP-2`, `GRP-4`.
 *
 * ## No `@Requires` counterpart on any of these, and the API says why
 *
 * `GroupMembersController`: "Feature map §29 sells no tier of 'may belong to a
 * group'", so joining and leaving are waived as `universal` in the API's
 * `@Requires` sweep. `GroupDiscussionsController` says the same of taking part:
 * the gate is membership of an approved group plus `group.discussions_enabled`,
 * decided by `DiscussionService` on every call. There is nothing for a client
 * to pre-check that the API would not decide better.
 *
 * ## The group id comes from the form, and that is safe here
 *
 * Unlike the organizer console, nothing in this file is scoped by a permission
 * the form could escalate: every write is about the caller themselves, and the
 * API checks membership of the group named in the path.
 *
 * ## What each action revalidates
 *
 * The whole `/groups/:slug` layout, because a join changes the header (member
 * count), the About tab (the button), and the Discussions tab (the composer)
 * at once. `slug` is only a cache key; nothing is authorised on it.
 */

import { revalidatePath } from 'next/cache';
import {
  DiscussionReplyWriteSchema,
  DiscussionWriteSchema,
  GroupJoinInputSchema,
  IdSchema,
  type GroupMember,
} from '@jeiger/contracts';

import { answersFromEntries } from '@/lib/group-view';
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
  if (token === undefined)
    return failure('Please sign in to do that.', { code: 'unauthenticated' });
  return { token };
}

function isFailure(value: ActionFailure | { token: string }): value is ActionFailure {
  return 'ok' in value;
}

function field(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  return value.trim();
}

function fromApi(error: unknown, fallback: string): ActionFailure {
  if (error instanceof ApiError) {
    return failure(error.envelope.message || fallback, {
      fieldErrors: error.fieldErrors,
      code: error.code,
    });
  }
  return failure(fallback);
}

/** The group id and slug every form here carries. `null` when either is malformed. */
function target(form: FormData): { groupId: string; slug: string } | null {
  const groupId = IdSchema.safeParse(field(form, 'groupId'));
  const slug = field(form, 'slug');
  if (!groupId.success || slug === undefined) return null;
  return { groupId: groupId.data, slug };
}

function revalidateGroup(slug: string): void {
  revalidatePath(`/groups/${encodeURIComponent(slug)}`, 'layout');
}

const groupPath = (groupId: string): string => `/groups/${encodeURIComponent(groupId)}`;

/* ------------------------------------------------------------- membership */

/**
 * `POST /groups/:groupId/members` — join, or ask to.
 *
 * The answer is `active` under an open policy and `pending` under approval; the
 * group decides, so the form offers no choice and the success state reads the
 * status that came back.
 */
export async function joinGroup(
  _previous: ActionResult<{ status: GroupMember['status'] }> | undefined,
  form: FormData,
): Promise<ActionResult<{ status: GroupMember['status'] }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const where = target(form);
  if (where === null) return failure('That group could not be found.');

  const parsed = GroupJoinInputSchema.safeParse({ answers: answersFromEntries(form.entries()) });
  if (!parsed.success) return fromZod(parsed.error, 'Check your answers and try again.');

  try {
    const member = await apiFetch<GroupMember>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `${groupPath(where.groupId)}/members`,
      body: parsed.data,
      accessToken: guarded.token,
    });
    revalidateGroup(where.slug);
    return success({ status: member.status });
  } catch (error) {
    return fromApi(error, 'Your request to join could not be sent.');
  }
}

/** `DELETE /groups/:groupId/members/me`. Idempotent; leaving never clears a ban. */
export async function leaveGroup(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const where = target(form);
  if (where === null) return failure('That group could not be found.');

  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'DELETE',
      path: `${groupPath(where.groupId)}/members/me`,
      accessToken: guarded.token,
    });
    revalidateGroup(where.slug);
    return success(null);
  } catch (error) {
    return fromApi(error, 'You could not be removed from the group.');
  }
}

/* ------------------------------------------------------------ discussions */

/** `POST /groups/:groupId/discussions`. Answers the new discussion's id for the redirect. */
export async function startDiscussion(
  _previous: ActionResult<{ id: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ id: string }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const where = target(form);
  if (where === null) return failure('That group could not be found.');

  const parsed = DiscussionWriteSchema.safeParse({
    title: field(form, 'title') ?? '',
    body: field(form, 'body') ?? '',
  });
  if (!parsed.success) return fromZod(parsed.error, 'A discussion needs a title and a message.');

  try {
    const created = await apiFetch<{ id: string }>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `${groupPath(where.groupId)}/discussions`,
      body: parsed.data,
      accessToken: guarded.token,
    });
    revalidateGroup(where.slug);
    return success({ id: created.id });
  } catch (error) {
    return fromApi(error, 'Your discussion could not be posted.');
  }
}

/** `POST /groups/:groupId/discussions/:discussionId/replies`. Replying follows it. */
export async function replyToDiscussion(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const where = target(form);
  const discussionId = IdSchema.safeParse(field(form, 'discussionId'));
  if (where === null || !discussionId.success)
    return failure('That discussion could not be found.');

  const parentReplyId = field(form, 'parentReplyId');
  const parsed = DiscussionReplyWriteSchema.safeParse({
    body: field(form, 'body') ?? '',
    ...(parentReplyId === undefined ? {} : { parentReplyId }),
  });
  if (!parsed.success) return fromZod(parsed.error, 'Write a reply first.');

  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `${groupPath(where.groupId)}/discussions/${encodeURIComponent(discussionId.data)}/replies`,
      body: parsed.data,
      accessToken: guarded.token,
    });
    revalidateGroup(where.slug);
    return success(null);
  } catch (error) {
    return fromApi(error, 'Your reply could not be posted.');
  }
}

/**
 * Like or unlike a discussion or a reply — `PUT`/`DELETE …/like`.
 *
 * `liked` is the state the viewer is moving **to**, so a double submit lands on
 * the same answer instead of toggling back.
 */
export async function setPostLiked(
  _previous: ActionResult<{ likeCount: number }> | undefined,
  form: FormData,
): Promise<ActionResult<{ likeCount: number }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const where = target(form);
  const postId = IdSchema.safeParse(field(form, 'postId'));
  const kind = field(form, 'kind');
  if (where === null || !postId.success || (kind !== 'discussion' && kind !== 'reply')) {
    return failure('That post could not be found.');
  }

  const path =
    kind === 'discussion'
      ? `${groupPath(where.groupId)}/discussions/${encodeURIComponent(postId.data)}/like`
      : `${groupPath(where.groupId)}/discussion-replies/${encodeURIComponent(postId.data)}/like`;

  try {
    const result = await apiFetch<{ likeCount: number }>({
      forward: await forwardedFromHeaders(),
      method: field(form, 'liked') === 'true' ? 'PUT' : 'DELETE',
      path,
      accessToken: guarded.token,
    });
    revalidateGroup(where.slug);
    return success(result);
  } catch (error) {
    return fromApi(error, 'That could not be saved.');
  }
}

/** `PUT`/`DELETE …/discussions/:discussionId/follow`. */
export async function setDiscussionFollowed(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const where = target(form);
  const discussionId = IdSchema.safeParse(field(form, 'discussionId'));
  if (where === null || !discussionId.success)
    return failure('That discussion could not be found.');

  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: field(form, 'followed') === 'true' ? 'PUT' : 'DELETE',
      path: `${groupPath(where.groupId)}/discussions/${encodeURIComponent(discussionId.data)}/follow`,
      accessToken: guarded.token,
    });
    revalidateGroup(where.slug);
    return success(null);
  } catch (error) {
    return fromApi(error, 'That could not be saved.');
  }
}

/**
 * Report a discussion or a reply. Trust & Safety first, then the group's
 * moderators (`TRUST_REPORTS`, ADR-058). The reasons are
 * `GET /report-reasons?entityType=discussion`.
 */
export async function reportPost(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const where = target(form);
  const postId = IdSchema.safeParse(field(form, 'postId'));
  const kind = field(form, 'kind');
  const reason = field(form, 'reason');
  if (where === null || !postId.success || (kind !== 'discussion' && kind !== 'reply')) {
    return failure('That post could not be found.');
  }
  if (reason === undefined || reason.length > 120) {
    return failure('Choose a reason for the report.', {
      fieldErrors: [{ path: 'reason', code: 'required', message: 'Choose a reason.' }],
      code: 'validation_failed',
    });
  }

  const note = field(form, 'note');
  const path =
    kind === 'discussion'
      ? `${groupPath(where.groupId)}/discussions/${encodeURIComponent(postId.data)}/report`
      : `${groupPath(where.groupId)}/discussion-replies/${encodeURIComponent(postId.data)}/report`;

  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path,
      body: { reason, ...(note === undefined ? {} : { note: note.slice(0, 2_000) }) },
      accessToken: guarded.token,
    });
    return success(null);
  } catch (error) {
    return fromApi(error, 'Your report could not be sent.');
  }
}
