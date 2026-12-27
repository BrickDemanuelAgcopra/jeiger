/**
 * Sign-in, sign-up, one-time codes, second factors and the account
 * (`AUTH-1`, `AUTH-2`, `AUTH-4`, `AUTH-5`, `AUTH-6`, `AUTH-8`).
 *
 * ## `POST /auth/login` answers with a session **or** a challenge
 *
 * `LoginResultSchema` is a union of the two, discriminated on `mfaRequired`,
 * and `mfa.ts`'s own header says why it is shaped that way: *"a login that
 * needs a second factor answers a challenge and no tokens"*, so 2FA is not a
 * screen a client can skip. This module returns the union unchanged and the
 * screen branches on it — flattening the two into "tokens, maybe undefined"
 * would be exactly the shape that makes skipping possible.
 *
 * ## The credential routes are `@Public()` and carry no bearer token
 *
 * They are the routes that *establish* a session. `apiCredential` sends no
 * `Authorization` header and does not retry a 401, because a 401 from a login
 * is a wrong password and refreshing would not help.
 *
 * ## Nothing here stores anything
 *
 * A successful sign-in returns tokens; `session-store.ts` is what writes them
 * to the keychain, and the screen calls `adoptSession`. Keeping the two apart is
 * what makes the MFA flow expressible: the challenge response is a successful
 * HTTP call that must *not* produce a session.
 */

import {
  AccountDeletionResponseSchema,
  AcknowledgementResponseSchema,
  DataRequestSchema,
  EmailVerificationStatusSchema,
  LoginResultSchema,
  MfaVerifyRequestSchema,
  OAUTH_PROVIDERS,
  OauthStartResponseSchema,
  OtpChallengeResponseSchema,
  RegisterRequestSchema,
  SessionListResponseSchema,
  type AccountDeletionResponse,
  type AcknowledgementResponse,
  type DataRequest,
  type EmailVerificationStatus,
  type LoginResult,
  type MfaVerifyRequest,
  type OauthCallbackRequest,
  type OauthProvider,
  type OauthStartResponse,
  type OtpChallengeResponse,
  type RegisterRequest,
  type SessionListResponse,
} from '@jeiger/contracts';
import { z } from 'zod';

import { api, apiCredential, apiCredentialVoid, apiVoid } from './client';
import { listOf } from './shapes';

/* ------------------------------------------------------------------ email */

/** `POST /auth/register` — `AUTH-1`'s email path. */
export async function register(input: RegisterRequest): Promise<LoginResult> {
  const body = RegisterRequestSchema.parse(input);
  return apiCredential({ method: 'POST', path: '/auth/register', body }, LoginResultSchema);
}

/**
 * `POST /auth/login`.
 *
 * Returns the union: a session, or an MFA challenge. The caller must handle
 * both — see the header.
 */
export async function login(input: {
  readonly email: string;
  readonly password: string;
}): Promise<LoginResult> {
  return apiCredential({ method: 'POST', path: '/auth/login', body: input }, LoginResultSchema);
}

/**
 * `POST /auth/logout` — revoke the refresh-token family server-side.
 *
 * Separate from `forgetSession()`, and the order matters: the local clear must
 * happen whether or not this succeeds, because signing out must work offline.
 * The screen calls this first and clears regardless.
 */
export async function logout(refreshToken: string): Promise<void> {
  await apiCredentialVoid({ method: 'POST', path: '/auth/logout', body: { refreshToken } });
}

export async function forgotPassword(email: string): Promise<AcknowledgementResponse> {
  return apiCredential(
    { method: 'POST', path: '/auth/password/forgot', body: { email } },
    AcknowledgementResponseSchema.loose(),
  );
}

export async function resetPassword(input: {
  readonly token: string;
  readonly password: string;
}): Promise<AcknowledgementResponse> {
  return apiCredential(
    { method: 'POST', path: '/auth/password/reset', body: input },
    AcknowledgementResponseSchema.loose(),
  );
}

/** Whether the signed-in account's address is confirmed (`AUTH-3`, TASK-306). */
export async function emailVerification(): Promise<EmailVerificationStatus> {
  return api({ path: '/me/account/email/verification' }, EmailVerificationStatusSchema.loose());
}

/** The code from the email. Refused with a reason the server words. */
export async function confirmEmail(code: string): Promise<EmailVerificationStatus> {
  return api(
    { method: 'POST', path: '/me/account/email/verification/confirm', body: { code } },
    EmailVerificationStatusSchema.loose(),
  );
}

/** A new code. 429 when the last one was sent moments ago. */
export async function resendEmailCode(): Promise<AcknowledgementResponse> {
  return api(
    { method: 'POST', path: '/me/account/email/verification' },
    AcknowledgementResponseSchema.loose(),
  );
}

/* ------------------------------------------------------------------ phone */

/**
 * `POST /auth/phone/start` — `AUTH-1`'s phone path.
 *
 * Answers with a **challenge id**, not a code: the code goes to the handset by
 * SMS (or by the voice fallback), and the id is what the verify call quotes.
 * Five separate limits apply on the way — wrong guesses, resends, the gap
 * between them, per number per hour and per IP per hour — and the last two
 * *fail closed*, so a refusal here is a normal answer the screen renders with
 * its `retryAfterSeconds`.
 */
export async function startPhoneOtp(input: {
  readonly phone: string;
  readonly captchaToken?: string;
}): Promise<OtpChallengeResponse> {
  return apiCredential(
    { method: 'POST', path: '/auth/phone/start', body: input },
    OtpChallengeResponseSchema.loose(),
  );
}

/** `POST /auth/phone/resend` — a second SMS for the same challenge. */
export async function resendPhoneOtp(input: {
  readonly challengeId: string;
  readonly captchaToken?: string;
}): Promise<OtpChallengeResponse> {
  return apiCredential(
    { method: 'POST', path: '/auth/phone/resend', body: input },
    OtpChallengeResponseSchema.loose(),
  );
}

/** `POST /auth/register/phone` — the code, and an account. */
export async function registerByPhone(input: {
  readonly challengeId: string;
  readonly code: string;
  readonly displayName?: string;
}): Promise<LoginResult> {
  return apiCredential(
    { method: 'POST', path: '/auth/register/phone', body: input },
    LoginResultSchema,
  );
}

/** `POST /auth/phone/verify` — attach a verified number to this account. */
export async function verifyPhone(input: {
  readonly challengeId: string;
  readonly code: string;
}): Promise<AcknowledgementResponse> {
  return api(
    { method: 'POST', path: '/auth/phone/verify', body: input },
    AcknowledgementResponseSchema.loose(),
  );
}

/* ------------------------------------------------------------------- OAuth */

/**
 * `GET /auth/oauth/providers` — which providers this brand offers.
 *
 * Server-driven, and that is `AUTH-2`: a provider whose *secret* is not
 * deployed resolves **disabled** rather than broken, so the sign-in screen
 * shows the buttons that will actually work. One this build has no name for is
 * left out.
 */
const OauthProvidersSchema = z.object({ providers: z.array(z.string()) }).loose();

export async function oauthProviders(): Promise<readonly OauthProvider[]> {
  const { providers } = await apiCredential(
    { path: '/auth/oauth/providers' },
    OauthProvidersSchema,
  );
  return OAUTH_PROVIDERS.filter((provider) => providers.includes(provider));
}

/**
 * `POST /auth/oauth/:provider/start` — the authorization URL and the state.
 * `appChallenge` is what makes it a flow for this app: see `lib/oauth.ts`.
 */
export async function startOauth(
  provider: OauthProvider,
  appChallenge: string,
): Promise<OauthStartResponse> {
  return apiCredential(
    { method: 'POST', path: `/auth/oauth/${provider}/start`, body: { appChallenge } },
    OauthStartResponseSchema.loose(),
  );
}

/** `POST /auth/oauth/:provider/callback` — the code the browser came back with. */
export async function completeOauth(
  provider: OauthProvider,
  input: Pick<OauthCallbackRequest, 'code' | 'state' | 'iss' | 'appVerifier'>,
): Promise<LoginResult> {
  return apiCredential(
    { method: 'POST', path: `/auth/oauth/${provider}/callback`, body: input },
    LoginResultSchema,
  );
}

/* --------------------------------------------------------------------- MFA */

/**
 * `POST /auth/mfa/verify` — answer a challenge with a TOTP or recovery code.
 *
 * The `mfaToken` is single-use and short-lived and grants nothing on its own:
 * presenting it without a valid factor produces another refusal, and it dies on
 * first use either way.
 */
export async function verifyMfa(input: MfaVerifyRequest): Promise<LoginResult> {
  const body = MfaVerifyRequestSchema.parse(input);
  return apiCredential({ method: 'POST', path: '/auth/mfa/verify', body }, LoginResultSchema);
}

/* ----------------------------------------------------------------- account */

/** `GET /auth/sessions` — the device list, for "sign out everywhere". */
export async function sessions(): Promise<SessionListResponse> {
  return api({ path: '/auth/sessions' }, SessionListResponseSchema.loose());
}

export async function revokeSession(sessionId: string): Promise<void> {
  await apiVoid({ method: 'DELETE', path: `/auth/sessions/${sessionId}` });
}

/**
 * `DELETE /me/account` — `AUTH-6`'s soft delete.
 *
 * Answers with `restoreUntil`, an absolute instant, because that date is the
 * product feature: until it passes the account can be brought back, and after
 * it nobody can recover it — support included. The screen counts down to the
 * server's date rather than computing 28 days itself, for the reason the
 * contract gives: a client that adds 28 days disagrees with the server by
 * however far its clock has drifted.
 */
export async function deleteAccount(reason?: string): Promise<AccountDeletionResponse> {
  return api(
    {
      method: 'DELETE',
      path: '/me/account',
      ...(reason === undefined ? {} : { body: { reason } }),
    },
    AccountDeletionResponseSchema.loose(),
  );
}

/** `POST /me/account/erasure` — skip the restore window (`AUTH-6`). */
export async function requestErasure(): Promise<DataRequest> {
  return api({ method: 'POST', path: '/me/account/erasure' }, DataRequestSchema.loose());
}

/** `POST /me/account/exports` — the GDPR/CCPA export job (`AUTH-6`). */
export async function requestExport(): Promise<DataRequest> {
  return api({ method: 'POST', path: '/me/account/exports' }, DataRequestSchema.loose());
}

/** `GET /me/account/requests` — the status of both kinds. */
export async function dataRequests(): Promise<readonly DataRequest[]> {
  const { items } = await api({ path: '/me/account/requests' }, listOf(DataRequestSchema.loose()));
  return items;
}

/**
 * `GET /me/activity` — `AUTH-8`'s activity trail.
 *
 * A location is nullable on every row and `lawfulBasis` says why: `AUTH-8` is
 * "location history *where lawful*", and the absence of a location is a
 * recorded outcome rather than a gap. The screen renders the basis, so a user
 * in a region where it is not lawful sees that rather than blank cells.
 */
export async function activity(options: { readonly before?: string } = {}) {
  const search =
    options.before === undefined ? '' : `?before=${encodeURIComponent(options.before)}`;
  return api({ path: `/me/activity${search}` }, z.unknown());
}
