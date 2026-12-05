'use server';

/**
 * A Meetup's hosts invite people by email (TASK-174 · `NOT-3`; PRD §12
 * q1277–q1279). Four thin hops to `/events/:eventId/guests…`:
 *
 * - `previewMeetupInvitations` — typed lines, or one CSV/XLSX file passed on
 *   to the API as multipart; nothing is kept;
 * - `sendMeetupInvitations` — the rows the host kept, with the page's
 *   `Idempotency-Key`;
 * - `meetupGuestLink` — "copy their link" (the same link) or "new link";
 * - `resendMeetupInvitation`.
 *
 * Every one checks the origin and the CSRF token first, and gives a refusal
 * back as the API's own sentence.
 */

import { revalidatePath } from 'next/cache';
import {
  GuestImportPreviewSchema,
  IdSchema,
  MeetupInvitationsResultSchema,
  MeetupInvitationsWriteSchema,
  MeetupInviteLinkSchema,
  type GuestImportPreview,
  type MeetupInvitationsResult,
} from '@jeiger/contracts';
import { z } from 'zod';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { eventEditHref } from '@/lib/event-form';
import { ApiError, apiFetch, rawApiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';

/** The largest file this hop passes on; the API's own limit is checked there. */
const MAX_FILE_BYTES = 5 * 1024 * 1024;

async function guard(
  form: FormData,
): Promise<{ readonly token: string; readonly eventId: string } | ActionResult<never>> {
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

function refused(error: unknown, fallback: string): ActionResult<never> {
  if (!(error instanceof ApiError)) return failure(fallback);
  return failure(error.envelope.message || fallback, {
    code: error.denyReason === undefined ? error.code : `denied:${error.denyReason}`,
  });
}

const guestsPath = (eventId: string): string => `/events/${encodeURIComponent(eventId)}/guests`;

export async function previewMeetupInvitations(
  _previous: ActionResult<GuestImportPreview> | undefined,
  form: FormData,
): Promise<ActionResult<GuestImportPreview>> {
  const guarded = await guard(form);
  if ('ok' in guarded) return guarded;
  const { token, eventId } = guarded;
  const file = form.get('file');
  const text = form.get('text');
  const hasFile = file instanceof File && file.size > 0;
  if (!hasFile && (typeof text !== 'string' || text.trim() === '')) {
    return failure('Type some addresses or choose a file.', {
      fieldErrors: [
        { path: 'text', code: 'required', message: 'Type some addresses or choose a file.' },
      ],
    });
  }
  if (hasFile && file.size > MAX_FILE_BYTES) {
    return failure('That file is too large.', {
      fieldErrors: [{ path: 'file', code: 'too_large', message: 'That file is too large.' }],
    });
  }
  try {
    let payload: unknown;
    if (hasFile) {
      const body = new FormData();
      body.set('file', file, 'guests');
      const answer = await rawApiFetch({
        method: 'POST',
        path: `${guestsPath(eventId)}/invitations/preview`,
        rawBody: body,
        accessToken: token,
        forward: await forwardedFromHeaders(),
      });
      payload = await answer.json().catch(() => null);
      if (!answer.ok) {
        const message =
          typeof (payload as { message?: unknown } | null)?.message === 'string'
            ? (payload as { message: string }).message
            : 'That list could not be read.';
        return failure(message);
      }
    } else {
      payload = await apiFetch<unknown>({
        method: 'POST',
        path: `${guestsPath(eventId)}/invitations/preview`,
        body: { text },
        accessToken: token,
        forward: await forwardedFromHeaders(),
      });
    }
    const preview = GuestImportPreviewSchema.safeParse(payload);
    return preview.success ? success(preview.data) : failure('That list could not be read.');
  } catch (error) {
    return refused(error, 'That list could not be read.');
  }
}

const KeySchema = z.string().min(8).max(200);

export async function sendMeetupInvitations(
  _previous: ActionResult<MeetupInvitationsResult> | undefined,
  form: FormData,
): Promise<ActionResult<MeetupInvitationsResult>> {
  const guarded = await guard(form);
  if ('ok' in guarded) return guarded;
  const { token, eventId } = guarded;
  const key = KeySchema.safeParse(form.get('idempotencyKey'));
  let rows: unknown;
  try {
    rows = JSON.parse(typeof form.get('rows') === 'string' ? (form.get('rows') as string) : '[]');
  } catch {
    rows = null;
  }
  const write = MeetupInvitationsWriteSchema.safeParse({ rows });
  if (!key.success) return failure('This form has expired. Reload the page.');
  if (!write.success) return fromZod(write.error, 'Choose who to invite.');
  try {
    const payload = await apiFetch<unknown>({
      method: 'POST',
      path: `${guestsPath(eventId)}/invitations`,
      body: write.data,
      accessToken: token,
      idempotencyKey: key.data,
      forward: await forwardedFromHeaders(),
    });
    revalidatePath(eventEditHref(eventId));
    const result = MeetupInvitationsResultSchema.safeParse(payload);
    return result.success ? success(result.data) : failure('The invitations could not be sent.');
  } catch (error) {
    return refused(error, 'The invitations could not be sent.');
  }
}

const LinkKindSchema = z.enum(['copy', 'new']);

export async function meetupGuestLink(
  _previous: ActionResult<{ url: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ url: string }>> {
  const guarded = await guard(form);
  if ('ok' in guarded) return guarded;
  const { token, eventId } = guarded;
  const guestId = IdSchema.safeParse(form.get('guestId'));
  const kind = LinkKindSchema.safeParse(form.get('kind'));
  if (!guestId.success || !kind.success) return failure('That guest could not be found.');
  try {
    const payload = await apiFetch<unknown>({
      method: 'POST',
      path: `${guestsPath(eventId)}/${encodeURIComponent(guestId.data)}/${kind.data === 'copy' ? 'link' : 'new-link'}`,
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
    const link = MeetupInviteLinkSchema.safeParse(payload);
    return link.success ? success(link.data) : failure('That link could not be read.');
  } catch (error) {
    return refused(error, 'That link could not be read.');
  }
}

export async function resendMeetupInvitation(
  _previous: ActionResult<{ sent: boolean }> | undefined,
  form: FormData,
): Promise<ActionResult<{ sent: boolean }>> {
  const guarded = await guard(form);
  if ('ok' in guarded) return guarded;
  const { token, eventId } = guarded;
  const guestId = IdSchema.safeParse(form.get('guestId'));
  if (!guestId.success) return failure('That guest could not be found.');
  try {
    const payload = await apiFetch<{ sent?: unknown }>({
      method: 'POST',
      path: `${guestsPath(eventId)}/${encodeURIComponent(guestId.data)}/resend`,
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
    revalidatePath(eventEditHref(eventId));
    return payload.sent === true
      ? success({ sent: true })
      : failure('The invitation could not be sent; try again in a minute.');
  } catch (error) {
    return refused(error, 'The invitation could not be sent.');
  }
}

/**
 * TASK-260 (q1486, Partiful's "guests can invite mutuals"): a going guest
 * invites one friend by email, when the party allows it. The API holds the
 * party's cap per guest and every limit the hosts' invitations have.
 */
export async function inviteFriendAsGuest(
  _previous: ActionResult<MeetupInvitationsResult> | undefined,
  form: FormData,
): Promise<ActionResult<MeetupInvitationsResult>> {
  const guarded = await guard(form);
  if ('ok' in guarded) return guarded;
  const { token, eventId } = guarded;
  const key = KeySchema.safeParse(form.get('idempotencyKey'));
  const name = typeof form.get('name') === 'string' ? (form.get('name') as string).trim() : '';
  const email = typeof form.get('email') === 'string' ? (form.get('email') as string).trim() : '';
  const write = MeetupInvitationsWriteSchema.safeParse({ rows: [{ name, email }] });
  if (!key.success) return failure('This form has expired. Reload the page.');
  if (!write.success) return fromZod(write.error, 'Give their name and email address.');
  try {
    const payload = await apiFetch<unknown>({
      method: 'POST',
      path: `${guestsPath(eventId)}/me/invitations`,
      body: write.data,
      accessToken: token,
      idempotencyKey: key.data,
      forward: await forwardedFromHeaders(),
    });
    const result = MeetupInvitationsResultSchema.safeParse(payload);
    return result.success ? success(result.data) : failure('The invitation could not be sent.');
  } catch (error) {
    return refused(error, 'The invitation could not be sent.');
  }
}
