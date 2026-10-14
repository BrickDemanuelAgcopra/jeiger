/**
 * The Content Security Policy, as a pure function of the nonce and the mode.
 *
 * It is a module rather than a string inside `proxy.ts` for one reason: a
 * policy nobody can test is a policy nobody can change safely. `buildCsp` takes
 * everything it depends on as an argument and returns a string, so
 * `test/lib/csp.test.ts` asserts the directives that matter — `object-src`
 * is `'none'`, `frame-ancestors` is `'none'`, `script-src` never contains
 * `'unsafe-inline'` in production — without booting Next.
 *
 * ## Enforcing, with a rollback that needs no code change
 *
 * P28's criterion was "CSP report-only clean on all pages": the policy shipped
 * as `Content-Security-Policy-Report-Only` so a strict policy could be rolled
 * out without an outage. TASK-109a promoted it (PRD §12 q118). Violations
 * still arrive at `/api/csp-report`, and {@link cspReportOnly} is the one place
 * the mode is decided — the chart value `cspReportOnly`, released through
 * deploy.yml, puts it back.
 *
 * ## The nonce forces dynamic rendering, and that is a trade this app makes
 *
 * Next extracts the nonce from the CSP header during server rendering and
 * stamps it onto its own script tags. A statically prerendered shell is built
 * with no request, so its inline bootstrap script would carry no nonce and
 * would be reported on every view. This app is authenticated and personalised,
 * so every route is dynamic anyway — `"use cache"` caches *data* rather than
 * page shells (`lib/server/cached.ts`). ADR-035 states the alternative
 * (`experimental.sri`, hash-based) and why it is not taken yet.
 */

/**
 * The header the **browser** is given: the enforcing one, since TASK-109a
 * (PRD §12 q118). P28 shipped Report-Only so the policy could burn in; it did,
 * and the CSP sweeps (`e2e/csp.spec.ts`) are clean in both browsers.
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
 * Playwright suites) it would rewrite the page's own API calls to an `https`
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
 * which is exactly what `e2e/csp.spec.ts` caught.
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
  /** The API origin the browser talks to directly, if any. */
  readonly apiOrigin?: string | undefined;
  /** The Colyseus origin for the RPS room socket (P34+). */
  readonly socketOrigin?: string | undefined;
  /** The CDN serving media (MED-*). */
  readonly cdnOrigin?: string | undefined;
  /**
   * P76 · the gift checkout's Stripe Elements. On only when the deployment has
   * a publishable key: three origins allowed for a card form that is not
   * rendered is the "it was in the template" allowance an audit exists to find
   * (the business dashboard's rule, `apps/business/src/lib/security/csp.ts`).
   */
  readonly stripe?: boolean | undefined;
  /**
   * TASK-104b · `SOC-3`: the deployment's Jitsi Meet origin
   * (`CALLS_JITSI_ORIGIN`, the same host as `calls.jitsi.domain`). The call
   * screen embeds its room as a frame, so `frame-src` names it — and only
   * where it is configured. Its `external_api.js` needs no `script-src`
   * entry: a nonced bundle inserts it, which `'strict-dynamic'` admits.
   */
  readonly jitsiOrigin?: string | undefined;
  /**
   * `upgrade-insecure-requests`, on only when the policy enforces and the site
   * is served over HTTPS ({@link servedOverHttps}): a browser ignores it in a
   * Report-Only policy and says so in the console, and on a plain-HTTP origin
   * it would rewrite the page's own requests to an `https` nobody serves.
   */
  readonly upgradeInsecureRequests?: boolean | undefined;
}

/** Stripe.js itself; its card iframe and the 3-D Secure one; where the iframe tokenises. */
export const STRIPE_SCRIPT_ORIGIN = 'https://js.stripe.com';
export const STRIPE_FRAME_ORIGINS = ['https://js.stripe.com', 'https://hooks.stripe.com'] as const;
export const STRIPE_API_ORIGIN = 'https://api.stripe.com';

/** `ws://host` → `http://host`, `wss://host` → `https://host`; anything else unchanged. */
export function httpTwinOf(origin: string | undefined): string | undefined {
  if (origin === undefined) return undefined;
  if (origin.startsWith('wss://')) return `https://${origin.slice('wss://'.length)}`;
  if (origin.startsWith('ws://')) return `http://${origin.slice('ws://'.length)}`;
  return undefined;
}

/** A 128-bit nonce, base64. Fresh per request — a reused nonce is no nonce. */
export function createNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

/** Where GIPHY serves the GIFs `GET /chat-extras/gifs` resolves (P71 · q422). */
export const GIPHY_MEDIA = 'https://*.giphy.com';

/**
 * Build the policy for one request.
 *
 * `'strict-dynamic'` is what makes the nonce worth having: with it a browser
 * trusts scripts loaded *by* a nonced script and ignores host allow-lists
 * entirely, so a future third-party tag cannot be smuggled in by adding a
 * domain to a list somebody forgot to review.
 */
export function buildCsp(nonce: string, options: CspOptions): string {
  const { dev, apiOrigin, socketOrigin, cdnOrigin, stripe = false, jitsiOrigin } = options;

  // The socket origin twice: the Colyseus SDK match-makes over HTTP on the
  // same host before it upgrades, and `connect-src` matches by scheme — a
  // `wss:` source does not admit the `https:` POST that precedes it (P62).
  const connect = [
    "'self'",
    apiOrigin,
    socketOrigin,
    httpTwinOf(socketOrigin),
    cdnOrigin,
    ...(stripe ? [STRIPE_API_ORIGIN] : []),
  ].filter(isPresent);
  // Media comes from the CDN and from `blob:`/`data:` for a local preview of a
  // file the user has picked but not yet uploaded.
  //
  // GIPHY (P72, PRD §12 q422): a chat GIF is an `<img>` whose URL the API
  // resolved from the provider's id — `media.giphy.com`, `media0-4.giphy.com`
  // and `i.giphy.com` all serve them, so the subdomain wildcard and nothing
  // wider. `img-src` only: a GIF cannot run script.
  const img = ["'self'", 'blob:', 'data:', cdnOrigin, GIPHY_MEDIA].filter(isPresent);

  const directives: Record<string, readonly string[]> = {
    'default-src': ["'self'"],
    'script-src': [
      "'self'",
      `'nonce-${nonce}'`,
      "'strict-dynamic'",
      ...(stripe ? [STRIPE_SCRIPT_ORIGIN] : []),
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
     * positions its switch thumb, React writes `display` on a collapsed
     * section). Without this every signed-in page reports, which is how
     * `/settings` was caught — by the report collector, because the CSP spec
     * only walks routes a signed-out visitor can reach.
     *
     * Splitting the two is what keeps this narrow: `style-src` above still
     * governs `<style>` elements with a nonce, so an injected style *block* is
     * reported. A style attribute cannot execute script — the exposure is
     * presentational, and both routes by which user content could reach one are
     * already closed: `RichText` strips `style` from untrusted HTML, and
     * `frame-ancestors 'none'` covers the overlay attack. PRD §12 carries
     * whether to tighten this with hashes later.
     */
    'style-src-attr': ["'unsafe-inline'"],
    'img-src': img,
    // `next/font` self-hosts every face, so no external font origin is needed.
    'font-src': ["'self'"],
    'connect-src': connect,
    // `blob:` plays back a voice note the person has recorded but not yet sent
    // (P72); a sent one plays from its signed storage URL on the CDN origin.
    'media-src': ["'self'", 'blob:', ...(cdnOrigin === undefined ? [] : [cdnOrigin])],
    'worker-src': ["'self'", 'blob:'],
    'manifest-src': ["'self'"],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    // A form that posts off-origin is how a phished credential leaves.
    'form-action': ["'self'"],
    // Clickjacking. `X-Frame-Options` says the same thing for older agents.
    'frame-ancestors': ["'none'"],
    'frame-src': frameSources(stripe, jitsiOrigin),
    'report-uri': [CSP_REPORT_PATH],
  };

  const policy = Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(' ')}`)
    .join('; ');

  // HSTS already forces HTTPS at the transport level; this catches a stray
  // `http://` reference in markup before it is ever requested.
  return options.upgradeInsecureRequests === true ? `${policy}; upgrade-insecure-requests` : policy;
}

/** Every origin the app frames, or `'none'` when it frames nothing. */
function frameSources(stripe: boolean, jitsiOrigin: string | undefined): readonly string[] {
  const sources = [...(stripe ? STRIPE_FRAME_ORIGINS : []), jitsiOrigin].filter(isPresent);
  return sources.length === 0 ? ["'none'"] : sources;
}

function isPresent(value: string | undefined): value is string {
  return value !== undefined && value.length > 0;
}

/** The origin of a URL, or `undefined` if it is unset or unparseable. */
export function originOf(url: string | undefined): string | undefined {
  if (url === undefined || url.length === 0) return undefined;
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}
