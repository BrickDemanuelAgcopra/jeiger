/**
 * The authenticated API client — the only module screens call.
 *
 * Everything `http.ts` does, plus the two things that need the session:
 *
 * **A bearer token, fetched per call.** Not captured once: the access token
 * rotates, and a closure holding the one from mount would send a dead token
 * fifteen minutes later. `accessToken()` also refreshes proactively when the
 * token is about to lapse, so most calls never see a 401 at all.
 *
 * **Retry once after a refresh, and only once.** The proactive refresh covers
 * an expiry the client can see coming; this covers the ones it cannot — a wrong
 * device clock, a token revoked server-side, a key rotation. Once, because a
 * second 401 after a successful refresh is not an expiry problem: it is the
 * route refusing this account, and retrying would loop.
 *
 * ## An unauthenticated call is not an error
 *
 * Several routes are `@Public()` — `GET /feed/masonry`, `GET /businesses/:slug`,
 * `GET /search`. A signed-out visitor browsing the feed sends no
 * `Authorization` header and gets a page with no card actions, which is exactly
 * what `MasonryPage.actions` is for. So a missing token means "send it
 * anonymously", never "throw".
 *
 * ## What is deliberately not here
 *
 * No cache, and no request de-duplication. Screens fetch in `useEffect` and
 * re-fetch on focus; a cache layer is a decision about staleness that belongs
 * with the screen (a feed page is stale in a minute, a taxonomy in a week), and
 * inventing one policy here would be wrong for both. `HOME-1`'s cursor
 * pagination already makes the feed append-only rather than re-fetched.
 */

import type { StandardSchemaV1 } from '@jeiger/contracts';

import { accessToken, refreshSession } from '../session/session-store';
import {
  ApiError,
  CREDENTIAL_TIMEOUT_MS,
  fetchJson,
  fetchVoid,
  type HttpRequest,
} from './http';

export { ApiError, NetworkError, CREDENTIAL_TIMEOUT_MS } from './http';

/** A call, minus the token — which this module supplies. */
export type ApiRequest = Omit<HttpRequest, 'accessToken'>;

/**
 * Call the API as the signed-in user and parse the result.
 *
 * @throws {ApiError} on any non-2xx after the one retry.
 * @throws {NetworkError} when there was no answer.
 */
export async function api<T>(
  request: ApiRequest,
  schema: StandardSchemaV1<unknown, T>,
): Promise<T> {
  return withRetry(request, async (token) =>
    fetchJson({ ...request, accessToken: token }, schema),
  );
}

/** The same, for a route whose success has no body. */
export async function apiVoid(request: ApiRequest): Promise<void> {
  return withRetry(request, async (token) => fetchVoid({ ...request, accessToken: token }));
}

/**
 * A credential call — register, login, password reset.
 *
 * A longer timeout (Argon2id is deliberately slow) and **no token**: these are
 * the routes that establish a session, and sending a stale bearer token to one
 * would be meaningless at best. No retry either, for the same reason: a 401
 * from `POST /auth/login` is a wrong password, and refreshing would not help.
 */
export async function apiCredential<T>(
  request: ApiRequest,
  schema: StandardSchemaV1<unknown, T>,
): Promise<T> {
  return fetchJson({ timeoutMs: CREDENTIAL_TIMEOUT_MS, ...request }, schema);
}

/** A credential call with no response body — `POST /auth/logout`. */
export async function apiCredentialVoid(request: ApiRequest): Promise<void> {
  return fetchVoid({ timeoutMs: CREDENTIAL_TIMEOUT_MS, ...request });
}

/**
 * Run a call with a token, refresh once on a 401, run it again.
 *
 * Shared by `api` and `apiVoid` so the retry rule cannot differ between a call
 * that parses a body and one that does not — which is the kind of divergence
 * that shows up as "the like button works and the unlike button signs you out".
 */
async function withRetry<T>(
  request: ApiRequest,
  run: (token: string | undefined) => Promise<T>,
): Promise<T> {
  const token = await accessToken();

  try {
    return await run(token ?? undefined);
  } catch (error) {
    // Only a 401, and only when there *was* a token: a 401 on an anonymous
    // call means the route needs a session, which is a sign-in prompt rather
    // than a refresh.
    if (!(error instanceof ApiError) || !error.isUnauthorized || token === null) throw error;

    const refreshed = await refreshSession();
    // `refreshSession` has already cleared the session if the family was
    // revoked, so rethrowing the original 401 is what puts the user on the
    // sign-in screen with the server's own message.
    if (refreshed === null) throw error;

    return run(refreshed.accessToken);
  }
}

/** A value a query string can carry. An array becomes repeated parameters. */
export type QueryValue = string | number | boolean | readonly (string | number)[] | undefined;

/**
 * `?a=1&b=2`, or an empty string.
 *
 * Two rules worth knowing:
 *
 * - **`undefined` is skipped, never sent.** `URLSearchParams` would stringify
 *   it to the literal `"undefined"`, which the API's `class-validator` DTOs
 *   then reject as a malformed value — so an optional filter nobody set would
 *   fail the whole request.
 * - **An array becomes repeated parameters**, not a comma-joined string.
 *   `@QueryArray()` on the API parses `?types=business&types=event`; a single
 *   value containing a comma arrives as one string and matches nothing. An
 *   *empty* array is skipped, because `ArrayMinSize` refuses it.
 */
export function query(parameters: Record<string, QueryValue>): string {
  const search = new URLSearchParams();

  for (const [key, value] of Object.entries(parameters)) {
    if (value === undefined) continue;

    if (Array.isArray(value)) {
      for (const entry of value) search.append(key, String(entry));
      continue;
    }

    search.set(key, String(value));
  }

  return search.size === 0 ? '' : `?${search.toString()}`;
}
