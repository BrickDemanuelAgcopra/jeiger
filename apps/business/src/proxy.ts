/**
 * `proxy.ts`, not `middleware.ts` (CLAUDE.md, Frontend) — Next 16's name for
 * the same hook.
 *
 * Four jobs, in this order, on every request that is not a BFF route or a
 * static asset:
 *
 * 1. **Mint a CSP nonce** and put the policy on the request, so a Server
 *    Component can read the nonce Next generated for this render.
 * 2. **Mint or reuse a CSRF token**, so a form rendered in one tab and
 *    submitted in another agrees with the cookie.
 * 3. **Redirect on the session cookie** — out to `/login` without one, and away
 *    from `/login` with one.
 * 4. **Set the hardening headers** on whatever response results, redirect
 *    included. A redirect is the response most likely to be missed, and
 *    `X-Robots-Tag` on a 307 to a sign-in page is exactly the case a `<meta>`
 *    tag cannot cover.
 *
 * ## No IP allow-list, unlike `apps/admin`
 *
 * The Super Admin console narrows who may reach the surface at all, because its
 * audience is sixteen internal roles behind a known network. This surface's
 * audience is every business on the platform, reached from a phone on a train.
 * An allow-list here would be a lockout with no upside.
 *
 * ## The session check is a cookie check, deliberately
 *
 * It asks "is there an access-token cookie", not "is it valid" — verifying a
 * signature here would mean a key fetch on the hottest path in the app. The
 * real check is the API refusing a bad token, and the layout rendering "your
 * session could not be verified" when `GET /me/businesses` answers 401. What
 * this buys is that a signed-out visitor sees a sign-in page instead of a
 * dashboard skeleton that resolves to nothing.
 */

import { NextResponse, type NextRequest } from 'next/server';

import { ACCESS_COOKIE, cookiesAreSecure, readableFlags } from '@/lib/cookies';
import { CSRF_COOKIE, CSRF_HEADER } from '@/lib/csrf-field';
import {
  AFTER_SIGN_IN,
  isAuthPath,
  isPublicPath,
  isUnguarded,
  RETURN_TO_PARAM,
} from '@/lib/routes';
import {
  buildCsp,
  createNonce,
  CSP_REQUEST_HEADER,
  cspReportOnly,
  cspResponseHeader,
  originOf,
  servedOverHttps,
} from '@/lib/security/csp';
import { CSRF_TTL_SECONDS, mintCsrfToken, verifyCsrfSignature } from '@/lib/security/csrf-token';
import { securityHeaders } from '@/lib/security/headers';

/** Where a Server Component reads the nonce from. Next's own convention. */
const NONCE_HEADER = 'x-nonce';

export default function proxy(request: NextRequest): NextResponse {
  const dev = process.env.NODE_ENV === 'development';
  const { pathname } = request.nextUrl;

  const nonce = createNonce();
  // Enforcing unless the chart's `cspReportOnly` says otherwise (TASK-109a2, q118).
  const reportOnly = cspReportOnly(process.env['CSP_REPORT_ONLY']);
  const csp = buildCsp(nonce, {
    dev,
    apiOrigin: originOf(process.env['NEXT_PUBLIC_API_URL']),
    cdnOrigin: originOf(process.env['NEXT_PUBLIC_CDN_URL']),
    /*
     * The three Stripe origins are in the policy only when this deployment has
     * a publishable key — a policy that named them anyway would be three
     * origins allowed for a card form that is not rendered. Read straight from
     * the environment rather than through `lib/server/env.ts`, which is
     * `server-only` and would parse the whole schema on every request.
     */
    stripe: (process.env['NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY'] ?? '').length > 0,
    upgradeInsecureRequests: !reportOnly && servedOverHttps(process.env['NEXT_PUBLIC_SITE_URL']),
  });

  /*
   * The CSRF token. Reused when the browser already holds a valid one, so two
   * tabs and two forms agree; re-minted when it is missing, expired or does not
   * carry this server's signature.
   */
  const existing = request.cookies.get(CSRF_COOKIE)?.value;
  const csrfSecret = process.env['CSRF_SECRET'] ?? '';
  const csrf =
    csrfSecret.length > 0 && verifyCsrfSignature(existing, csrfSecret)
      ? (existing ?? '')
      : csrfSecret.length > 0
        ? mintCsrfToken(csrfSecret)
        : '';

  const redirect = redirectFor(request, pathname);
  const response = redirect ?? passThrough(request, nonce, csp, csrf);

  response.headers.set(cspResponseHeader(reportOnly), csp);
  for (const [name, value] of Object.entries(securityHeaders({ dev }))) {
    response.headers.set(name, value);
  }

  if (csrf.length > 0 && csrf !== existing) {
    response.cookies.set(
      CSRF_COOKIE,
      csrf,
      readableFlags({
        secure: cookiesAreSecure(process.env['NEXT_PUBLIC_SITE_URL']),
        maxAge: CSRF_TTL_SECONDS,
      }),
    );
  }

  return response;
}

function passThrough(request: NextRequest, nonce: string, csp: string, csrf: string): NextResponse {
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(NONCE_HEADER, nonce);
  requestHeaders.set(CSP_REQUEST_HEADER, csp);
  if (csrf.length > 0) requestHeaders.set(CSRF_HEADER, csrf);
  return NextResponse.next({ request: { headers: requestHeaders } });
}

function redirectFor(request: NextRequest, pathname: string): NextResponse | null {
  if (isUnguarded(pathname)) return null;

  const hasSession = request.cookies.has(ACCESS_COOKIE);

  if (!hasSession && !isPublicPath(pathname)) {
    const url = request.nextUrl.clone();
    /*
     * Through `/api/auth/restore` first: a lapsed access cookie with a live
     * refresh token (Path=/api/auth, invisible here) picks the session back up
     * instead of asking for the password; with none, it goes on to `/login`.
     * The sign-in page itself is public, so this cannot loop.
     */
    url.pathname = RESTORE_PATH;
    url.search = '';
    // Where to come back to, sanitised on the way *out* by `safeReturnTo`.
    url.searchParams.set(RETURN_TO_PARAM, `${pathname}${request.nextUrl.search}`);
    return NextResponse.redirect(url);
  }

  if (hasSession && isAuthPath(pathname)) {
    const url = request.nextUrl.clone();
    url.pathname = AFTER_SIGN_IN;
    url.search = '';
    return NextResponse.redirect(url);
  }

  return null;
}

/** The route that picks a lapsed session back up (`app/api/auth/restore`). */
const RESTORE_PATH = '/api/auth/restore';

export const config = {
  matcher: [
    {
      /*
       * Everything except the API routes and Next's own assets. `api` is
       * excluded because a route handler sets its own headers and a redirect
       * there would break a BFF call mid-flight.
       *
       * `robots.txt` is *not* excluded: it is served from `public/` and the
       * hardening headers on it cost nothing.
       */
      source:
        '/((?!api|_next/static|_next/image|favicon.ico|icon.svg|apple-icon.png|icon-192.png|icon-512.png).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
