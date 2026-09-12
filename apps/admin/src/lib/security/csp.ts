/**
 * The console's Content Security Policy, as a pure function of the nonce and
 * the mode.
 *
 * A module rather than a string inside `proxy.ts` for one reason: a policy
 * nobody can test is a policy nobody can change safely. `buildCsp` takes
 * everything it depends on as an argument and returns a string, so
 * `test/unit/csp.test.ts` asserts the directives that matter without booting
 * Next.
 *
 * ## It is strictly tighter than the consumer app's, because this app talks to
 * nobody
 *
 * `apps/web` has to allow `connect-src` to the API origin, the Colyseus socket
 * and the CDN, because its browser code calls all three. Nothing in this app
 * does: every read is a Server Component and every write is a Server Action or
 * a BFF route handler on this same origin, which is what the BFF pattern buys.
 * So `connect-src` is `'self'` and there is no `media-src`, no external
 * `img-src` and no `frame-src` at all.
 *
 * That is worth stating rather than leaving implicit: if a future console page
 * needs to fetch the API from the browser, widening this is the visible change
 * that says so — and the right answer will almost always be a route handler
 * instead, because the access token must stay in an `HttpOnly` cookie.
 *
 * ## Report-Only, deliberately, and it is an acceptance criterion
 *
 * Shipping `Content-Security-Policy-Report-Only` first is how a strict policy
 * is rolled out without an outage: violations arrive at `/api/csp-report` and
 * nothing breaks. {@link CSP_RESPONSE_HEADER} is the one place the mode is
 * decided, so promoting the policy to enforcing is a single edit with a test
 * that already covers it. PRD §12 carries when.
 */

/**
 * The header the **browser** is given. Report-Only; change this one constant to
 * enforce rather than observe.
 */
export const CSP_RESPONSE_HEADER = 'Content-Security-Policy-Report-Only' as const;

/**
 * The header the **renderer** is given, on the request.
 *
 * It must be the canonical, enforcing name even though the browser receives
 * Report-Only: Next extracts the nonce by parsing `Content-Security-Policy` off
 * the incoming request and stamping the value onto its own script and style
 * tags. Given only the Report-Only name it finds nothing, emits unnonced tags,
 * and every page reports a `script-src-elem` violation for Next's own chunks —
 * which is what `apps/web`'s `e2e/csp.spec.ts` caught in P28.
 *
 * So the two names are deliberately different, and this is the subtlety worth
 * knowing about nonce-based CSP in Next.
 */
export const CSP_REQUEST_HEADER = 'Content-Security-Policy' as const;

/** Where a violation is posted. Same-origin, so no third party sees the report. */
export const CSP_REPORT_PATH = '/api/csp-report';

export interface CspOptions {
  /**
   * Development needs `'unsafe-eval'` — React rebuilds server error stacks in
   * the browser with `eval`, and without it every dev page reports. Neither
   * React nor Next uses `eval` in a production build.
   */
  readonly dev: boolean;
}

/** A 128-bit nonce, base64. Fresh per request — a reused nonce is no nonce. */
export function createNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

/**
 * Build the policy for one request.
 *
 * `'strict-dynamic'` is what makes the nonce worth having: with it a browser
 * trusts scripts loaded *by* a nonced script and ignores host allow-lists
 * entirely, so a future third-party tag cannot be smuggled in by adding a
 * domain to a list somebody forgot to review.
 */
export function buildCsp(nonce: string, options: CspOptions): string {
  const { dev } = options;

  const directives: Record<string, readonly string[]> = {
    'default-src': ["'self'"],
    'script-src': [
      "'self'",
      `'nonce-${nonce}'`,
      "'strict-dynamic'",
      ...(dev ? ["'unsafe-eval'"] : []),
    ],
    /*
     * Styles are nonced in production and `'unsafe-inline'` in development.
     * Next injects its hot-reload stylesheet inline without a nonce, so a
     * strict style policy in dev reports on every page and teaches everyone to
     * ignore the reports — which is the failure mode a report-only rollout
     * exists to avoid.
     */
    'style-src': ["'self'", dev ? "'unsafe-inline'" : `'nonce-${nonce}'`],
    /*
     * Style **attributes** — `style="..."` on an element — separately from
     * style *elements*.
     *
     * A nonce cannot authorise an attribute; only `'unsafe-inline'` or a hash
     * of every value can, and the values here are computed at runtime (Radix
     * positions a switch thumb, React writes `display` on a collapsed section).
     * Splitting the two keeps it narrow: `style-src` above still governs
     * `<style>` elements with a nonce, so an injected style *block* is
     * reported. A style attribute cannot execute script, and this app renders
     * no user-supplied HTML at all — the audit viewer renders both sides of a
     * diff as escaped text, never as markup.
     */
    'style-src-attr': ["'unsafe-inline'"],
    // `data:` for the inline SVG icons the component library emits. No CDN,
    // because this console deliberately renders no user media — see
    // `next.config.ts`.
    'img-src': ["'self'", 'data:'],
    // `next/font` self-hosts every face, so no external font origin is needed.
    'font-src': ["'self'"],
    // See the header: the browser talks to this origin and nothing else.
    'connect-src': ["'self'"],
    'worker-src': ["'self'", 'blob:'],
    'manifest-src': ["'self'"],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    // A form that posts off-origin is how a phished credential leaves.
    'form-action': ["'self'"],
    // Clickjacking. `X-Frame-Options` says the same thing for older agents.
    'frame-ancestors': ["'none'"],
    'frame-src': ["'none'"],
    'report-uri': [CSP_REPORT_PATH],
  };

  /*
   * `upgrade-insecure-requests` is deliberately **absent while the policy is
   * Report-Only**, because a browser ignores it there and says so:
   *
   * > The Content Security Policy directive 'upgrade-insecure-requests' is
   * > ignored when delivered in a report-only policy.
   *
   * Emitting a directive that cannot take effect is noise in every developer's
   * console and, worse, reads as protection that is not there. It belongs with
   * the switch: when {@link CSP_RESPONSE_HEADER} becomes the enforcing name,
   * add it back here. HSTS already forces HTTPS in production meanwhile, which
   * is the stronger of the two mechanisms.
   */
  return Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(' ')}`)
    .join('; ');
}
