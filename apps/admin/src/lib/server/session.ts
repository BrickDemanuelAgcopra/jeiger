import 'server-only';

/**
 * Reading and writing the console's session.
 *
 * ## The `Operator` is the boundary
 *
 * `AuthSessionResponse` from the API carries `tokens.accessToken` and
 * `tokens.refreshToken`. {@link Operator} carries neither, and nothing here
 * returns the API's shape — the token is extracted, written to an `HttpOnly`
 * cookie and dropped. A page that wants "who is this" gets an `Operator`; a
 * page that wants to call the API gets {@link accessToken}, which is
 * `server-only` and therefore unimportable from a `'use client'` file.
 *
 * That is the mechanism, and it is a build error rather than a review comment.
 *
 * ## Refresh is a route handler's job, not a page's
 *
 * A Server Component cannot set a cookie, so it cannot rotate a token, and a
 * Server Action never receives the refresh cookie (`Path=/api/auth`). The
 * `jga_at_exp` cookie is readable by script precisely so the client knows when
 * to call `POST /api/auth/refresh` *before* a request fails (TASK-199b). Rotation is a
 * reuse-detected family on the API side (ADR-017), so a refresh token presented
 * twice revokes the family; that is why exactly one place calls it.
 */

import { cookies } from 'next/headers';
import type { AuthSessionResponse } from '@jeiger/contracts';

import type { Operator } from '@/lib/operator';

import {
  ACCESS_COOKIE,
  cookiesAreSecure,
  EXPIRES_COOKIE,
  httpOnlyFlags,
  IMPERSONATION_COOKIE,
  readableFlags,
  REFRESH_COOKIE,
  REFRESH_COOKIE_PATH,
} from '@/lib/cookies';
import { serverEnv } from '@/lib/server/env';

/** The API's session payload — the shared contract, not a copy of it. */
export type ApiSession = AuthSessionResponse;

// Re-exported so the server half has one import for both, while the type itself
// stays importable from a Client Component. See `lib/operator.ts`.
export type { Operator };

/** The cookie's value, or `undefined`. Never leaves the server. */
export async function accessToken(): Promise<string | undefined> {
  const store = await cookies();
  return store.get(ACCESS_COOKIE)?.value;
}

export async function refreshToken(): Promise<string | undefined> {
  const store = await cookies();
  return store.get(REFRESH_COOKIE)?.value;
}

/**
 * Whether a session cookie is present.
 *
 * Presence, not validity — the same thing `proxy.ts` checks and for the same
 * reason. The API decides whether the token is real.
 */
export async function hasSessionCookie(): Promise<boolean> {
  return (await accessToken()) !== undefined;
}

/** Whether this browser's session is an impersonation — see `IMPERSONATION_COOKIE`. */
export async function isImpersonating(): Promise<boolean> {
  const store = await cookies();
  return store.has(IMPERSONATION_COOKIE);
}

/**
 * Write a session to cookies.
 *
 * Takes the API's payload and returns the {@link Operator}, so a caller
 * physically cannot forward the tokens: the only value it is handed back is the
 * safe one.
 */
export async function writeSession(session: ApiSession): Promise<Operator> {
  const store = await cookies();
  // From the app's own scheme — see `cookiesAreSecure`.
  const secure = cookiesAreSecure(serverEnv().NEXT_PUBLIC_SITE_URL);

  const accessMaxAge = secondsUntil(session.tokens.accessTokenExpiresAt);
  const refreshMaxAge = secondsUntil(session.tokens.refreshTokenExpiresAt);

  store.set(
    ACCESS_COOKIE,
    session.tokens.accessToken,
    httpOnlyFlags({ secure, maxAge: accessMaxAge }),
  );
  store.set(
    REFRESH_COOKIE,
    session.tokens.refreshToken,
    httpOnlyFlags({ secure, path: REFRESH_COOKIE_PATH, maxAge: refreshMaxAge }),
  );
  // Readable by script on purpose: it is a timestamp, not a credential, and it
  // is what lets the client refresh before a call fails rather than after.
  store.set(
    EXPIRES_COOKIE,
    String(Date.parse(session.tokens.accessTokenExpiresAt)),
    readableFlags({ secure, maxAge: refreshMaxAge }),
  );
  // The operator's own session again, so the refresh route may rotate it.
  store.delete({ name: IMPERSONATION_COOKIE, path: REFRESH_COOKIE_PATH });

  return toOperator(session);
}

/**
 * Adopt an impersonation into this browser's session (`AUTH-7`).
 *
 * ## Only the access cookie is replaced
 *
 * `ImpersonationSession.tokens` deliberately carries **no refresh token** — the
 * session expires and cannot be renewed — so the operator's own refresh cookie,
 * which lives at `Path=/api/auth` and is untouched here, is still in the
 * browser. That is what makes "End impersonation" able to put them back:
 * `DELETE /me/impersonation` revokes the impersonated session, and a refresh
 * with the cookie that was never removed restores their own.
 *
 * Without this arrangement an operator who impersonated somebody would be
 * signed out of the console until their access token happened to lapse, which
 * is exactly the state `security.impersonation_ttl_minutes` exists to bound and
 * nobody wants to sit through.
 *
 * ## The token is written to a cookie and never returned
 *
 * It goes straight into the `HttpOnly` cookie and this function answers
 * `void`. A Server Action that returned it would put an access token in the
 * browser's JavaScript heap — the thing the BFF pattern exists to prevent, and
 * a token that acts as somebody else is the worst one to leak.
 */
export async function adoptImpersonation(tokens: {
  readonly accessToken: string;
  readonly accessTokenExpiresAt: string;
}): Promise<void> {
  const store = await cookies();
  const secure = cookiesAreSecure(serverEnv().NEXT_PUBLIC_SITE_URL);
  const maxAge = secondsUntil(tokens.accessTokenExpiresAt);

  store.set(ACCESS_COOKIE, tokens.accessToken, httpOnlyFlags({ secure, maxAge }));
  store.set(
    EXPIRES_COOKIE,
    String(Date.parse(tokens.accessTokenExpiresAt)),
    readableFlags({ secure, maxAge }),
  );
  // Until it ends, no refresh may run: see `IMPERSONATION_COOKIE`.
  store.set(
    IMPERSONATION_COOKIE,
    '1',
    httpOnlyFlags({ secure, path: REFRESH_COOKIE_PATH, maxAge }),
  );
}

/**
 * Put the operator back after an impersonation ends.
 *
 * Their refresh cookie survived {@link adoptImpersonation} — see its note — so
 * this is an ordinary rotation. **Only a route handler under `/api/auth` can
 * call it**: the refresh cookie is sent to that path alone, so from a Server
 * Action `refreshToken()` is always `undefined` and this always answered
 * `false` (TASK-199b; `POST /api/auth/end-impersonation`). It returns `false`
 * when there is nothing to rotate, which the route turns into "you are signed
 * out; sign in again"
 * rather than into an error: being left at the sign-in page is a correct, if
 * annoying, end state, and pretending otherwise would leave somebody clicking a
 * console that cannot answer.
 */
export async function restoreOperatorSession(
  refresh: (token: string) => Promise<ApiSession>,
): Promise<boolean> {
  const token = await refreshToken();
  if (token === undefined) return false;

  try {
    await writeSession(await refresh(token));
    return true;
  } catch {
    return false;
  }
}

/**
 * Remove every session cookie.
 *
 * Called on sign-out and on a 401, and it must clear the refresh cookie at
 * **its own path** — a `delete` at `/` leaves a `Path=/api/auth` cookie in
 * place, which is how somebody ends up signed out and then silently signed back
 * in on the next refresh.
 */
export async function clearSession(): Promise<void> {
  const store = await cookies();
  store.delete(ACCESS_COOKIE);
  store.delete({ name: REFRESH_COOKIE, path: REFRESH_COOKIE_PATH });
  store.delete(EXPIRES_COOKIE);
  store.delete({ name: IMPERSONATION_COOKIE, path: REFRESH_COOKIE_PATH });
}

/** The API's payload, narrowed to what may be rendered. */
export function toOperator(session: ApiSession): Operator {
  return {
    id: session.user.id,
    displayName: session.user.displayName,
    userType: session.user.userType,
    status: session.user.status,
  };
}

/**
 * Seconds from now until an ISO instant, floored at zero.
 *
 * A negative `maxAge` deletes a cookie, which is the correct behaviour for a
 * token that has already expired — but it is worth being explicit that this is
 * intended rather than an accident of arithmetic.
 */
function secondsUntil(iso: string): number {
  const ms = Date.parse(iso) - Date.now();
  return ms <= 0 ? 0 : Math.floor(ms / 1000);
}
