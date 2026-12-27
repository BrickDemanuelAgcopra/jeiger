/**
 * `proxy.ts` — the network boundary (CLAUDE.md, Frontend: "`proxy.ts` (not
 * `middleware.ts`) for auth redirects and header hardening").
 *
 * Renamed from `middleware.ts` in Next 16 and running on the Node runtime. It
 * does three things and nothing else, because it runs on every request:
 *
 * 1. **Mints a CSP nonce** and sets the policy. Next parses the header it sets
 *    and stamps the nonce onto its own script tags — there is no per-tag work
 *    to do in a layout.
 * 2. **Applies the security headers** (`lib/security/headers.ts`).
 * 3. **Redirects on the session cookie's presence.** Presence only.
 * 4. **Mints the CSRF token** when a request arrives without a valid one.
 *
 * ## Why the CSRF token is minted here and nowhere else
 *
 * A page render may not set a cookie — Next raises "Cookies can only be
 * modified in a Server Action or Route Handler" — and the token has to exist
 * *before* any form renders. The proxy is the only part of this app that runs
 * on every request and may write to the response, so it is the only place the
 * mint can happen. The value is mirrored onto the request headers so the render
 * that follows can read it without waiting for the browser's next request.
 *
 * ## It checks that a cookie exists, and never what it says
 *
 * The proxy does not verify the token, call the API, or read a claim. It is a
 * **routing** decision: send somebody with no session to the sign-in page
 * instead of rendering a shell that will fail its first data fetch.
 *
 * Authorisation happens twice, and neither time is here: the page reads the
 * session server-side, and the API re-runs `can()` behind `@Requires()` on the
 * mutation. A forged `jg_at` cookie therefore buys a rendered page frame whose
 * every request 401s — not access. Doing it this way keeps a database round
 * trip off the edge of every request for an assertion that would have to be
 * re-made server-side anyway.
 *
 * ## Prefetches are excluded from the matcher
 *
 * A `next/link` prefetch that received a fresh nonce would be a cache entry
 * whose nonce does not match the eventual document's. The matcher's `missing`
 * clause drops them, which is what the Next CSP guide prescribes.
 */

import { NextResponse, type NextRequest } from 'next/server';

import { ACCESS_COOKIE, cookiesAreSecure, readableFlags } from '@/lib/cookies';
import { CSRF_COOKIE, CSRF_HEADER } from '@/lib/csrf-field';
import { CSRF_TTL_SECONDS, mintCsrfToken, verifyCsrfSignature } from '@/lib/security/csrf-token';
import { dashboardRedirect } from '@/lib/dashboard-redirect';
import {
  isAuthPath,
  isPublicPath,
  isUnguarded,
  AFTER_SIGN_IN,
  RETURN_TO_PARAM,
  SIGN_IN_PATH,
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
import { securityHeaders } from '@/lib/security/headers';

/** The header the nonce travels to the render on. Read by `app/layout.tsx`. */
const NONCE_HEADER = 'x-nonce';

export default function proxy(request: NextRequest): NextResponse {
  const dev = process.env.NODE_ENV === 'development';
  const { pathname } = request.nextUrl;

  const nonce = createNonce();
  const jitsiOrigin = originOf(process.env['CALLS_JITSI_ORIGIN']);
  // Enforcing unless the chart's `cspReportOnly` says otherwise (TASK-109a2, q118).
  const reportOnly = cspReportOnly(process.env['CSP_REPORT_ONLY']);
  const csp = buildCsp(nonce, {
    dev,
    apiOrigin: originOf(process.env['NEXT_PUBLIC_API_URL']),
    socketOrigin: originOf(process.env['NEXT_PUBLIC_COLYSEUS_URL']),
    cdnOrigin: originOf(process.env['NEXT_PUBLIC_CDN_URL']),
    // P76: the gift checkout's card form, only where a publishable key exists.
    stripe: (process.env['NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY'] ?? '').length > 0,
    // TASK-104b: the Jitsi Meet origin the call screen frames, when configured.
    jitsiOrigin,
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
      ? (existing as string)
      : csrfSecret.length > 0
        ? mintCsrfToken(csrfSecret)
        : '';

  const redirect = redirectFor(request, pathname);
  const response = redirect ?? passThrough(request, nonce, csp, csrf);

  // Applied to a redirect as well as to a render: a 307 with no CSP is still a
  // response a browser renders something for, and an audit that finds one page
  // without the headers has found the whole set unreliable.
  response.headers.set(cspResponseHeader(reportOnly), csp);
  for (const [name, value] of Object.entries(securityHeaders({ dev, jitsiOrigin }))) {
    response.headers.set(name, value);
  }

  // Readable by script by definition — that is what makes it a *double*
  // submit. It grants nothing on its own.
  if (csrf.length > 0 && csrf !== existing) {
    response.cookies.set(
      CSRF_COOKIE,
      csrf,
      readableFlags({
        // The scheme, not the build mode: a `Secure` cookie over plain HTTP is
        // silently discarded. See `cookiesAreSecure`.
        secure: cookiesAreSecure(process.env['NEXT_PUBLIC_SITE_URL']),
        maxAge: CSRF_TTL_SECONDS,
      }),
    );
  }

  return response;
}

/**
 * Continue to the render, with the nonce visible to it.
 *
 * The nonce is put on the *request* headers as well as the response: the
 * request copy is what `headers()` returns inside a Server Component, and the
 * response copy is what the browser enforces against.
 */
function passThrough(request: NextRequest, nonce: string, csp: string, csrf: string): NextResponse {
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(NONCE_HEADER, nonce);
  // The canonical name, whichever the browser gets: this copy is what Next parses
  // to extract the nonce and stamp it onto its own tags. See `csp.ts`.
  requestHeaders.set(CSP_REQUEST_HEADER, csp);
  // So this render can put the token in a hidden field without waiting for the
  // browser to send the cookie back on a later request.
  if (csrf.length > 0) requestHeaders.set(CSRF_HEADER, csrf);

  return NextResponse.next({ request: { headers: requestHeaders } });
}

/** The redirect this request needs, or `null` to render it. */
function redirectFor(request: NextRequest, pathname: string): NextResponse | null {
  // TASK-309: a business alert's link, whoever is signed in here.
  const dashboard = dashboardRedirect(pathname, process.env['BUSINESS_SITE_URL']);
  if (dashboard !== null) return NextResponse.redirect(dashboard);

  if (isUnguarded(pathname)) return null;

  const hasSession = request.cookies.has(ACCESS_COOKIE);

  // Signed out, asking for something that needs a session.
  if (!hasSession && !isPublicPath(pathname)) {
    const url = request.nextUrl.clone();
    url.pathname = SIGN_IN_PATH;
    url.search = '';
    // So they land where they meant to. `safeReturnTo` validates it on the way
    // back out — an unvalidated `next` is an open redirect.
    url.searchParams.set(RETURN_TO_PARAM, `${pathname}${request.nextUrl.search}`);
    return NextResponse.redirect(url);
  }

  // Signed in, asking for a sign-in page. Sending them to the feed is kinder
  // than rendering a form that will refuse them.
  if (hasSession && isAuthPath(pathname)) {
    const url = request.nextUrl.clone();
    url.pathname = AFTER_SIGN_IN;
    url.search = '';
    return NextResponse.redirect(url);
  }

  return null;
}

export const config = {
  matcher: [
    {
      /*
       * Everything except the API, Next's own assets and the two files a
       * browser or a store fetches by convention. `api` is excluded because a
       * route handler sets its own headers and a redirect there would break a
       * BFF call; `.well-known` because the app-link files must be reachable
       * to a crawler with no session at all; `brand/` because a third party's
       * logo file (Canva's icon, TASK-234) must load even while the access
       * cookie has just expired, and is nobody's private page.
       */
      source:
        '/((?!api|_next/static|_next/image|\\.well-known|brand/|favicon.ico|icon.svg|apple-icon.png|icon-192.png|icon-512.png|robots.txt|sitemap.xml).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
