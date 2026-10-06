/**
 * The session: who is signed in, and the one place tokens are rotated.
 *
 * A plain module with subscribers rather than a React context, and the
 * difference matters: `api/client.ts` needs a token from outside the component
 * tree (a push handler, a socket reconnect, a retry), and a context can only be
 * read during a render. The React side is `useSession()` in
 * `session/use-session.ts`, which is twelve lines over `useSyncExternalStore`.
 *
 * ## Three rules, each of which has a failure mode worth naming
 *
 * **1. A refresh is single-flight.** Opening the app fires the feed, the
 * notification badge and the friend count at once. If each of three concurrent
 * 401s started its own refresh, two of them would present a refresh token that
 * the first one had already rotated — and `identity` treats a token presented
 * twice as theft and revokes **the whole family** (CLAUDE.md, Identity). The
 * user would be signed out by their own app opening. So the in-flight promise
 * is shared.
 *
 * **2. A refresh is also *proactive*.** The access token is short-lived and its
 * expiry is an absolute instant on the wire (`AuthTokens.accessTokenExpiresAt`
 * exists for exactly this). Refreshing a minute before it lapses turns "401,
 * refresh, retry" into one call. The reactive path in `api/client.ts` stays,
 * because a clock that is wrong makes the proactive check useless and a token
 * revoked server-side expires early by definition.
 *
 * **3. A failed refresh signs out, immediately and locally.** If the family was
 * revoked — reuse detected, a password reset, "sign out everywhere" — no number
 * of retries helps, and a client that kept trying would hammer `/auth/refresh`
 * with a dead token. Clearing on the first failure is also what makes the
 * signed-out screen appear promptly rather than after five backoffs.
 *
 * ## The refresh token is rotated on every use, so both are written together
 *
 * `POST /auth/refresh` answers with a *new* pair. Writing only the access token
 * would leave the spent refresh token on disk and get the family revoked on the
 * next refresh — which is the same incident as rule 1, arrived at differently.
 */

import {
  AuthSessionResponseSchema,
  type AuthenticatedUser,
  type AuthTokens,
} from '@jeiger/contracts';

import { claimKeptClicks } from '../affiliate-clicks';
import { ApiError, fetchJson, NetworkError } from '../api/http';
import { clearSession, loadSession, saveSession } from './secure-store';

/**
 * Refresh this long before the access token lapses.
 *
 * Sixty seconds covers the round trip plus a phone whose clock is a little
 * fast. Longer would refresh needlessly on every app open; shorter leaves a
 * window where a request is issued with a token that expires in flight.
 */
const REFRESH_SKEW_MS = 60_000;

/** What the app knows about the signed-in account. */
export interface SessionState {
  /** `loading` until the keychain has been read once — see `hydrate`. */
  readonly status: 'loading' | 'signed-in' | 'signed-out';
  readonly user: AuthenticatedUser | null;
  readonly tokens: AuthTokens | null;
}

const SIGNED_OUT: SessionState = { status: 'signed-out', user: null, tokens: null };

let state: SessionState = { status: 'loading', user: null, tokens: null };
const listeners = new Set<() => void>();

/** The in-flight refresh, so concurrent 401s produce one. See rule 1. */
let refreshing: Promise<AuthTokens | null> | null = null;

function publish(next: SessionState): void {
  state = next;
  for (const listener of listeners) listener();
}

/** The current state. Synchronous, and safe to call from anywhere. */
export function sessionState(): SessionState {
  return state;
}

/** Subscribe; returns the unsubscribe. The shape `useSyncExternalStore` wants. */
export function subscribeToSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Read the keychain once, at startup.
 *
 * Resolves the `loading` status. The tokens come back without a `user` —
 * nothing about the account is stored on the device (see `secure-store.ts`) —
 * so the root layout fetches the profile, and until it does the app knows it is
 * signed in without knowing as whom. That is the right way round: the splash
 * screen should not wait on a network call to decide which screen to show.
 */
export async function hydrateSession(): Promise<SessionState> {
  const stored = await loadSession();
  if (stored === null) {
    publish(SIGNED_OUT);
    return state;
  }

  publish({
    status: 'signed-in',
    user: null,
    tokens: {
      tokenType: 'Bearer',
      accessToken: stored.accessToken,
      refreshToken: stored.refreshToken,
      // Unknown, and deliberately treated as "expired": the first request
      // refreshes, which is one extra call on a cold start and the only honest
      // answer. Persisting the expiry would be a third entry that can disagree
      // with the token beside it.
      accessTokenExpiresAt: new Date(0).toISOString(),
      refreshTokenExpiresAt: new Date(0).toISOString(),
      sessionId: '',
    },
  });
  return state;
}

/**
 * Adopt a freshly issued session — sign-in, register, MFA verify, the phone
 * flow, and every refresh.
 *
 * Also the moment the affiliate clicks this phone kept are claimed for the
 * account (TASK-106s; the web's `writeSession`). A refresh claims too, and
 * should: a click followed while the access token had lapsed is claimed when
 * the account is known again. Not awaited — a partner's click never delays or
 * fails a sign-in.
 */
export async function adoptSession(session: {
  user: AuthenticatedUser;
  tokens: AuthTokens;
}): Promise<void> {
  await saveSession({
    accessToken: session.tokens.accessToken,
    refreshToken: session.tokens.refreshToken,
  });
  publish({ status: 'signed-in', user: session.user, tokens: session.tokens });
  void claimKeptClicks(session.tokens.accessToken);
}

/** Attach the profile once the root layout has read it. */
export function setSessionUser(user: AuthenticatedUser): void {
  if (state.status !== 'signed-in') return;
  publish({ ...state, user });
}

/**
 * Forget the session locally.
 *
 * Does **not** call `POST /auth/logout`: that is the caller's job, because the
 * two have different failure requirements. Revoking server-side may fail
 * (offline), and signing out locally must not.
 */
export async function forgetSession(): Promise<void> {
  refreshing = null;
  await clearSession();
  publish(SIGNED_OUT);
}

/**
 * A usable access token, refreshing first if it is about to lapse.
 *
 * `null` means signed out — the caller should not retry, and `api/client.ts`
 * sends the request unauthenticated so a `@Public()` route still works.
 */
export async function accessToken(): Promise<string | null> {
  const current = state.tokens;
  if (current === null) return null;

  if (!expiresSoon(current.accessTokenExpiresAt)) return current.accessToken;

  const refreshed = await refreshSession();
  return refreshed?.accessToken ?? null;
}

/**
 * Rotate the pair. Shared between concurrent callers — rule 1.
 *
 * @returns the new tokens, or `null` when the session is gone. Never throws for
 * a rejected refresh: every caller's answer to that is the same ("sign in"),
 * and a throw would have to be caught identically in a dozen places.
 */
export async function refreshSession(): Promise<AuthTokens | null> {
  refreshing ??= performRefresh().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

async function performRefresh(): Promise<AuthTokens | null> {
  const current = state.tokens;
  if (current === null) return null;

  try {
    const session = await fetchJson(
      {
        method: 'POST',
        path: '/auth/refresh',
        body: { refreshToken: current.refreshToken },
      },
      AuthSessionResponseSchema,
    );

    // Both tokens, always. See the header: writing only the access token gets
    // the family revoked on the next refresh.
    await adoptSession(session);
    return session.tokens;
  } catch (error) {
    if (error instanceof NetworkError) {
      // Offline. The session may well still be valid, so it is *not* cleared —
      // that would sign a user out for walking into a lift. The caller sees a
      // network error and the next attempt tries again.
      return null;
    }

    // Anything the server actually answered — 401 for a revoked family, 400 for
    // a malformed token — is final. Rule 3.
    if (error instanceof ApiError) await forgetSession();
    return null;
  }
}

/** Whether an ISO instant is within the skew window (or already past). */
export function expiresSoon(isoInstant: string, now = Date.now()): boolean {
  const expiry = Date.parse(isoInstant);
  // An unparseable expiry is treated as expired: the only values that reach
  // here are the server's own ISO strings and the epoch `hydrateSession`
  // writes, and guessing "still valid" would send a dead token.
  if (Number.isNaN(expiry)) return true;
  return expiry - REFRESH_SKEW_MS <= now;
}

/** Test seam: reset the module between cases. */
export function resetSessionStoreForTests(): void {
  state = { status: 'loading', user: null, tokens: null };
  refreshing = null;
  listeners.clear();
}
