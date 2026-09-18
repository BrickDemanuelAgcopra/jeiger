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
import {
  IdVerificationSessionSchema,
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
