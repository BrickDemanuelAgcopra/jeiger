/**
 * The CSRF field, header and cookie names.
 *
 * Split out of `lib/server/csrf.ts` for the same reason `lib/cookies.ts` is
 * split out of `lib/server/session.ts`: the *names* are needed on both sides of
 * the boundary — a Client Component renders the hidden field and sets the
 * header — while the *secret* and the verification stay server-only.
 *
 * There is nothing here to leak. A field name is not a credential; the token it
 * carries is minted and checked behind `import 'server-only'`.
 *
 * The header name matches the consumer app's because it is a *request* header
 * this app sends to itself and never a cookie; the cookie name does not, for
 * the reason `lib/cookies.ts` gives.
 */

/** The hidden form field a `<form>` submits the token in. */
export const CSRF_FIELD = '_csrf';

/** The header a fetch-based mutation sends the token in. */
export const CSRF_HEADER = 'x-jeiger-csrf';

/** The cookie holding the client's half of the double submit. */
export const CSRF_COOKIE = 'jga_csrf';
