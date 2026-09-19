'use server';

/**
 * Account settings — `AUTH-3`, `AUTH-5`, `AUTH-6`, feature map §1.
 *
 * The identifiers somebody signs in with, the data-protection rights, and the
 * end of the account. No `@Requires` counterpart on any of them: exercising a
 * data-protection right is not a plan capability, and an entitlement check on
 * one would be the wrong thing in a way a regulator would notice.
 *
 * ## Three of these end the session, and the screen has to know
 *
 * Confirming a new address, resetting a password and deleting an account all
 * revoke every session including this one. Each returns enough for the page to
 * say so before the next navigation discovers it — a redirect to `/login` with
 * no explanation reads as a bug.
 */

import { revalidatePath } from 'next/cache';
import {
  EmailChangeRequestSchema,
  ForgotPasswordRequestSchema,
  type AccountDeletionResponse,
  type DataRequest,
  type EmailChangeResponse,
} from '@jeiger/contracts';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { accessToken, clearSession } from '@/lib/server/session';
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
    return failure('Please sign in to change your account settings.', { code: 'unauthenticated' });
  }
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

/* ------------------------------------------------------------ identifiers */

/**
 * `POST /me/account/email` — ask to move to a new address (`AUTH-3`).
 *
 * The answer is `expiresAt` whether or not the address is already registered,
 * and this action passes that through unchanged: a screen that said "that
 * address is taken" would turn the settings page into an account-existence
 * oracle for any address somebody cares to type.
 */
export async function requestEmailChange(
  _previous: ActionResult<EmailChangeResponse> | undefined,
  form: FormData,
): Promise<ActionResult<EmailChangeResponse>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const password = field(form, 'password');
  const parsed = EmailChangeRequestSchema.safeParse({
    email: field(form, 'email') ?? '',
    ...(password === undefined ? {} : { password }),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That address could not be used.');

  try {
    const started = await apiFetch<EmailChangeResponse>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: '/me/account/email',
      body: parsed.data,
      accessToken: guarded.token,
    });
    return success(started);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      return failure('That password is not right.', {
        fieldErrors: [
          { path: 'password', code: 'invalid', message: 'That password is not right.' },
        ],
        code: 'invalid_credentials',
      });
    }
    return fromApi(error, 'That change could not be started.');
  }
}

/**
 * `POST /auth/password/forgot` — mail a reset link (`AUTH-3`).
 *
 * This is how a signed-in person changes their password, and it is not a
 * workaround: there is no signed-in "old password, new password" route, and
 * building the screen as though there were would have meant inventing one. The
 * link ends every session when it is used, which is the property that makes it
 * the right tool for "I think somebody else has my password".
 *
 * Public, so it takes no token — and answers the same way for every address.
 */
export async function sendPasswordReset(
  _previous: ActionResult<{ sent: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ sent: true }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const parsed = ForgotPasswordRequestSchema.safeParse({ email: field(form, 'email') ?? '' });
  if (!parsed.success) return fromZod(parsed.error, 'That link could not be sent.');

  try {
    await apiFetch({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: '/auth/password/forgot',
      body: parsed.data,
    });
    return success({ sent: true });
  } catch (error) {
    return fromApi(error, 'That link could not be sent.');
  }
}

/* ------------------------------------------------------- data rights (AUTH-6) */

/** `POST /me/account/exports` — ask for a copy of everything. */
export async function requestDataExport(
  _previous: ActionResult<DataRequest> | undefined,
  form: FormData,
): Promise<ActionResult<DataRequest>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  try {
    const request = await apiFetch<DataRequest>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: '/me/account/exports',
      accessToken: guarded.token,
    });
    revalidatePath('/settings/privacy');
    return success(request);
  } catch (error) {
    // `privacy.export_cooldown_hours` — GDPR Art. 12(5)'s allowance for
    // manifestly excessive repeat requests. A 429 here is the policy working,
    // and the API says when to come back.
    return fromApi(error, 'That export could not be requested.');
  }
}

/**
 * `DELETE /me/account` — schedule deletion with the 28-day window.
 *
 * The session ends here too, so the cookies are cleared before returning: the
 * next page would otherwise render as signed-in against a token the API has
 * already revoked. The restore window is on the response, which is what the
 * banner counts down to.
 */
export async function deleteAccount(
  _previous: ActionResult<AccountDeletionResponse> | undefined,
  form: FormData,
): Promise<ActionResult<AccountDeletionResponse>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const password = field(form, 'password');
  const reason = field(form, 'reason');

  try {
    const scheduled = await apiFetch<AccountDeletionResponse>({
      forward: await forwardedFromHeaders(),
      method: 'DELETE',
      path: '/me/account',
      body: {
        ...(password === undefined ? {} : { password }),
        ...(reason === undefined ? {} : { reason }),
      },
      accessToken: guarded.token,
    });
    await clearSession();
    return success(scheduled);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      return failure('That password is not right.', {
        fieldErrors: [
          { path: 'password', code: 'invalid', message: 'That password is not right.' },
        ],
        code: 'invalid_credentials',
      });
    }
    return fromApi(error, 'This account could not be deleted.');
  }
}

/**
 * `POST /me/account/erasure` — waive the restore window (`AUTH-6`).
 *
 * Only valid on an account that is already deleted: the window is the safety
 * net, and removing it is a second, separate decision. So this is reachable
 * only from the page somebody lands on *after* deleting, and the API refuses it
 * with a 409 anywhere else.
 */
export async function requestImmediateErasure(
  _previous: ActionResult<{ requestId: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ requestId: string }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  try {
    const requested = await apiFetch<{ requestId: string }>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: '/me/account/erasure',
      accessToken: guarded.token,
    });
    return success(requested);
  } catch (error) {
    return fromApi(error, 'That request could not be made.');
  }
}

/**
 * `POST /auth/account/restore` — undo a scheduled deletion (`AUTH-6`).
 *
 * Public, and it has to be: a deleted account cannot authenticate, so the
 * single-use token from the deletion email is the credential. No session is
 * issued — the account is active again and its owner signs in normally.
 */
export async function restoreAccount(
  _previous: ActionResult<{ restored: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ restored: true }>> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }

  const token = field(form, 'token');
  if (token === undefined) return failure('That link is not valid.');

  try {
    await apiFetch({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: '/auth/account/restore',
      body: { token },
    });
    return success({ restored: true });
  } catch (error) {
    return fromApi(error, 'That link is no longer valid.');
  }
}

/**
 * `POST /auth/email/confirm` — redeem a change-of-address link (`AUTH-3`).
 *
 * Public, because the link is clicked from a mail client. Succeeding ends every
 * session on the account, so the cookies are cleared here: the page that
 * renders next has to be the signed-out one, and it says why.
 */
export async function confirmEmailChange(
  _previous: ActionResult<{ email: string; sessionsRevoked: number }> | undefined,
  form: FormData,
): Promise<ActionResult<{ email: string; sessionsRevoked: number }>> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }

  const token = field(form, 'token');
  if (token === undefined) return failure('That link is not valid.');

  try {
    const confirmed = await apiFetch<{ email: string; sessionsRevoked: number }>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: '/auth/email/confirm',
      body: { token },
    });
    await clearSession();
    return success(confirmed);
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      return failure('That address has since been registered by somebody else.', {
        code: 'conflict',
      });
    }
    return fromApi(error, 'That link is no longer valid.');
  }
}
