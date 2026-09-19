'use server';

/**
 * Friends, follows, blocks and reports — `SOC-1`, feature map §19.
 *
 * No `@Requires` counterpart on any of these, and `FriendsController` says why:
 * §29's entitlement matrix sells no friendship capability. What gates the whole
 * surface is the `friends_enabled` **flag**, checked by the API on every route,
 * and what bounds it is the throttler and `social.*` config.
 *
 * ## Blocking is never gated and never explains itself
 *
 * A block severs the relationship in both directions and tells the blocked
 * account nothing — not that it happened, not that it exists. So there is no
 * confirmation the other side can observe and no error that distinguishes
 * "already blocked" from "blocked just now".
 */

import { revalidatePath } from 'next/cache';
import {
  BlockInputSchema,
  FollowInputSchema,
  FriendRequestInputSchema,
  UserReportInputSchema,
  type FriendshipState,
} from '@jeiger/contracts';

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

function revalidateSocial(): void {
  revalidatePath('/friends');
  revalidatePath('/following');
}

/* ----------------------------------------------------------------- friends */

/**
 * `POST /friends/requests` — ask to be somebody's friend.
 *
 * Asking somebody who has already asked you **accepts** their request instead,
 * which the API does rather than telling you they asked first: a person who has
 * looked at a request and asked back has agreed, and "they already asked you"
 * would be true and useless.
 */
export async function requestFriend(
  _previous: ActionResult<{ state: FriendshipState }> | undefined,
  form: FormData,
): Promise<ActionResult<{ state: FriendshipState }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const parsed = FriendRequestInputSchema.safeParse({ userId: field(form, 'userId') ?? '' });
  if (!parsed.success) return fromZod(parsed.error, 'That request could not be sent.');

  try {
    const result = await apiFetch<{ state: FriendshipState }>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: '/friends/requests',
      body: parsed.data,
      accessToken: guarded.token,
    });
    revalidateSocial();
    return success(result);
  } catch (error) {
    return fromApi(error, 'That request could not be sent.');
  }
}

/**
 * `POST /friends/requests/:userId/accept`.
 *
 * `async` rather than a function that returns a promise, and the difference is
 * not style: a `'use server'` module may export **only** async functions, and
 * Next drops the ones that are not — leaving an import that typechecks and is
 * missing at runtime.
 */
export async function acceptFriend(
  _previous: ActionResult<{ state: FriendshipState }> | undefined,
  form: FormData,
): Promise<ActionResult<{ state: FriendshipState }>> {
  return respondToRequest(form, 'accept');
}

/** `POST /friends/requests/:userId/decline`. */
export async function declineFriend(
  _previous: ActionResult<{ state: FriendshipState }> | undefined,
  form: FormData,
): Promise<ActionResult<{ state: FriendshipState }>> {
  return respondToRequest(form, 'decline');
}

async function respondToRequest(
  form: FormData,
  decision: 'accept' | 'decline',
): Promise<ActionResult<{ state: FriendshipState }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const userId = field(form, 'userId');
  if (userId === undefined) return failure('That request could not be answered.');

  try {
    const result = await apiFetch<{ state: FriendshipState }>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `/friends/requests/${encodeURIComponent(userId)}/${decision}`,
      accessToken: guarded.token,
    });
    revalidateSocial();
    return success(result);
  } catch (error) {
    return fromApi(error, 'That request could not be answered.');
  }
}

/** `DELETE /friends/:userId` — remove a friendship, or cancel a request. */
export async function removeFriend(
  _previous: ActionResult<{ removed: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ removed: true }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const userId = field(form, 'userId');
  if (userId === undefined) return failure('That could not be removed.');

  try {
    await apiFetch({
      forward: await forwardedFromHeaders(),
      method: 'DELETE',
      path: `/friends/${encodeURIComponent(userId)}`,
      accessToken: guarded.token,
    });
    revalidateSocial();
    return success({ removed: true });
  } catch (error) {
    return fromApi(error, 'That could not be removed.');
  }
}

/* ----------------------------------------------------------------- follows */

/** `POST /follows` — follow a person, a collection or a business. */
export async function follow(
  _previous: ActionResult<{ followed: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ followed: true }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const parsed = FollowInputSchema.safeParse({
    targetType: field(form, 'targetType') ?? '',
    targetId: field(form, 'targetId') ?? '',
  });
  if (!parsed.success) return fromZod(parsed.error, 'That could not be followed.');

  try {
    await apiFetch({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: '/follows',
      body: parsed.data,
      accessToken: guarded.token,
    });
    revalidateSocial();
    return success({ followed: true });
  } catch (error) {
    return fromApi(error, 'That could not be followed.');
  }
}

/** `DELETE /follows/:targetType/:targetId`. */
export async function unfollow(
  _previous: ActionResult<{ unfollowed: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ unfollowed: true }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const targetType = field(form, 'targetType');
  const targetId = field(form, 'targetId');
  if (targetType === undefined || targetId === undefined) {
    return failure('That could not be unfollowed.');
  }

  try {
    await apiFetch({
      forward: await forwardedFromHeaders(),
      method: 'DELETE',
      path: `/follows/${encodeURIComponent(targetType)}/${encodeURIComponent(targetId)}`,
      accessToken: guarded.token,
    });
    revalidateSocial();
    return success({ unfollowed: true });
  } catch (error) {
    return fromApi(error, 'That could not be unfollowed.');
  }
}

/* ------------------------------------------------------- blocks and reports */

/** `POST /blocks` — sever the relationship, silently and in both directions. */
export async function blockUser(
  _previous: ActionResult<{ blocked: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ blocked: true }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const parsed = BlockInputSchema.safeParse({ userId: field(form, 'userId') ?? '' });
  if (!parsed.success) return fromZod(parsed.error, 'That account could not be blocked.');

  try {
    await apiFetch({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: '/blocks',
      body: parsed.data,
      accessToken: guarded.token,
    });
    revalidateSocial();
    revalidatePath('/messages');
    return success({ blocked: true });
  } catch (error) {
    return fromApi(error, 'That account could not be blocked.');
  }
}

/** `DELETE /blocks/:userId` — unblock. The friendship does not come back. */
export async function unblockUser(
  _previous: ActionResult<{ unblocked: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ unblocked: true }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const userId = field(form, 'userId');
  if (userId === undefined) return failure('That account could not be unblocked.');

  try {
    await apiFetch({
      forward: await forwardedFromHeaders(),
      method: 'DELETE',
      path: `/blocks/${encodeURIComponent(userId)}`,
      accessToken: guarded.token,
    });
    revalidateSocial();
    return success({ unblocked: true });
  } catch (error) {
    return fromApi(error, 'That account could not be unblocked.');
  }
}

/**
 * `POST /blocks/reports` — report an account to moderation (`TS-1`).
 *
 * `conversationId` is included when the report was made from a thread, because
 * a moderator reading it needs the context and asking the reporter to describe
 * it from memory is how reports become unactionable.
 */
export async function reportUser(
  _previous: ActionResult<{ id: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ id: string }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const note = field(form, 'note');
  const conversationId = field(form, 'conversationId');

  const parsed = UserReportInputSchema.safeParse({
    userId: field(form, 'userId') ?? '',
    reason: field(form, 'reason') ?? '',
    ...(note === undefined ? {} : { note }),
    ...(conversationId === undefined ? {} : { conversationId }),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That report could not be sent.');

  try {
    const report = await apiFetch<{ id: string }>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: '/blocks/reports',
      body: parsed.data,
      accessToken: guarded.token,
    });
    return success(report);
  } catch (error) {
    return fromApi(error, 'That report could not be sent.');
  }
}
