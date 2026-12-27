'use server';

/**
 * The authentication Server Actions (`AUTH-1`, `AUTH-2`, `AUTH-3`, `AUTH-5`).
 *
 * Every one of them follows the same four steps, in this order, and the order
 * is the point:
 *
 * 1. **CSRF.** `assertSameOrigin` then `assertCsrf` — before anything is
 *    parsed, because a request that should not have been made is not worth
 *    validating.
 * 2. **Schema.** The zod schema from `@jeiger/contracts` — the *same* one the
 *    API validates against, so a rejection here and a rejection there mean the
 *    same thing and produce the same `fieldErrors`.
 * 3. **Auth check inside the action.** CLAUDE.md: "mutations via Server Actions
 *    with zod input validation and an auth check inside the action". A Server
 *    Action is a public POST endpoint — the fact that its only caller is a form
 *    on a protected page protects nothing.
 * 4. **The API call**, whose answer is the authority.
 *
 * ## These are the no-JavaScript path
 *
 * Each of these is wired to a `<form action={…}>`, so the auth pages work with
 * scripting disabled — which matters for `AUTH-3`'s password reset in
 * particular, because it is often opened from a mail client's restricted
 * browser. The BFF routes in `app/api/auth/*` exist for the flows that cannot
 * be a form post: the MFA step, the passkey ceremony and the e2e suite.
 *
 * ## Redirects are thrown, so they come last
 *
 * `redirect()` works by throwing, which means anything after it does not run
 * and a `try` around it would swallow it. Every action here calls it outside
 * the `try`, on the success path only.
 */

import { redirect } from 'next/navigation';
import {
  DISPLAY_NAME_REVEALS_PASSWORD_MESSAGE,
  displayNameRevealsPassword,
  ConfirmEmailCodeRequestSchema,
  ForgotPasswordRequestSchema,
  LoginRequestSchema,
  OtpCodeSchema,
  PhoneOtpResendRequestSchema,
  PhoneOtpStartRequestSchema,
  RegisterByPhoneRequestSchema,
  RegisterRequestSchema,
  ResendVerificationRequestSchema,
  ResetPasswordRequestSchema,
  VerifyEmailCodeRequestSchema,
  VerifyEmailRequestSchema,
  type MfaChallengeResponse,
  type OtpChallengeResponse,
} from '@jeiger/contracts';
import { LoginResultSchema, MfaVerifyRequestSchema } from '@jeiger/contracts';

import { ApiError, apiFetch, CREDENTIAL_TIMEOUT_MS } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CsrfError } from '@/lib/server/csrf';
import { accessToken, clearSession, writeSession, type Viewer } from '@/lib/server/session';
import { CSRF_FIELD } from '@/lib/server/csrf';
import { AFTER_SIGN_IN, AFTER_VERIFY, safeReturnTo } from '@/lib/routes';
import {
  failure,
  fromZod,
  success,
  type ActionFailure,
  type ActionResult,
} from '@/actions/action-result';

/* ------------------------------------------------------------------ helpers */

/**
 * Steps 1 and 3, shared.
 *
 * Returns a failure rather than throwing so the caller can return it directly —
 * a thrown `CsrfError` in a Server Action reaches the browser as a generic
 * error with no message, which tells the user nothing about reloading the page.
 */
async function guard(form: FormData): Promise<ActionFailure | null> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
    return null;
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }
}

/** An `ApiError` as an action failure, preserving the code and the field paths. */
function fromApi(error: unknown, fallbackMessage: string): ActionFailure {
  if (error instanceof ApiError) {
    return failure(error.envelope.message || fallbackMessage, {
      fieldErrors: error.fieldErrors,
      code: error.code,
    });
  }
  return failure(fallbackMessage);
}

/**
 * A display name that contains the password is refused beside the name box before
 * any request (owner 2026-11-21: a suggested password landed in the name on prod).
 * The API refuses it too.
 */
function nameRevealsPassword(
  displayName: string | undefined,
  password: string,
): ActionFailure | null {
  if (!displayNameRevealsPassword(displayName, password)) return null;
  return failure(DISPLAY_NAME_REVEALS_PASSWORD_MESSAGE, {
    fieldErrors: [
      {
        path: 'displayName',
        code: 'display_name_is_password',
        message: DISPLAY_NAME_REVEALS_PASSWORD_MESSAGE,
      },
    ],
    code: 'validation_failed',
  });
}

/** Read a form field as a string, or `undefined` when it is absent or empty. */
function field(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  return value.trim();
}

/* -------------------------------------------------------------------- login */

export interface LoginOutcome {
  /** Present when the account holds a second factor. No session exists yet. */
  readonly challenge?: MfaChallengeResponse;
  readonly user?: Viewer;
}

/**
 * Password sign-in (`AUTH-2`).
 *
 * Answers **either** a session **or** a challenge, mirroring the API's own
 * union. A challenge sets no cookies, which is what makes 2FA unskippable: a
 * client that ignored it would have no session rather than a usable one.
 */
export async function loginAction(
  _previous: ActionResult<LoginOutcome> | undefined,
  form: FormData,
): Promise<ActionResult<LoginOutcome>> {
  const blocked = await guard(form);
  if (blocked !== null) return blocked;

  const parsed = LoginRequestSchema.safeParse({
    email: field(form, 'email'),
    password: form.get('password'),
    device: { platform: 'web' as const },
  });
  if (!parsed.success) return fromZod(parsed.error, 'Check the fields below.');

  let result;
  try {
    result = LoginResultSchema.parse(
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        method: 'POST',
        path: '/auth/login',
        body: parsed.data,
        timeoutMs: CREDENTIAL_TIMEOUT_MS,
      }),
    );
  } catch (error) {
    return fromApi(error, 'That email address or password is not right.');
  }

  if ('mfaRequired' in result) return success({ challenge: result });

  const user = await writeSession(result);
  // Outside the `try`: `redirect` throws by design.
  redirect(safeReturnTo(field(form, 'next')));
  // Unreachable, and present so the function's type is honest rather than
  // relying on `redirect`'s `never`.
  return success({ user });
}

/* ----------------------------------------------------------------- register */

/** Email registration (`AUTH-1`). */
export async function registerAction(
  _previous: ActionResult<{ user: Viewer }> | undefined,
  form: FormData,
): Promise<ActionResult<{ user: Viewer }>> {
  const blocked = await guard(form);
  if (blocked !== null) return blocked;

  const parsed = RegisterRequestSchema.safeParse({
    email: field(form, 'email'),
    password: form.get('password'),
    ...(field(form, 'displayName') === undefined
      ? {}
      : { displayName: field(form, 'displayName') }),
    device: { platform: 'web' as const },
  });
  if (!parsed.success) return fromZod(parsed.error, 'Check the fields below.');
  const revealed = nameRevealsPassword(parsed.data.displayName, parsed.data.password);
  if (revealed !== null) return revealed;

  try {
    const session = await apiFetch<Parameters<typeof writeSession>[0]>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: '/auth/register',
      timeoutMs: CREDENTIAL_TIMEOUT_MS,
      body: {
        ...parsed.data,
        // The CAPTCHA token rides alongside rather than inside the schema: the
        // API's DTO takes it and `RegisterRequestSchema` is `.strict()`, so it
        // cannot be added above without changing a shared contract for one
        // caller's convenience.
        ...(field(form, 'captchaToken') === undefined
          ? {}
          : { captchaToken: field(form, 'captchaToken') }),
      },
    });
    await writeSession(session);
  } catch (error) {
    return fromApi(error, 'That account could not be created.');
  }

  // TASK-132 · the page the visitor registered from, validated again here
  // (a hand-built form can post anything), carried to `/verify-email`.
  const next = safeReturnTo(field(form, 'next'));
  redirect(
    next === AFTER_SIGN_IN ? '/verify-email' : `/verify-email?next=${encodeURIComponent(next)}`,
  );
}

/* ------------------------------------------------------------- phone / OTP */

/** Send a one-time code to a number (`AUTH-1`, `AUTH-2`). */
export async function startPhoneOtpAction(
  _previous: ActionResult<OtpChallengeResponse> | undefined,
  form: FormData,
): Promise<ActionResult<OtpChallengeResponse>> {
  const blocked = await guard(form);
  if (blocked !== null) return blocked;

  const parsed = PhoneOtpStartRequestSchema.safeParse({
    phone: field(form, 'phone'),
    ...(field(form, 'captchaToken') === undefined
      ? {}
      : { captchaToken: field(form, 'captchaToken') }),
    device: { platform: 'web' as const },
  });
  if (!parsed.success) return fromZod(parsed.error, 'Check the number and try again.');

  try {
    return success(
      await apiFetch<OtpChallengeResponse>({
        forward: await forwardedFromHeaders(),
        method: 'POST',
        path: '/auth/phone/start',
        body: parsed.data,
      }),
    );
  } catch (error) {
    return fromApi(error, 'That code could not be sent.');
  }
}

/** Ask for another code. Bounded by `resendsRemaining` on the API side. */
export async function resendPhoneOtpAction(
  _previous: ActionResult<OtpChallengeResponse> | undefined,
  form: FormData,
): Promise<ActionResult<OtpChallengeResponse>> {
  const blocked = await guard(form);
  if (blocked !== null) return blocked;

  const parsed = PhoneOtpResendRequestSchema.safeParse({
    challengeId: field(form, 'challengeId'),
    // `voice` is `AUTH-2`'s fallback and only ever on a deliberate press.
    channel: field(form, 'channel') ?? 'sms',
    // `otp_resend` is in `security.captcha_required_on` by default (`AUTH-4`).
    ...(field(form, 'captchaToken') === undefined
      ? {}
      : { captchaToken: field(form, 'captchaToken') }),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That code could not be re-sent.');

  try {
    return success(
      await apiFetch<OtpChallengeResponse>({
        forward: await forwardedFromHeaders(),
        method: 'POST',
        path: '/auth/phone/resend',
        body: parsed.data,
      }),
    );
  } catch (error) {
    return fromApi(error, 'That code could not be re-sent.');
  }
}

/**
 * Finish a phone registration (`AUTH-1`).
 *
 * A password is still required — `RegisterByPhoneRequestSchema` says so and
 * explains why: phone is an alternative *identifier*, not an alternative to
 * holding a credential, or the account belongs to whoever holds the SIM.
 */
export async function registerByPhoneAction(
  _previous: ActionResult<{ user: Viewer }> | undefined,
  form: FormData,
): Promise<ActionResult<{ user: Viewer }>> {
  const blocked = await guard(form);
  if (blocked !== null) return blocked;

  const parsed = RegisterByPhoneRequestSchema.safeParse({
    challengeId: field(form, 'challengeId'),
    code: field(form, 'code'),
    password: form.get('password'),
    ...(field(form, 'displayName') === undefined
      ? {}
      : { displayName: field(form, 'displayName') }),
    device: { platform: 'web' as const },
  });
  if (!parsed.success) return fromZod(parsed.error, 'Check the code and try again.');
  const revealed = nameRevealsPassword(parsed.data.displayName, parsed.data.password);
  if (revealed !== null) return revealed;

  try {
    await writeSession(
      await apiFetch<Parameters<typeof writeSession>[0]>({
        forward: await forwardedFromHeaders(),
        method: 'POST',
        path: '/auth/register/phone',
        body: parsed.data,
        timeoutMs: CREDENTIAL_TIMEOUT_MS,
      }),
    );
  } catch (error) {
    return fromApi(error, 'That account could not be created.');
  }

  redirect(AFTER_SIGN_IN);
}

/* ------------------------------------------------------------ verify email */

/**
 * A refused code or resend, as its machine reason (`invalid`, `expired`,
 * `attempts_exhausted`, `cooldown`) so the page words it in its own language,
 * with the wait when there is one.
 */
function fromCodeRefusal(error: unknown, fallbackMessage: string): ActionFailure {
  if (!(error instanceof ApiError) || error.denyReason === undefined) {
    return fromApi(error, fallbackMessage);
  }
  const wait = error.envelope.details?.['retryAfterSeconds'];
  return failure(error.envelope.message, {
    code: error.denyReason,
    ...(typeof wait === 'number' ? { details: { retryAfterSeconds: String(wait) } } : {}),
  });
}

/**
 * Confirm the signed-in account's address with the emailed code (`AUTH-3`,
 * TASK-306), then straight on: to the page they registered from, or to their
 * profile.
 */
export async function confirmMyEmailAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const blocked = await guard(form);
  if (blocked !== null) return blocked;

  const token = await accessToken();
  if (token === undefined) {
    return failure('Sign in again to confirm your email.', { code: 'unauthenticated' });
  }

  const parsed = ConfirmEmailCodeRequestSchema.safeParse({ code: field(form, 'code') });
  if (!parsed.success) return failure('That code is not correct.', { code: 'invalid' });

  try {
    await apiFetch({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: '/me/account/email/verification/confirm',
      accessToken: token,
      body: parsed.data,
    });
  } catch (error) {
    return fromCodeRefusal(error, 'That code could not be checked.');
  }

  const next = safeReturnTo(field(form, 'next'));
  redirect(next === AFTER_SIGN_IN ? AFTER_VERIFY : next);
}

/** The same for somebody signed out, who then signs in. Never says why a code failed. */
export async function confirmEmailSignedOutAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const blocked = await guard(form);
  if (blocked !== null) return blocked;

  const parsed = VerifyEmailCodeRequestSchema.safeParse({
    email: field(form, 'email'),
    code: field(form, 'code'),
  });
  if (!parsed.success) return failure('That code is not correct.', { code: 'invalid' });

  try {
    await apiFetch({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: '/auth/verify-email/code',
      body: parsed.data,
    });
  } catch (error) {
    return fromCodeRefusal(error, 'That code could not be checked.');
  }

  redirect('/login?verified=1');
}

/**
 * Consume a verification link (`AUTH-3`), for mail sent before codes replaced
 * links (TASK-306). Single-use; 410 for a spent token.
 */
export async function verifyEmailAction(token: string): Promise<ActionResult<null>> {
  // No CSRF gate: this is called from a page load with a token from a link, not
  // from a form, and the token itself is the single-use credential. A CSRF
  // check would demand a cookie the mail client's browser has never had.
  const parsed = VerifyEmailRequestSchema.safeParse({ token });
  if (!parsed.success) return failure('That link is no longer valid.', { code: 'not_found' });

  try {
    await apiFetch({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: '/auth/verify-email',
      body: parsed.data,
    });
    return success(null);
  } catch (error) {
    return fromApi(error, 'That link is no longer valid.');
  }
}

/** Send the verification email again. Always 202 — see the contract's own note. */
export async function resendVerificationAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const blocked = await guard(form);
  if (blocked !== null) return blocked;

  const parsed = ResendVerificationRequestSchema.safeParse({ email: field(form, 'email') });
  if (!parsed.success) return fromZod(parsed.error, 'Check the address and try again.');

  try {
    await apiFetch({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: '/auth/verify-email/resend',
      body: parsed.data,
    });
    return success(null);
  } catch (error) {
    return fromApi(error, 'That could not be sent.');
  }
}

/**
 * Send the verification email again to the signed-in account's own address
 * (`AUTH-3`, TASK-265). Registering signs the visitor in, so the page right
 * after it must not ask for the address they have just typed: this resends
 * through `POST /me/account/email/verification`, which knows it. Asked too soon,
 * it is refused with how long to wait.
 */
export async function resendMyVerificationAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const blocked = await guard(form);
  if (blocked !== null) return blocked;

  const token = await accessToken();
  if (token === undefined) {
    return failure('Sign in again to get a new code.', { code: 'unauthenticated' });
  }

  try {
    await apiFetch({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: '/me/account/email/verification',
      accessToken: token,
    });
    return success(null);
  } catch (error) {
    return fromCodeRefusal(error, 'That could not be sent.');
  }
}

/* ---------------------------------------------------------------- password */

/**
 * Request a reset link (`AUTH-3`).
 *
 * Always answers success, whatever the API said, because
 * `AcknowledgementResponseSchema`'s own note is the rule: a 404 for an unknown
 * address turns this into an account-existence oracle, "which on a dating
 * platform is a disclosure in its own right". The one exception is a throttle,
 * which is reported so somebody hammering the form learns to stop.
 */
export async function forgotPasswordAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const blocked = await guard(form);
  if (blocked !== null) return blocked;

  const parsed = ForgotPasswordRequestSchema.safeParse({ email: field(form, 'email') });
  if (!parsed.success) return fromZod(parsed.error, 'Check the address and try again.');

  try {
    await apiFetch({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: '/auth/password/forgot',
      body: parsed.data,
    });
  } catch (error) {
    if (error instanceof ApiError && error.code === 'rate_limited') {
      return fromApi(error, 'Too many attempts. Please wait a moment.');
    }
    // Everything else is swallowed — see the header.
  }

  return success(null);
}

/** Set a new password from a reset link (`AUTH-3`). */
export async function resetPasswordAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const blocked = await guard(form);
  if (blocked !== null) return blocked;

  const parsed = ResetPasswordRequestSchema.safeParse({
    token: field(form, 'token'),
    password: form.get('password'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'Check the password and try again.');

  try {
    await apiFetch({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: '/auth/password/reset',
      body: parsed.data,
      timeoutMs: CREDENTIAL_TIMEOUT_MS,
    });
  } catch (error) {
    return fromApi(error, 'That reset link has expired.');
  }

  /*
   * Every other session is revoked by the API on a password change, and this
   * browser has no session yet — so clearing is defensive rather than
   * necessary. It costs nothing and means a half-signed-in state cannot survive
   * a reset.
   */
  await clearSession();
  redirect('/login?reset=1');
}

/* --------------------------------------------------------------------- MFA */

/** Answer a TOTP or recovery-code challenge (`AUTH-5`). */
export async function verifyMfaAction(
  _previous: ActionResult<{ user: Viewer }> | undefined,
  form: FormData,
): Promise<ActionResult<{ user: Viewer }>> {
  const blocked = await guard(form);
  if (blocked !== null) return blocked;

  const parsed = MfaVerifyRequestSchema.safeParse({
    mfaToken: field(form, 'mfaToken'),
    method: field(form, 'method') ?? 'totp',
    code: field(form, 'code'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'Check the code and try again.');

  try {
    await writeSession(
      await apiFetch<Parameters<typeof writeSession>[0]>({
        forward: await forwardedFromHeaders(),
        method: 'POST',
        path: '/auth/mfa/verify',
        body: parsed.data,
        timeoutMs: CREDENTIAL_TIMEOUT_MS,
      }),
    );
  } catch (error) {
    return fromApi(error, 'That code is not right.');
  }

  redirect(safeReturnTo(field(form, 'next')));
}

/** Re-exported so a form can render the hidden field without importing the guard. */
export async function csrfFieldName(): Promise<string> {
  return CSRF_FIELD;
}

/** Kept for the OTP form, which validates the code before spending an attempt. */
export async function isValidOtpCode(code: string): Promise<boolean> {
  return OtpCodeSchema.safeParse(code).success;
}
