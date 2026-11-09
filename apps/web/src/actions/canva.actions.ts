'use server';

/**
 * Design with Canva on the Meetup form (TASK-177 · `EVT-18`; PRD §12 q1269,
 * q1286). The buttons of `CanvaCover`, each a `formAction`, so each carries
 * that form's CSRF token and event id:
 *
 * - **Connect Canva** — `POST /me/canva/connect`, then the browser goes to
 *   Canva's authorization page; it comes back through `/api/canva/callback`.
 * - **Design in Canva** — `POST /events/:id/canva/design` answers the edit URL,
 *   shown as a link that opens Canva in a new tab.
 * - **Use my Canva design** — `POST /events/:id/canva/import`: the API exports
 *   the design and runs it through the upload pipeline; then
 *   `PATCH /events/:id { coverMediaId }` makes it the cover, exactly as an
 *   uploaded cover is set (`setEventCover`).
 * - **Disconnect Canva** — `DELETE /me/canva`: revoked at Canva, then removed.
 *
 * Until TASK-172's poster picker exists this is the entry point; the picker
 * takes `CanvaCover` as it is.
 */

import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { CanvaConnectStartSchema, CanvaDesignOpenSchema, IdSchema } from '@jeiger/contracts';

import { failure, success, type ActionFailure, type ActionResult } from '@/actions/action-result';
import {
  CANVA_EVENT_COOKIE,
  CANVA_EVENT_COOKIE_MAX_AGE,
  CANVA_EVENT_COOKIE_PATH,
  cookiesAreSecure,
  httpOnlyFlags,
} from '@/lib/cookies';
import { eventEditHref, eventHref } from '@/lib/event-form';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { serverEnv } from '@/lib/server/env';
import { accessToken } from '@/lib/server/session';

export interface CanvaImported {
  readonly id: string;
  /** Whether moderation has approved it yet; until then the cover shows once it has. */
  readonly approved: boolean;
}

async function guard(form: FormData): Promise<ActionFailure | { token: string; eventId: string }> {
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
  const eventId = IdSchema.safeParse(form.get('eventId'));
  if (!eventId.success) return failure('That event could not be found.');
  return { token, eventId: eventId.data };
}

function refused(error: unknown, fallback: string): ActionFailure {
  if (error instanceof ApiError) {
    return failure(error.envelope.message || fallback, {
      code: error.denyReason === undefined ? error.code : `denied:${error.denyReason}`,
    });
  }
  return failure(fallback);
}

const eventPath = (eventId: string): string => `/events/${encodeURIComponent(eventId)}`;

export async function connectCanva(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if ('ok' in guarded) return guarded;
  let authorizationUrl: string;
  try {
    const started = CanvaConnectStartSchema.safeParse(
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        method: 'POST',
        path: '/me/canva/connect',
        body: { eventId: guarded.eventId },
        accessToken: guarded.token,
      }),
    );
    if (!started.success) return failure('Canva could not be reached. Try again.');
    authorizationUrl = started.data.authorizationUrl;
  } catch (error) {
    return refused(error, 'Canva could not be reached. Try again.');
  }
  // Where the callback brings the host back to, even when the connection fails
  // and the API names no event (TASK-234).
  (await cookies()).set(
    CANVA_EVENT_COOKIE,
    guarded.eventId,
    httpOnlyFlags({
      secure: cookiesAreSecure(serverEnv().NEXT_PUBLIC_SITE_URL),
      path: CANVA_EVENT_COOKIE_PATH,
      maxAge: CANVA_EVENT_COOKIE_MAX_AGE,
    }),
  );
  redirect(authorizationUrl);
}

export async function openCanvaDesign(
  _previous: ActionResult<{ editUrl: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ editUrl: string }>> {
  const guarded = await guard(form);
  if ('ok' in guarded) return guarded;
  try {
    const opened = CanvaDesignOpenSchema.safeParse(
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        method: 'POST',
        path: `${eventPath(guarded.eventId)}/canva/design`,
        accessToken: guarded.token,
      }),
    );
    return opened.success
      ? success({ editUrl: opened.data.editUrl })
      : failure('Canva could not open that design. Try again.');
  } catch (error) {
    return refused(error, 'Canva could not open that design. Try again.');
  }
}

export async function importCanvaDesign(
  _previous: ActionResult<CanvaImported> | undefined,
  form: FormData,
): Promise<ActionResult<CanvaImported>> {
  const guarded = await guard(form);
  if ('ok' in guarded) return guarded;
  let imported: CanvaImported;
  try {
    const media = await apiFetch<{
      id?: unknown;
      variants?: { medium?: { url?: unknown } };
    }>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `${eventPath(guarded.eventId)}/canva/import`,
      accessToken: guarded.token,
    });
    const id = IdSchema.safeParse(media.id);
    if (!id.success) return failure('That design could not be brought back. Try again.');
    imported = { id: id.data, approved: typeof media.variants?.medium?.url === 'string' };
  } catch (error) {
    return refused(error, 'That design could not be brought back. Try again.');
  }
  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'PATCH',
      path: eventPath(guarded.eventId),
      body: { coverMediaId: imported.id },
      accessToken: guarded.token,
    });
  } catch (error) {
    return refused(error, 'Your design came back but could not be made the cover. Try again.');
  }
  revalidatePath(eventHref(guarded.eventId));
  revalidatePath(eventEditHref(guarded.eventId));
  return success(imported);
}

export async function disconnectCanva(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if ('ok' in guarded) return guarded;
  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'DELETE',
      path: '/me/canva',
      accessToken: guarded.token,
    });
  } catch (error) {
    return refused(error, 'Canva could not be disconnected. Try again.');
  }
  revalidatePath(eventEditHref(guarded.eventId));
  return success(null);
}
