import 'server-only';

/**
 * Reading and writing the session, and the one type that may cross to a Client
 * Component.
 *
 * ## The `Viewer` is the boundary
 *
 * `AuthSessionDto` from the API carries `tokens.accessToken` and
 * `tokens.refreshToken`. {@link Viewer} carries neither, and nothing here
 * returns the API's shape — the token is extracted, written to an `HttpOnly`
 * cookie and dropped. A page that wants "who is this" gets a `Viewer`; a page
 * that wants to call the API gets {@link accessToken}, which is `server-only`
 * and therefore unimportable from a `'use client'` file.
 *
 * That is the mechanism, and it is a build error rather than a review comment.
 * `experimental.taint` would add a second, runtime check, at the cost of
 * switching the App Router to React's experimental channel — see
 * `lib/server/taint.ts` and PRD §12.
 *
 * ## Refresh is silent, and it is the route handler's job
 *
 * A Server Component cannot set a cookie, so it cannot rotate a token. The
 * `jg_at_exp` cookie is readable by script precisely so the client knows when
 * to call `POST /api/auth/refresh` *before* a request fails — see
 * `components/session/session-refresher.tsx`. Rotation is a reuse-detected
 * family on the API side (`ADR-017`), so a refresh token presented twice
 * revokes the family; that is why exactly one place calls it.
 */

import { cookies } from 'next/headers';
import type { AuthSessionResponse } from '@jeiger/contracts';

import type { Viewer } from '@/lib/viewer';

import {
  ACCESS_COOKIE,
  cookiesAreSecure,
  EXPIRES_COOKIE,
  httpOnlyFlags,
  readableFlags,
  REFRESH_COOKIE,
  REFRESH_COOKIE_PATH,
} from '@/lib/cookies';
import { claimKeptClicks } from '@/lib/server/affiliate-clicks';
import { serverEnv } from '@/lib/server/env';

/**
 * The API's session payload — the shared contract, not a copy of it.
 *
 * `AuthSessionResponse` carries `user.email`, `user.phone` and both tokens.
 * {@link Viewer} carries none of those four, and the gap between the two types
 * is the boundary this module exists to hold.
 */
export type ApiSession = AuthSessionResponse;

// Re-exported so the server half has one import for both, while the type itself
// stays importable from a Client Component. See `lib/viewer.ts`.
export type { Viewer };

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
 * reason. A layout uses it to decide which header to render; the API decides
 * whether the token is real.
 */
export async function hasSessionCookie(): Promise<boolean> {
  return (await accessToken()) !== undefined;
}

/**
 * Write a session to cookies.
 *
 * Takes the API's payload and returns the `Viewer`, so a caller physically
 * cannot forward the tokens: the only value it is handed back is the safe one.
 *
 * Every way of signing in on the web ends here, so it is also where the
 * affiliate clicks this browser kept are claimed for the account
 * (`claimKeptClicks`, TASK-106p).
 */
export async function writeSession(session: ApiSession): Promise<Viewer> {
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

  // TASK-106p · the affiliate clicks this browser kept are claimed for the
  // account now signed in here; it never fails the sign-in.
  await claimKeptClicks(session.tokens.accessToken);

  return toViewer(session);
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
}

/** The API's payload, narrowed to what may be rendered. */
export function toViewer(session: ApiSession): Viewer {
  return {
    id: session.user.id,
    displayName: session.user.displayName,
    userType: session.user.userType,
    status: session.user.status,
    emailVerified: session.user.emailVerified,
    phoneVerified: session.user.phoneVerified,
    country: session.user.country,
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
