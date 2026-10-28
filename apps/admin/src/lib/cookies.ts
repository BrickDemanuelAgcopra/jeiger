/**
 * The console's cookie names and attributes, in one place.
 *
 * Shared by `proxy.ts` (which only ever *reads*, to decide a redirect) and by
 * `lib/server/session.ts` (which writes them). Neither the name nor the flags
 * may differ between the two, and a constant is the only way to guarantee that.
 *
 * **No import of `server-only` here**, unlike the rest of the session code:
 * `proxy.ts` needs the names and runs outside a request scope. It holds names
 * and flags and never a value, so there is nothing here to leak.
 *
 * ## The names differ from the consumer app's, and that is load-bearing
 *
 * `apps/web` uses `jg_at`; this app uses `jga_at`. **Cookies are not scoped by
 * port.** Locally both apps are `localhost` — 3000 and 3003 — so a shared name
 * means signing in as a consumer on one hands the other a cookie it reads as a
 * staff session, and signing out of one silently signs out of the other. The
 * proxy checks presence only, so the visible symptom would be an admin shell
 * that renders and then 401s on every fetch: a confusing failure caused by a
 * name, not by anything about authentication.
 *
 * In production the two are separate hosts and the separation is automatic.
 * Distinct names make it true in every environment, which is the property worth
 * having — an operator's console session and their consumer session are
 * genuinely different sessions, and only one of them may impersonate anybody.
 */

/**
 * The access token. `HttpOnly`, so no script can read it.
 *
 * CLAUDE.md's prohibition is "tokens in AsyncStorage/localStorage" and this is
 * the web half of it: the token never enters the JavaScript heap. A component
 * that needs to call the API calls a Server Action or a BFF route handler
 * instead, which attaches the token server-side.
 */
export const ACCESS_COOKIE = 'jga_at';

/**
 * The refresh token, scoped to the one path that may use it.
 *
 * `Path=/api/auth` rather than `/`: a refresh token is the credential that can
 * mint new access tokens, so it is sent on the requests that rotate it and on
 * nothing else. A CSRF against any other endpoint therefore cannot carry it,
 * and it is absent from every page render.
 */
export const REFRESH_COOKIE = 'jga_rt';
export const REFRESH_COOKIE_PATH = '/api/auth';

/**
 * When the access token expires, as a millisecond timestamp.
 *
 * Readable by script, and that is the point: the client needs to know when to
 * refresh *without* being able to read the token itself. An expiry is not a
 * credential.
 */
export const EXPIRES_COOKIE = 'jga_at_exp';

/**
 * Present while this browser's session is an impersonation (`AUTH-7`;
 * TASK-199b). `HttpOnly`, a bare `1`, and never a credential.
 *
 * During an impersonation `jga_at` is the subject's token while `jga_rt` is
 * still the operator's, so a refresh would quietly swap the operator back in
 * without `DELETE /me/impersonation`: no closing audit row, and an
 * impersonated session left alive on the API until it expires. A console tab
 * opened before the impersonation began still has its refresher's timer
 * running, so this is a real path, and `POST /api/auth/refresh` refuses while
 * the marker is set. Only `POST /api/auth/end-impersonation` ends one.
 *
 * Flagged and scoped like the refresh cookie (`HttpOnly`, `Secure` on https,
 * `SameSite=Lax`, `Path=/api/auth`): only the routes there read it. Removed by
 * `writeSession` (the operator restored, or any sign-in) and by `clearSession`
 * (sign-out through `POST /api/auth/logout`), at that path.
 */
export const IMPERSONATION_COOKIE = 'jga_imp';

/**
 * `SameSite=Lax`, which CLAUDE.md names.
 *
 * `Strict` is tempting for a staff console and still wrong: an operator follows
 * a link to an audit entry or a user dossier from a ticket, a chat message or
 * an alert email, and under `Strict` the session cookie is withheld on exactly
 * that cross-site top-level navigation — so every link anyone shares arrives at
 * a sign-in page. `Lax` sends it there and withholds it on cross-site
 * subrequests, which is the actual CSRF vector, and the signed double-submit
 * token in `lib/server/csrf.ts` covers what remains.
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
 * plain HTTP. A production build served on `http://127.0.0.1:3003` — which is
 * `infra/docker/docker-compose.apps.yml`'s local stack, and Playwright's
 * `webServer` — would therefore set a session cookie the browser never keeps,
 * and every request afterwards would look signed-out with no error anywhere.
 *
 * Keying on the scheme gets both cases right and never relies on a build flag
 * to describe a transport.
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

/** Flags for a cookie the browser is meant to read — an expiry, a CSRF token. */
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
