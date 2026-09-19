'use server';

/**
 * Notification preferences and the inbox — `NOT-1`, feature map §32.
 *
 * ## One family per call
 *
 * `PUT /me/notification-preferences` takes a single `NotificationPreference`
 * and answers with the whole list, "rather than the whole grid: a full-document
 * write from a stale screen would silently revert a change made on another
 * device". Every switch therefore saves its own row, carrying the other four
 * channels of *that family* unchanged — which the form supplies as hidden
 * fields, because a partial row would read as "switch the rest off".
 *
 * ## Switching off does not switch everything off
 *
 * A template the catalogue marks `transactional` is sent regardless, and only
 * the Account family is. The screen says so rather than offering controls that
 * quietly do nothing — see `lib/server/notifications.ts`.
 */

import { revalidatePath } from 'next/cache';
import { NotificationPreferenceSchema, type NotificationPreference } from '@jeiger/contracts';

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
  if (token === undefined) {
    return failure('Please sign in to change your notifications.', { code: 'unauthenticated' });
  }
  return { token };
}

function isFailure(value: ActionFailure | { token: string }): value is ActionFailure {
  return 'ok' in value;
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

/** A checkbox submits nothing when off, so the form pairs each with a hidden `false`. */
function flag(form: FormData, name: string): boolean {
  return form.getAll(name).at(-1) === 'true';
}

/** `PUT /me/notification-preferences` — one family's five switches. */
export async function saveNotificationPreference(
  _previous: ActionResult<readonly NotificationPreference[]> | undefined,
  form: FormData,
): Promise<ActionResult<readonly NotificationPreference[]>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const category = form.get('category');
  const parsed = NotificationPreferenceSchema.safeParse({
    category: typeof category === 'string' ? category : '',
    email: flag(form, 'email'),
    sms: flag(form, 'sms'),
    push: flag(form, 'push'),
    inbox: flag(form, 'inbox'),
    marketingOptIn: flag(form, 'marketingOptIn'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'Those settings could not be saved.');

  try {
    const response = await apiFetch<{ preferences: NotificationPreference[] }>({
      forward: await forwardedFromHeaders(),
      method: 'PUT',
      path: '/me/notification-preferences',
      body: parsed.data,
      accessToken: guarded.token,
    });
    revalidatePath('/settings/notifications');
    return success(response.preferences);
  } catch (error) {
    return fromApi(error, 'Those settings could not be saved.');
  }
}

/**
 * `POST /me/notifications/:id/read`.
 *
 * 404 on an item that is already read, because the update matches only unread
 * rows — the same answer as "no such item" and "not yours", so the route is not
 * an existence oracle. Treated here as success: the caller wanted it read, and
 * it is.
 */
export async function markNotificationRead(
  _previous: ActionResult<{ read: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ read: true }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const id = form.get('id');
  if (typeof id !== 'string' || id.length === 0)
    return failure('That could not be marked as read.');

  try {
    await apiFetch({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `/me/notifications/${encodeURIComponent(id)}/read`,
      accessToken: guarded.token,
    });
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 404) {
      return fromApi(error, 'That could not be marked as read.');
    }
  }

  revalidatePath('/notifications');
  return success({ read: true });
}

/** `POST /me/notifications/read-all`. */
export async function markAllNotificationsRead(
  _previous: ActionResult<{ marked: number }> | undefined,
  form: FormData,
): Promise<ActionResult<{ marked: number }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  try {
    const result = await apiFetch<{ marked: number }>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: '/me/notifications/read-all',
      accessToken: guarded.token,
    });
    revalidatePath('/notifications');
    return success(result);
  } catch (error) {
    return fromApi(error, 'Those could not be marked as read.');
  }
}
