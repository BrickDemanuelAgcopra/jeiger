/**
 * The cookie names and attributes, in one place.
 *
 * Shared by `proxy.ts` (which only ever *reads*, at the edge, to decide a
 * redirect) and by `lib/server/session.ts` (which writes them). Neither the
 * name nor the flags may differ between the two, and a constant is the only way
 * to guarantee that.
 *
 * **No import of `server-only` here**, unlike the rest of the session code:
 * `proxy.ts` needs the names and runs outside a request scope. It holds names
 * and flags and never a value, so there is nothing here to leak.
 */

/**
 * The access token. `HttpOnly`, so no script can read it.
 *
 * CLAUDE.md's prohibition is "tokens in AsyncStorage/localStorage" and this is
 * the web half of it: the token never enters the JavaScript heap. A component
 * that needs to call the API calls a BFF route handler instead, which attaches
 * the token server-side.
 */
export const ACCESS_COOKIE = 'jg_at';

/**
 * The refresh token, scoped to the one path that may use it.
 *
 * `Path=/api/auth` rather than `/`: a refresh token is the credential that can
 * mint new access tokens, so it is sent on the two requests that rotate it and
 * on nothing else. A CSRF against any other endpoint therefore cannot carry it,
 * and it is absent from every page render.
 */
export const REFRESH_COOKIE = 'jg_rt';
export const REFRESH_COOKIE_PATH = '/api/auth';

/**
 * When the access token expires, as a millisecond timestamp.
 *
 * **Readable by script, and that is the point.** The client needs to know when
 * to refresh *without* being able to read the token itself. It carries no
 * secret — an expiry is not a credential — and it is what lets the silent
 * refresh happen before a request fails rather than after.
 */
export const EXPIRES_COOKIE = 'jg_at_exp';

/**
 * The event a Canva connection was started from (TASK-234), so the callback
 * can bring the host back to it even when the connection fails and the API
 * names no event. `HttpOnly`, `Path=/api` (the callback and its resume
 * route only), and as short-lived as the API's connection state.
 */
export const CANVA_EVENT_COOKIE = 'jg_canva_event';
export const CANVA_EVENT_COOKIE_PATH = '/api';
export const CANVA_EVENT_COOKIE_MAX_AGE = 3_600;

/**
 * The affiliate clicks this browser followed, kept until its visitor signs in
 * and they are claimed (TASK-106p, ADR-164 §3 — `lib/affiliate-clicks.ts`).
 *
 * `HttpOnly`: a click id is the one thing that binds a partner's click to an
 * account, so no script — a partner's own included — may read or plant it.
 */
export const AFFILIATE_CLICKS_COOKIE = 'jg_aff';

/** The chosen locale, so a returning visitor gets the language they picked. */
export const LOCALE_COOKIE = 'jg_locale';

/**
 * The country the host last picked beside a participant's phone box (TASK-133,
 * PRD §12 q1236): a two-letter code and nothing else. `HttpOnly` — only the
 * server reads it, to start the next row's picker on it.
 */
export const PHONE_COUNTRY_COOKIE = 'jg_phone_country';

/**
 * `SameSite=Lax`, which CLAUDE.md names.
 *
 * `Strict` would break the one flow this app cannot break: an emailed
 * verification or invitation link is a cross-site top-level navigation, and
 * under `Strict` the session cookie is withheld on it — so somebody following
 * a link from their inbox arrives signed out. `Lax` sends it on exactly that
 * navigation and withholds it on cross-site subrequests, which is the actual
 * CSRF vector, and the double-submit token in `lib/server/csrf.ts` covers what
 * remains.
 */
export const SAME_SITE = 'lax' as const;

export interface CookieFlags {
  readonly httpOnly: boolean;
  readonly secure: boolean;
  readonly sameSite: typeof SAME_SITE;
  readonly path: string;
  readonly maxAge?: number;
}

/**
 * Whether cookies may carry `Secure`, from the app's own origin.
 *
 * **Derived from the scheme, not from `NODE_ENV`**, and the difference is not
 * academic: a browser silently *discards* a `Secure` cookie delivered over
 * plain HTTP. A production build served on `http://127.0.0.1:3000` — which is
 * `infra/docker/docker-compose.apps.yml`'s local stack, and Playwright's
 * `webServer` — therefore sets a session cookie the browser never keeps, and
 * every request afterwards looks signed-out with no error anywhere.
 *
 * That is exactly how `e2e/auth.spec.ts` failed: registration succeeded, the
 * CSRF cookie vanished, and the next submit was refused as unverifiable.
 *
 * Keying on the scheme gets both cases right — HTTPS in production sets
 * `Secure`, plain HTTP anywhere does not — and never relies on a build flag to
 * describe a transport.
 */
export function cookiesAreSecure(siteUrl: string | undefined): boolean {
  if (siteUrl === undefined || siteUrl.length === 0) return true;
  try {
    return new URL(siteUrl).protocol === 'https:';
  } catch {
    // An unparseable site URL is a misconfiguration; erring toward `Secure`
    // fails visibly on HTTP rather than silently shipping an insecure cookie.
    return true;
  }
}

/** Flags for a cookie the browser must not read. */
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

/** Flags for a cookie the browser is meant to read — an expiry, a CSRF token, a locale. */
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
