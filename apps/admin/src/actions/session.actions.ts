'use server';

/**
 * Signing in to and out of the console, and ending an impersonation.
 *
 * ## Sign-in is two steps, because 2FA is not a screen a client can skip
 *
 * `POST /auth/login` answers **either** a session **or**
 * `{ mfaRequired: true, mfaToken, methods }` — never both, and the challenge
 * carries no tokens at all. So {@link signInAction} *returns* only the
 * challenge and the form renders the code field from it; {@link verifyMfaAction}
 * finishes at `POST /auth/mfa/verify`.
 *
 * Neither action returns a token. `writeSession` puts them straight into
 * `HttpOnly` cookies, and a completed sign-in leaves by a redirect rather than
 * by a value — so there is no success shape that could carry one.
 *
 * ## The `mfaToken` does go to the browser, and that is correct
 *
 * It is an opaque, single-use, short-lived handle to a *pending* login held
 * server-side. Presenting it without a valid factor produces another refusal
 * and it dies on first use either way, so it grants nothing — unlike an access
 * token, which is why one is in the form's state and the other never is.
 *
 * ## The redirect happens in the action, not in the form
 *
 * A first draft returned the landing path and let the client `router.replace`
 * it. That produced a **blank page**: `/login` is in the `(auth)` group and `/`
 * is in `(admin)`, and a client-side transition between two route groups at the
 * same level left the old tree hidden and the new one empty — a failure with no
 * error anywhere, caught by `e2e/csp.spec.ts`.
 *
 * `redirect()` from the action is the shape Next intends for exactly this: it
 * throws a control-flow signal Next catches and turns into a server navigation,
 * so the new layout runs its gate from scratch. It is called **outside** the
 * `try`, because catching that signal would swallow the navigation and leave
 * the operator on a form whose submit appeared to do nothing.
 *
 * ## Sign-out always ends at signed out
 *
 * `POST /auth/logout` is idempotent — an unknown token answers 200 with
 * `revoked: 0` — and the cookies are cleared whether or not it succeeded. "Log
 * me out" that failed because the API was unreachable must not leave a session
 * cookie in the browser.
 */

import { redirect } from 'next/navigation';
import {
  LoginRequestSchema,
  MfaVerifyRequestSchema,
  type MfaChallengeResponse,
} from '@jeiger/contracts';
import { z } from 'zod';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { AFTER_SIGN_IN, safeReturnTo, SIGN_IN_PATH } from '@/lib/routes';
import { ApiError, apiFetch, CREDENTIAL_TIMEOUT_MS } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import {
  accessToken,
  clearSession,
  refreshToken,
  restoreOperatorSession,
  writeSession,
  type ApiSession,
} from '@/lib/server/session';

/**
 * What the sign-in form gets back.
 *
 * Only the challenge: a completed sign-in redirects rather than returning, so
 * there is no success shape for the form to render. See the header.
 */
export interface SignInOutcome {
  readonly challenge: MfaChallengeResponse;
  /** Carried so the code step can land where the password step was headed. */
  readonly next: string;
}

/**
 * Step one: address and password.
 *
 * The timeout is the credential one. Argon2id is deliberately expensive — that
 * is the security control — and the default ten seconds aborted a real
 * registration in P28 while the API completed it, which is the worst available
 * failure: the work happened and the browser was told it did not.
 */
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
      timeoutMs: CREDENTIAL_TIMEOUT_MS,
    });

    // The only thing this action ever *returns*: a login that stopped one step
    // short. Everything else either fails or leaves by the redirect below.
    if ('mfaRequired' in result) return success({ challenge: result, next });

    await writeSession(result);
  } catch (error) {
    return authFailure(error);
  }

  // Outside the `try`: `redirect` throws a signal Next catches, and a `catch`
  // around it would swallow the navigation. Its return type is `never`, which
  // is what satisfies this function's signature.
  redirect(next);
}

const MfaFormSchema = MfaVerifyRequestSchema.extend({
  // The form carries it so the operator lands where they were headed, exactly
  // as the password step does.
  next: z.string().optional(),
});

/** Step two: the authenticator or recovery code. */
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

  // See `signInAction`: outside the `try`, for the same reason.
  redirect(safeReturnTo(parsed.data.next));
}

/**
 * Sign out, then leave.
 *
 * `redirect` throws a control-flow signal Next catches, so it is called outside
 * the `try` — swallowing it in a `catch` would leave the operator on a page
 * whose session has just been destroyed.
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
      // Idempotent by design, and the cookies go regardless — see the header.
    }
  }

  await clearSession();
  redirect(SIGN_IN_PATH);
}

/**
 * End an impersonation and put the operator back (`AUTH-7`).
 *
 * `DELETE /me/impersonation` is deliberately outside `@AdminOnly()`: the caller
 * holds a principal for the *subject*, so the guard that makes impersonation
 * safe would refuse the only route out of it. The token this sends is the
 * impersonation's own, which is what authorises the stop — the `imp` claim on
 * it names the operator, and no other session can produce one.
 *
 * The refresh that follows uses the operator's own cookie, which
 * `adoptImpersonation` never touched.
 */
export async function endImpersonationAction(form: FormData): Promise<void> {
  const csrf = await checkCsrf(form);
  if (csrf !== undefined) redirect(SIGN_IN_PATH);

  const token = await accessToken();
  if (token !== undefined) {
    try {
      await apiFetch({
        method: 'DELETE',
        path: '/me/impersonation',
        accessToken: token,
        forward: await forwardedFromHeaders(),
      });
    } catch {
      /*
       * A 404 here means this session was not an impersonation, which is the
       * state the operator wanted to be in anyway. Anything else is an API that
       * did not answer — and the restore below is still the right next move,
       * because the impersonated token is bounded by
       * `security.impersonation_ttl_minutes` regardless.
       */
    }
  }

  const restored = await restoreOperatorSession(async (refresh) =>
    apiFetch<ApiSession>({
      method: 'POST',
      path: '/auth/refresh',
      body: { refreshToken: refresh },
      forward: await forwardedFromHeaders(),
    }),
  );

  if (!restored) {
    await clearSession();
    redirect(SIGN_IN_PATH);
  }

  redirect(AFTER_SIGN_IN);
}

/** Both CSRF gates, or the failure to return. `undefined` means it passed. */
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

/**
 * A sign-in refusal, as copy.
 *
 * The API's own message is used for everything it described, because it is
 * already careful: a wrong password and an unknown address answer identically
 * and take comparable time, and restating either here would risk undoing that.
 */
function authFailure(error: unknown): ActionResult<never> {
  if (error instanceof ApiError) {
    return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
  }
  return failure('Sign-in could not be completed. Please try again.');
}

function asString(value: FormDataEntryValue | null): string | undefined {
  return typeof value === 'string' ? value : undefined;
}
