/**
 * `proxy.ts` — the network boundary (CLAUDE.md, Frontend: "`proxy.ts` (not
 * `middleware.ts`) for auth redirects and header hardening").
 *
 * Renamed from `middleware.ts` in Next 16 and running on the Node runtime. It
 * does four things and nothing else, because it runs on every request:
 *
 * 1. **Refuses an address outside `ADMIN_IP_ALLOWLIST`**, when one is set.
 * 2. **Mints a CSP nonce** and sets the policy. Next parses the header it sets
 *    and stamps the nonce onto its own script tags — there is no per-tag work
 *    to do in a layout.
 * 3. **Applies the security headers** (`lib/security/headers.ts`).
 * 4. **Redirects on the session cookie's presence**, and mints the CSRF token
 *    when a request arrives without a valid one.
 *
 * ## The allow-list answers 404, not 403
 *
 * A 403 confirms that a Super Admin console is running at this hostname, which
 * is the one fact somebody scanning for one is trying to learn. A 404 is what
 * an unrelated hostname would say. The difference costs nothing and removes the
 * console from a scan's results.
 *
 * It is checked **first**, before the nonce and before the cookie, so a refused
 * request does no work — and it is deliberately *not* an authorisation: see
 * `lib/ip-allowlist.ts`.
 *
 * ## It checks that a cookie exists, and never what it says
 *
 * The proxy does not verify the token, call the API, or read a claim. It is a
 * **routing** decision: send somebody with no session to the sign-in page
 * instead of rendering a shell that will fail its first data fetch.
 *
 * Authorisation happens twice more, and neither time is here: `(admin)/layout`
 * reads `GET /me/roles` and refuses anybody holding no internal role, and the
 * API re-runs `@AdminOnly()` plus `@RequiresPermission()` on every call. A
 * forged `jga_at` cookie therefore buys a rendered page frame whose every
 * request 401s — not access.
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
import { clientAddress, isAllowed, parseAllowlist } from '@/lib/ip-allowlist';
import {
  AFTER_SIGN_IN,
  isAuthPath,
  isPublicPath,
  isUnguarded,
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
import { CSRF_TTL_SECONDS, mintCsrfToken, verifyCsrfSignature } from '@/lib/security/csrf-token';
import { securityHeaders } from '@/lib/security/headers';

/** The header the nonce travels to the render on. Read by `app/layout.tsx`. */
const NONCE_HEADER = 'x-nonce';

/**
 * Parsed once per process rather than per request.
 *
 * The value cannot change without a restart — it is an environment variable —
 * and parsing a list of CIDRs on every request to reach the same answer is
 * work on the hottest path in the app. A malformed entry is logged here, once,
 * for the same reason: a warning printed on every request is a warning nobody
 * reads.
 */
let allowlist: ReturnType<typeof parseAllowlist> | undefined;

function currentAllowlist(): ReturnType<typeof parseAllowlist> {
  if (allowlist !== undefined) return allowlist;

  const parsed = parseAllowlist(process.env['ADMIN_IP_ALLOWLIST']);
  if (parsed.invalid.length > 0) {
    // The entries, not the addresses that failed against them: this is a
    // configuration error and naming it is the point.
    console.warn(
      `ADMIN_IP_ALLOWLIST: ignoring ${parsed.invalid.length} unparseable entr${
        parsed.invalid.length === 1 ? 'y' : 'ies'
      }: ${parsed.invalid.join(', ')}`,
    );
  }

  allowlist = parsed;
  return parsed;
}

export default function proxy(request: NextRequest): NextResponse {
  const dev = process.env.NODE_ENV === 'development';
  const { pathname } = request.nextUrl;

  // Before anything else, and before any work. See the header for why 404.
  if (!isAllowed(clientAddress(request.headers), currentAllowlist())) {
    return new NextResponse(null, { status: 404 }) as NextResponse;
  }

  const nonce = createNonce();
  // Enforcing unless the chart's `cspReportOnly` says otherwise (TASK-109a2, q118).
  const reportOnly = cspReportOnly(process.env['CSP_REPORT_ONLY']);
  const csp = buildCsp(nonce, {
    dev,
    cdnOrigin: originOf(process.env['NEXT_PUBLIC_CDN_URL']),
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

  // Applied to a redirect as well as to a render: a 307 with no CSP is still a
  // response a browser renders something for, and an audit that finds one page
  // without the headers has found the whole set unreliable.
  response.headers.set(cspResponseHeader(reportOnly), csp);
  for (const [name, value] of Object.entries(securityHeaders({ dev }))) {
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
  // The canonical name, not the Report-Only one: this copy is what Next parses
  // to extract the nonce and stamp it onto its own tags. See `csp.ts`.
  requestHeaders.set(CSP_REQUEST_HEADER, csp);
  // So this render can put the token in a hidden field without waiting for the
  // browser to send the cookie back on a later request.
  if (csrf.length > 0) requestHeaders.set(CSRF_HEADER, csrf);

  return NextResponse.next({ request: { headers: requestHeaders } });
}

/** The redirect this request needs, or `null` to render it. */
function redirectFor(request: NextRequest, pathname: string): NextResponse | null {
  if (isUnguarded(pathname)) return null;

  const hasSession = request.cookies.has(ACCESS_COOKIE);

  // Signed out, asking for anything but the sign-in page — which here is
  // everything else, including a path that does not exist. See `lib/routes.ts`.
  if (!hasSession && !isPublicPath(pathname)) {
    const url = request.nextUrl.clone();
    url.pathname = SIGN_IN_PATH;
    url.search = '';
    // So they land where they meant to. `safeReturnTo` validates it on the way
    // back out — an unvalidated `next` is an open redirect.
    url.searchParams.set(RETURN_TO_PARAM, `${pathname}${request.nextUrl.search}`);
    return NextResponse.redirect(url);
  }

  // Signed in, asking for the sign-in page. The dashboard is kinder than a form
  // that will refuse them.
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
       * Everything except the API routes and Next's own assets. `api` is
       * excluded because a route handler sets its own headers and a redirect
       * there would break a BFF call mid-flight.
       *
       * There is no `.well-known` exclusion and no `robots.txt`: this app
       * claims no app links and is served with `X-Robots-Tag: noindex` on every
       * response, so there is nothing here a crawler should reach.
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
