import 'server-only';

/**
 * Reading and writing the session cookies.
 *
 * ## The `Viewer` is the boundary
 *
 * `AuthSessionResponse` carries `tokens.accessToken` and
 * `tokens.refreshToken`. {@link Viewer} carries neither, and nothing here
 * returns the response itself — so a token is structurally unable to reach a
 * page, and the only thing that can leak it is a deliberate edit to this file.
 *
 * A page that wants "who is signed in" gets a `Viewer`; a page that wants "what
 * may they do at this listing" gets a `Membership`, which is a different
 * question answered by `lib/server/memberships.ts`.
 *
 * ## Why the expiry is a separate, readable cookie
 *
 * The session refresher has to know *when* to refresh. Reading that out of the
 * JWT would mean shipping the JWT to the browser, which is what `HttpOnly`
 * exists to prevent — so the instant travels on its own as a number, which
 * tells an attacker nothing they could not learn by watching the clock.
 */

import { cookies } from 'next/headers';
import type { AuthSessionResponse } from '@jeiger/contracts';

import {
  ACCESS_COOKIE,
  cookiesAreSecure,
  EXPIRES_COOKIE,
  httpOnlyFlags,
  readableFlags,
  REFRESH_COOKIE,
  REFRESH_COOKIE_PATH,
} from '@/lib/cookies';
import { serverEnv } from '@/lib/server/env';

export type ApiSession = AuthSessionResponse;

/**
 * Who is signed in — never what they hold.
 *
 * Deliberately thin. Roles are per listing here, so a platform-wide role list
 * on this object would be the flattened answer `GET /me/roles` gives and the
 * wrong one for every screen in this app.
 */
export interface Viewer {
  readonly id: string;
  readonly displayName: string | null;
  readonly userType: AuthSessionResponse['user']['userType'];
  readonly status: AuthSessionResponse['user']['status'];
}

export async function accessToken(): Promise<string | undefined> {
  const store = await cookies();
  return store.get(ACCESS_COOKIE)?.value;
}

export async function refreshToken(): Promise<string | undefined> {
  const store = await cookies();
  return store.get(REFRESH_COOKIE)?.value;
}

export async function hasSessionCookie(): Promise<boolean> {
  return (await accessToken()) !== undefined;
}

/**
 * Store a fresh session and hand back the {@link Viewer}.
 *
 * `maxAge` on each cookie mirrors the token it carries, so the browser drops a
 * cookie that could no longer be used rather than sending a dead credential on
 * every request until somebody signs out.
 */
export async function writeSession(session: ApiSession): Promise<Viewer> {
  const store = await cookies();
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
  /*
   * The *refresh* lifetime, not the access one: the page needs to know when to
   * refresh, and a cookie that expired with the access token would leave the
   * refresher unable to tell "expired, renew it" from "never signed in".
   */
  store.set(
    EXPIRES_COOKIE,
    String(Date.parse(session.tokens.accessTokenExpiresAt)),
    readableFlags({ secure, maxAge: refreshMaxAge }),
  );

  return toViewer(session);
}

export async function clearSession(): Promise<void> {
  const store = await cookies();
  store.delete(ACCESS_COOKIE);
  // The path has to match the one it was set with, or the delete is a no-op
  // and the refresh token survives a sign-out.
  store.delete({ name: REFRESH_COOKIE, path: REFRESH_COOKIE_PATH });
  store.delete(EXPIRES_COOKIE);
}

export function toViewer(session: ApiSession): Viewer {
  return {
    id: session.user.id,
    displayName: session.user.displayName,
    userType: session.user.userType,
    status: session.user.status,
  };
}

function secondsUntil(iso: string): number {
  const ms = Date.parse(iso) - Date.now();
  return ms <= 0 ? 0 : Math.floor(ms / 1000);
}
