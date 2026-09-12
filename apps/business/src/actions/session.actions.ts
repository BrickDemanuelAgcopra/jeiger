'use server';

/**
 * Sign in, the second factor, and sign out.
 *
 * ## `AUTH-4`'s "optional or enforced for business accounts" is the API's
 *
 * `POST /auth/login` answers a session **or** a challenge, never both, so 2FA
 * is not a screen a client can skip: there is no token to hold if the account
 * needs a factor. `auth.business_2fa` decides whether a business account is
 * *asked* to enrol, and that decision is made at the API where it belongs —
 * nothing here branches on a policy, which is the same rule CLAUDE.md states
 * for plans and regions.
 *
 * ## `redirect()` is outside every `try`
 *
 * It throws a signal Next catches, and a `catch` around it would swallow the
 * navigation and report "sign-in could not be completed" for a sign-in that
 * worked. Its return type is `never`, which is what satisfies the signature of
 * a function that otherwise returns an `ActionResult`.
 */

import { redirect } from 'next/navigation';
import {
  LoginRequestSchema,
  MfaVerifyRequestSchema,
  type MfaChallengeResponse,
} from '@jeiger/contracts';
import { z } from 'zod';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { safeReturnTo, SIGN_IN_PATH } from '@/lib/routes';
import { ApiError, apiFetch, CREDENTIAL_TIMEOUT_MS } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { clearSession, refreshToken, writeSession, type ApiSession } from '@/lib/server/session';

export interface SignInOutcome {
  readonly challenge: MfaChallengeResponse;
  /** Carried so the code step lands where the password step was headed. */
  readonly next: string;
}

export async function signInAction(
  _previous: ActionResult<SignInOutcome> | undefined,
  form: FormData,
): Promise<ActionResult<SignInOutcome>> {
  const csrf = await checkCsrf(form);
  if (csrf !== undefined) return csrf;

  const parsed = LoginRequestSchema.safeParse({
    email: String(form.get('email') ?? '').trim(),
    password: String(form.get('password') ?? ''),
  });
  if (!parsed.success) return fromZod(parsed.error, 'Check the address and password.');

  const next = safeReturnTo(asString(form.get('next')));

  try {
    const result = await apiFetch<ApiSession | MfaChallengeResponse>({
      method: 'POST',
      path: '/auth/login',
      body: parsed.data,
      forward: await forwardedFromHeaders(),
      // Argon2id is deliberately expensive; the default ten seconds aborts it
      // on a loaded machine and the failure looks like bad credentials.
      timeoutMs: CREDENTIAL_TIMEOUT_MS,
    });

    // The only thing this action ever *returns*: a login that stopped one step
    // short. Everything else either fails or leaves by the redirect below.
    if ('mfaRequired' in result) return success({ challenge: result, next });

    await writeSession(result);
  } catch (error) {
    return authFailure(error);
  }

  redirect(next);
}

const MfaFormSchema = MfaVerifyRequestSchema.extend({
  next: z.string().optional(),
});

export async function verifyMfaAction(
  _previous: ActionResult<SignInOutcome> | undefined,
  form: FormData,
): Promise<ActionResult<SignInOutcome>> {
  const csrf = await checkCsrf(form);
  if (csrf !== undefined) return csrf;

  const parsed = MfaFormSchema.safeParse({
    mfaToken: String(form.get('mfaToken') ?? ''),
    method: form.get('method'),
    code: String(form.get('code') ?? '').trim(),
    next: asString(form.get('next')),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That code could not be read.');

  try {
    const session = await apiFetch<ApiSession>({
      method: 'POST',
      path: '/auth/mfa/verify',
      body: {
        mfaToken: parsed.data.mfaToken,
        method: parsed.data.method,
        code: parsed.data.code,
      },
      forward: await forwardedFromHeaders(),
      timeoutMs: CREDENTIAL_TIMEOUT_MS,
    });

    await writeSession(session);
  } catch (error) {
    return authFailure(error);
  }

  redirect(safeReturnTo(parsed.data.next));
}

/**
 * Sign out.
 *
 * The cookies are cleared **whatever the API says**, including when the call
 * fails: "log me out" must always end at logged out, and a refresh token left
 * in a browser because a network blip is the wrong way round. The API call
 * revokes the token family server-side and is idempotent.
 */
export async function signOutAction(form: FormData): Promise<void> {
  const csrf = await checkCsrf(form);
  if (csrf !== undefined) redirect(SIGN_IN_PATH);

  const token = await refreshToken();
  if (token !== undefined) {
    try {
      await apiFetch({
        method: 'POST',
        path: '/auth/logout',
        body: { refreshToken: token },
        forward: await forwardedFromHeaders(),
      });
    } catch {
      // Idempotent by design, and the cookies go regardless — see above.
    }
  }

  await clearSession();
  redirect(SIGN_IN_PATH);
}

async function checkCsrf(form: FormData): Promise<ActionResult<never> | undefined> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
    return undefined;
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }
}

function authFailure(error: unknown): ActionResult<never> {
  if (error instanceof ApiError) {
    return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
  }
  return failure('Sign-in could not be completed. Please try again.');
}

function asString(value: FormDataEntryValue | null): string | undefined {
  return typeof value === 'string' ? value : undefined;
}
