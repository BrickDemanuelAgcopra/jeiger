'use server';

/**
 * Photo and ID verification — `VER-1`, feature map §30 (P72 · TASK-072, over P70's API).
 *
 * ## The selfie is uploaded first, by the browser, through `/api/media`
 *
 * `MED-1`: the bytes that reach the API must be the bytes the browser picked, so
 * the image goes through the multipart BFF route as `ownerType: 'verification'`
 * owned by the person themselves, and this action only names the media id it
 * got back. The API refuses a media id that is not the caller's own verification
 * image (`invalid_selfie`), so naming somebody else's does nothing.
 *
 * ## The provider URL is handed back, not followed
 *
 * `POST /me/verification/id` answers with a URL at the provider that is "shown
 * once; nothing else carries it". The form opens it for the person; nothing
 * stores it.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  IdVerificationSessionSchema,
  OrganizerVerificationSchema,
  OrganizerVerificationSubmitSchema,
  type OrganizerVerification,
  StartIdVerificationSchema,
  StartPhotoVerificationSchema,
  type IdVerificationSession,
  type PersonVerificationAttempt,
} from '@jeiger/contracts';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';
import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { ORGANIZER_VERIFICATION_PATH } from '@/lib/organizer-verification-view';

async function tokenFor(form: FormData): Promise<string | ActionResult<never>> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }
  const token = await accessToken();
  return token ?? failure('Please sign in again.', { code: 'unauthenticated' });
}

function fromApi(error: unknown, fallback: string): ActionResult<never> {
  if (error instanceof ApiError) {
    return failure(error.envelope.message || fallback, {
      fieldErrors: error.fieldErrors,
      code: error.denyReason ?? error.code,
    });
  }
  return failure(fallback);
}

/** `POST /me/verification/photo` — the selfie already uploaded as `verification` media. */
export async function startPhotoVerification(
  _previous: ActionResult<PersonVerificationAttempt> | undefined,
  form: FormData,
): Promise<ActionResult<PersonVerificationAttempt>> {
  const token = await tokenFor(form);
  if (typeof token !== 'string') return token;

  const parsed = StartPhotoVerificationSchema.safeParse({
    selfieMediaId: form.get('selfieMediaId'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'Take a selfie first.');

  try {
    const attempt = await apiFetch<PersonVerificationAttempt>({
      method: 'POST',
      path: '/me/verification/photo',
      body: parsed.data,
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
    revalidatePath('/settings/verification');
    return success(attempt);
  } catch (error) {
    return fromApi(error, 'Your selfie could not be submitted.');
  }
}

/** `POST /me/verification/id` — opens a provider session and returns its URL once. */
export async function startIdVerification(
  _previous: ActionResult<IdVerificationSession> | undefined,
  form: FormData,
): Promise<ActionResult<IdVerificationSession>> {
  const token = await tokenFor(form);
  if (typeof token !== 'string') return token;

  const parsed = StartIdVerificationSchema.safeParse({ documentType: form.get('documentType') });
  if (!parsed.success) return fromZod(parsed.error, 'Choose a document first.');

  try {
    const session = IdVerificationSessionSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: '/me/verification/id',
        body: parsed.data,
        accessToken: token,
        forward: await forwardedFromHeaders(),
      }),
    );
    revalidatePath('/settings/verification');
    return success(session);
  } catch (error) {
    return fromApi(error, 'ID verification could not be started.');
  }
}

/**
 * TASK-094b · `VER-2` — `POST /me/verification/organizer` (P70).
 *
 * The documents were uploaded first, by the browser, as `verification` media
 * owned by the organizer (PRD §12 q436); this action names their ids. The API
 * refuses any id that is not the caller's own verification media
 * (`invalid_documents`) and a second request while one is pending (409), so
 * this action decides neither. `expiresAt` arrives as a calendar date from a
 * date input and is sent as the end of that day in UTC — a document valid
 * "until 30 June" is still valid on 30 June. Success navigates with the new
 * request's status as a closed-list outcome, because the list it adds to is
 * on this page.
 */
export async function submitOrganizerVerification(
  _previous: ActionResult<OrganizerVerification> | undefined,
  form: FormData,
): Promise<ActionResult<OrganizerVerification>> {
  const token = await tokenFor(form);
  if (typeof token !== 'string') return token;

  const reference = String(form.get('reference') ?? '').trim();
  const expires = String(form.get('expiresOn') ?? '').trim();
  if (expires.length > 0 && !/^\d{4}-\d{2}-\d{2}$/u.test(expires)) {
    return failure('Enter the expiry as a date.', {
      fieldErrors: [{ path: 'expiresOn', code: 'invalid', message: 'Enter the expiry as a date.' }],
    });
  }
  const parsed = OrganizerVerificationSubmitSchema.safeParse({
    documentMediaIds: form.getAll('documentMediaId').map(String),
    ...(reference.length === 0 ? {} : { reference }),
    ...(expires.length === 0 ? {} : { expiresAt: `${expires}T23:59:59.000Z` }),
  });
  if (!parsed.success) return fromZod(parsed.error, 'Add at least one document.');

  let submitted: OrganizerVerification;
  try {
    const row = OrganizerVerificationSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: '/me/verification/organizer',
        body: parsed.data,
        accessToken: token,
        forward: await forwardedFromHeaders(),
      }),
    );
    submitted = row;
  } catch (error) {
    return fromApi(error, 'Your documents could not be submitted.');
  }
  // The request list on this page is what changed (P85e: both, on a dynamic page).
  revalidatePath(ORGANIZER_VERIFICATION_PATH);
  redirect(`${ORGANIZER_VERIFICATION_PATH}?done=${submitted.status}`);
}
