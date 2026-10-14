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
 * So `connect-src` is `'self'` and there is no `media-src` and no `frame-src`
 * at all. `img-src` names one origin beyond this one: the storage origin the
 * moderation queue's media and the verification evidence load from, as
 * short-lived signed URLs the API chose (PRD §12 q447, TASK-109a) — the same
 * `NEXT_PUBLIC_CDN_URL` origin the other two apps admit.
 *
 * That is worth stating rather than leaving implicit: if a future console page
 * needs to fetch the API from the browser, widening this is the visible change
 * that says so — and the right answer will almost always be a route handler
 * instead, because the access token must stay in an `HttpOnly` cookie.
 *
 * ## Enforcing, with a rollback that needs no code change
 *
 * Shipped as `Content-Security-Policy-Report-Only` so a strict policy could be
 * rolled out without an outage, and promoted at TASK-109a (PRD §12 q118).
 * Violations still arrive at `/api/csp-report`, and {@link cspReportOnly} is
 * the one place the mode is decided — the chart value `cspReportOnly`,
 * released through deploy.yml, puts it back.
 */

/**
 * The header the **browser** is given: the enforcing one, since TASK-109a
 * (PRD §12 q118), as in the other two apps.
 */
export const CSP_ENFORCE_HEADER = 'Content-Security-Policy' as const;

/** The observe-only header, for {@link cspReportOnly}'s rollback. */
export const CSP_REPORT_ONLY_HEADER = 'Content-Security-Policy-Report-Only' as const;

/**
 * Whether this deployment observes rather than enforces: `CSP_REPORT_ONLY` set
 * to exactly `true`. The rollback, should an enforced policy break a screen in
 * production, is no code change: `cspReportOnly: true` on this deployable in
 * the chart's values (`infra/helm/jeiger`), released through deploy.yml, which
 * writes the variable into its ConfigMap (TASK-109a2). Violations reach
 * `report-uri` in both modes.
 */
export function cspReportOnly(value: string | undefined): boolean {
  return value === 'true';
}

/** The response header the policy goes out under. */
export function cspResponseHeader(
  reportOnly: boolean,
): typeof CSP_ENFORCE_HEADER | typeof CSP_REPORT_ONLY_HEADER {
  return reportOnly ? CSP_REPORT_ONLY_HEADER : CSP_ENFORCE_HEADER;
}

/**
 * Whether the site is served over HTTPS, which is when the policy may carry
 * `upgrade-insecure-requests`: on a plain-HTTP origin (a local run, the
 * Playwright suites) it would rewrite this origin's own requests to an `https`
 * nobody serves. An unset or unparseable URL is not HTTPS.
 */
export function servedOverHttps(siteUrl: string | undefined): boolean {
  if (siteUrl === undefined || siteUrl.length === 0) return false;
  try {
    return new URL(siteUrl).protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * The header the **renderer** is given, on the request.
 *
 * It must be the canonical, enforcing name whichever header the browser
 * receives: Next extracts the nonce by parsing `Content-Security-Policy` off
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
  /**
   * The storage origin signed media URLs point at (q447): the moderation
   * queue's media and the verification compare view. Absent, the console
   * loads no remote image at all.
   */
  readonly cdnOrigin?: string | undefined;
  /**
   * `upgrade-insecure-requests`, on only when the policy enforces and the site
   * is served over HTTPS ({@link servedOverHttps}).
   */
  readonly upgradeInsecureRequests?: boolean | undefined;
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
  const { dev, cdnOrigin } = options;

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
    // `data:` for the inline SVG icons the component library emits; the
    // storage origin for media under review and verification evidence (q447).
    'img-src': ["'self'", 'data:', ...(cdnOrigin === undefined ? [] : [cdnOrigin])],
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

  const policy = Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(' ')}`)
    .join('; ');

  // HSTS already forces HTTPS at the transport level; this catches a stray
  // `http://` reference in markup before it is ever requested.
  return options.upgradeInsecureRequests === true ? `${policy}; upgrade-insecure-requests` : policy;
}

/** The origin of a URL, or `undefined` when it is unset or malformed. */
export function originOf(url: string | undefined): string | undefined {
  if (url === undefined || url.length === 0) return undefined;
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}
