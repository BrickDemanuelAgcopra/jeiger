/**
 * Which answers from `POST /api/auth/refresh` end a session (`AUTH-3`;
 * TASK-199b). Shared by the route, which clears the cookies on one, and the
 * refresher, which then goes to sign-in instead of trying again.
 *
 * A 4xx is the API looking at the refresh token and refusing it: spent,
 * revoked or expired. 408 and 429 are 4xx that say nothing about the token, and
 * a 5xx (or no answer, which `apiFetch` reports as 503) is an outage; the token
 * is still good and the next attempt may well succeed.
 *
 * No `server-only`: the refresher is a Client Component.
 */
export function isRefusalStatus(status: number): boolean {
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}

/**
 * The route's answer while an impersonation runs (`IMPERSONATION_COOKIE`). It
 * is neither a refusal nor an outage: the refresher stops and signs nobody out.
 */
export const IMPERSONATING_STATUS = 409;
