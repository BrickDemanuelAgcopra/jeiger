'use server';

/**
 * Second factors, passkeys and devices — `AUTH-3`, `AUTH-4`, feature map §1.
 *
 * ## The platform refuses to remove an account's last credential
 *
 * That rule lives in `apps/api` and is not restated here. What this app does is
 * render the refusal when it comes back, rather than trying to predict it —
 * a client that decided for itself which button to disable would be a second
 * implementation of a security rule, and the two would drift.
 *
 * ## Passkey enrolment is three steps and only two of them are here
 *
 * `POST /me/mfa/passkeys/options` answers a challenge, the **browser** turns it
 * into an attestation through WebAuthn, and `POST /me/mfa/passkeys` stores the
 * result. The middle step cannot be a Server Action: it needs an authenticator
 * attached to the device. So the options and the registration are actions, and
 * the component between them calls `navigator.credentials` — the same split
 * P28's `passkey-button.tsx` already uses for signing in.
 */

import { revalidatePath } from 'next/cache';
import type {
  MfaStatusResponse,
  PasskeyRegistrationOptionsResponse,
  PasskeySummary,
  RecoveryCodesResponse,
  TotpEnrolmentResponse,
} from '@jeiger/contracts';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';
import { failure, success, type ActionFailure, type ActionResult } from '@/actions/action-result';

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
    return failure('Please sign in to change your security settings.', { code: 'unauthenticated' });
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

function revalidateSecurity(): void {
  revalidatePath('/settings/security');
}

/* ----------------------------------------------------------------- devices */

/** `DELETE /auth/sessions/:id` — sign one device out. */
export async function revokeSession(
  _previous: ActionResult<{ revoked: number }> | undefined,
  form: FormData,
): Promise<ActionResult<{ revoked: number }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const sessionId = field(form, 'sessionId');
  if (sessionId === undefined) return failure('That device could not be signed out.');

  try {
    const result = await apiFetch<{ revoked: number }>({
      forward: await forwardedFromHeaders(),
      method: 'DELETE',
      path: `/auth/sessions/${encodeURIComponent(sessionId)}`,
      accessToken: guarded.token,
    });
    revalidateSecurity();
    return success(result);
  } catch (error) {
    return fromApi(error, 'That device could not be signed out.');
  }
}

/**
 * `POST /auth/sessions/revoke-all` — sign every other device out.
 *
 * Every *other*: the API keeps the caller's own session, which is what makes
 * this usable from the page that offers it. Signing yourself out as well is the
 * sign-out button, one row above.
 */
export async function revokeAllSessions(
  _previous: ActionResult<{ revoked: number }> | undefined,
  form: FormData,
): Promise<ActionResult<{ revoked: number }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  try {
    const result = await apiFetch<{ revoked: number }>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: '/auth/sessions/revoke-all',
      accessToken: guarded.token,
    });
    revalidateSecurity();
    return success(result);
  } catch (error) {
    return fromApi(error, 'Those devices could not be signed out.');
  }
}

/* --------------------------------------------------------------------- TOTP */

/**
 * `POST /me/mfa/totp` — begin enrolment.
 *
 * Answers the secret and its `otpauth://` URI **once**. Nothing here stores
 * either: the response goes to the page that renders the QR code and is gone
 * after `confirm`, because a secret kept anywhere a second time is a second
 * place it can leak from.
 */
export async function startTotpEnrolment(
  _previous: ActionResult<TotpEnrolmentResponse> | undefined,
  form: FormData,
): Promise<ActionResult<TotpEnrolmentResponse>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  try {
    return success(
      await apiFetch<TotpEnrolmentResponse>({
        forward: await forwardedFromHeaders(),
        method: 'POST',
        path: '/me/mfa/totp',
        accessToken: guarded.token,
      }),
    );
  } catch (error) {
    return fromApi(error, 'Two-factor authentication could not be set up.');
  }
}

/** `POST /me/mfa/totp/confirm` — prove the authenticator works, and switch it on. */
export async function confirmTotpEnrolment(
  _previous: ActionResult<RecoveryCodesResponse> | undefined,
  form: FormData,
): Promise<ActionResult<RecoveryCodesResponse>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const code = field(form, 'code');
  if (code === undefined) return failure('Enter the code from your authenticator app.');

  try {
    const codes = await apiFetch<RecoveryCodesResponse>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: '/me/mfa/totp/confirm',
      body: { code },
      accessToken: guarded.token,
    });
    revalidateSecurity();
    return success(codes);
  } catch (error) {
    return fromApi(error, 'That code is not right.');
  }
}

/** `POST /me/mfa/totp/remove` — switch it off, if another credential remains. */
export async function removeTotp(
  _previous: ActionResult<MfaStatusResponse> | undefined,
  form: FormData,
): Promise<ActionResult<MfaStatusResponse>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const code = field(form, 'code');

  try {
    const status = await apiFetch<MfaStatusResponse>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: '/me/mfa/totp/remove',
      body: code === undefined ? {} : { code },
      accessToken: guarded.token,
    });
    revalidateSecurity();
    return success(status);
  } catch (error) {
    return fromApi(error, 'Two-factor authentication could not be switched off.');
  }
}

/** `POST /me/mfa/recovery-codes` — a fresh set, invalidating the old one. */
export async function regenerateRecoveryCodes(
  _previous: ActionResult<RecoveryCodesResponse> | undefined,
  form: FormData,
): Promise<ActionResult<RecoveryCodesResponse>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  try {
    return success(
      await apiFetch<RecoveryCodesResponse>({
        forward: await forwardedFromHeaders(),
        method: 'POST',
        path: '/me/mfa/recovery-codes',
        accessToken: guarded.token,
      }),
    );
  } catch (error) {
    return fromApi(error, 'New recovery codes could not be created.');
  }
}

/* ----------------------------------------------------------------- passkeys */

/**
 * `POST /me/mfa/passkeys/options` — the challenge the authenticator signs.
 *
 * `challengeId` comes back beside the options and has to travel with the
 * attestation: the server stores the challenge against that id rather than
 * trusting the one echoed inside the credential, so a registration that named
 * its own challenge would be one the server never issued.
 */
export async function passkeyRegistrationOptions(
  _previous: ActionResult<PasskeyRegistrationOptionsResponse> | undefined,
  form: FormData,
): Promise<ActionResult<PasskeyRegistrationOptionsResponse>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  try {
    return success(
      await apiFetch<PasskeyRegistrationOptionsResponse>({
        forward: await forwardedFromHeaders(),
        method: 'POST',
        path: '/me/mfa/passkeys/options',
        accessToken: guarded.token,
      }),
    );
  } catch (error) {
    return fromApi(error, 'A passkey could not be set up.');
  }
}

/**
 * `POST /me/mfa/passkeys` — store what the authenticator produced.
 *
 * The body is the browser's `RegistrationResponseJSON` **flattened**, with
 * `challengeId` and an optional `label` alongside — not nested under a
 * `credential` key. That is the DTO's own shape, and the global
 * `ValidationPipe` runs `forbidNonWhitelisted`, so a wrapper object would be a
 * 400 rather than something the server unwraps.
 */
export async function registerPasskey(
  _previous: ActionResult<PasskeySummary> | undefined,
  form: FormData,
): Promise<ActionResult<PasskeySummary>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const raw = form.get('credential');
  const challengeId = field(form, 'challengeId');
  const label = field(form, 'label');
  if (typeof raw !== 'string' || challengeId === undefined) {
    return failure('That passkey could not be saved.');
  }

  let credential: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return failure('That passkey could not be saved.', { code: 'validation_failed' });
    }
    credential = parsed as Record<string, unknown>;
  } catch {
    return failure('That passkey could not be saved.', { code: 'validation_failed' });
  }

  try {
    const passkey = await apiFetch<PasskeySummary>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: '/me/mfa/passkeys',
      body: { ...credential, challengeId, ...(label === undefined ? {} : { label }) },
      accessToken: guarded.token,
    });
    revalidateSecurity();
    return success(passkey);
  } catch (error) {
    return fromApi(error, 'That passkey could not be saved.');
  }
}

/** `DELETE /me/mfa/passkeys/:id` — remove one, unless it is the last credential. */
export async function removePasskey(
  _previous: ActionResult<{ removed: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ removed: true }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const passkeyId = field(form, 'passkeyId');
  if (passkeyId === undefined) return failure('That passkey could not be removed.');

  try {
    await apiFetch({
      forward: await forwardedFromHeaders(),
      method: 'DELETE',
      path: `/me/mfa/passkeys/${encodeURIComponent(passkeyId)}`,
      accessToken: guarded.token,
    });
    revalidateSecurity();
    return success({ removed: true });
  } catch (error) {
    // A 409 is the last-credential rule, and the API's message explains it.
    return fromApi(error, 'That passkey could not be removed.');
  }
}
