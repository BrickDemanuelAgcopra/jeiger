/**
 * The cookie names and flags this app sets.
 *
 * ## Its own names, not the consumer app's
 *
 * `jgb_*` rather than `jg_*` (consumer) or `jga_*` (admin). The three apps are
 * separate deployables that will often share a parent domain, and cookies are
 * **not** origin-scoped the way `localStorage` is: a cookie set for
 * `business.jeiger.app` with no `Domain` is fine, but one set at the apex would
 * be sent to all three. Distinct names mean that even a misconfigured `Domain`
 * cannot have one app's session silently adopted by another — the browser would
 * carry both, and each app reads only its own.
 *
 * ## Flags, and the one that is not a constant
 *
 * `HttpOnly; Secure; SameSite=Lax` (CLAUDE.md, Frontend). `Secure` is the
 * exception: a `Secure` cookie is dropped on `http://localhost`, so it is
 * derived from the site URL's scheme rather than hard-coded — and
 * `cookiesAreSecure` defaults to **true** for an unknown or malformed value,
 * because the failure that costs something is shipping without it.
 *
 * `SameSite=Lax` rather than `Strict`: a business follows a link from an
 * invitation email or from the consumer app's "manage this listing", and
 * `Strict` would drop the session on that first navigation and bounce them to
 * sign-in. `Lax` still refuses the cross-site *POST* that CSRF is about, and
 * the CSRF token covers the rest.
 *
 * The refresh token is additionally path-scoped to `/api/auth`, so it is not
 * attached to the hundreds of requests that cannot use it.
 */

/** The access token. `HttpOnly`, so no script in this app can read it. */
export const ACCESS_COOKIE = 'jgb_at';

/** The refresh token. `HttpOnly` and path-scoped — see below. */
export const REFRESH_COOKIE = 'jgb_rt';

/**
 * Only the BFF refresh route needs it, so only that path receives it.
 *
 * An `HttpOnly` cookie is already unreadable by script; the path narrows *who
 * it is sent to*, which is the half that matters when a proxy logs headers.
 */
export const REFRESH_COOKIE_PATH = '/api/auth';

/**
 * When the access token expires, readable by the client.
 *
 * Not the token — a millisecond timestamp. The session refresher needs to know
 * *when* to refresh, and reading that from a JWT would mean shipping the JWT to
 * the browser, which is the thing `HttpOnly` exists to prevent.
 */
export const EXPIRES_COOKIE = 'jgb_at_exp';

/**
 * The chosen dashboard language (feature map §35).
 *
 * Readable, because nothing about it is secret and because `next-intl`'s
 * request config reads it server-side while the switcher writes it. Shared
 * *name* with the consumer app deliberately: somebody who chose Spanish on
 * `jeiger.app` should not be asked again on the dashboard, and a language
 * preference is exactly the kind of cookie that benefits from travelling.
 */
export const LOCALE_COOKIE = 'jg_locale';

export const SAME_SITE = 'lax' as const;

export interface CookieFlags {
  readonly httpOnly: boolean;
  readonly secure: boolean;
  readonly sameSite: typeof SAME_SITE;
  readonly path: string;
  readonly maxAge?: number;
}

/**
 * Whether cookies may carry `Secure`.
 *
 * Derived from the site URL because a `Secure` cookie is dropped on
 * `http://localhost` and the whole session would silently not work in
 * development. **Unknown means secure**: the direction that fails is shipping
 * without it.
 */
export function cookiesAreSecure(siteUrl: string | undefined): boolean {
  if (siteUrl === undefined || siteUrl.length === 0) return true;
  try {
    return new URL(siteUrl).protocol === 'https:';
  } catch {
    return true;
  }
}

export function httpOnlyFlags(options: {
  readonly secure: boolean;
  readonly path?: string;
  readonly maxAge?: number;
}): CookieFlags {
  return {
    httpOnly: true,
    secure: options.secure,
    sameSite: SAME_SITE,
    path: options.path ?? '/',
    ...(options.maxAge === undefined ? {} : { maxAge: options.maxAge }),
  };
}

export function readableFlags(options: {
  readonly secure: boolean;
  readonly path?: string;
  readonly maxAge?: number;
}): CookieFlags {
  return {
    httpOnly: false,
    secure: options.secure,
    sameSite: SAME_SITE,
    path: options.path ?? '/',
    ...(options.maxAge === undefined ? {} : { maxAge: options.maxAge }),
  };
}
