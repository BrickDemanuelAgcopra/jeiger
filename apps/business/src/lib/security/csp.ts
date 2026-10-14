/**
 * The Content-Security-Policy, built per request around a nonce.
 *
 * P28's policy with **one widening and one narrowing**, and both are argued
 * below because a CSP that nobody can explain is a CSP nobody dares tighten.
 *
 * ## Enforcing, with a rollback that needs no code change
 *
 * Shipped Report-Only at P31, as the other two apps did, and promoted at
 * TASK-109a (PRD §12 q118). Violations still land on `/api/csp-report`, and
 * the chart value `cspReportOnly`, released through deploy.yml, puts the
 * browser back on observation.
 *
 * ## The widening: Stripe (`PAY-1`)
 *
 * The billing screen renders Stripe Elements, which is the whole reason "no
 * card data touches JEIGER" is true of the architecture and not only of the
 * policy — the card is exchanged with Stripe **inside an iframe this origin
 * cannot read**. That needs exactly three additions and no more:
 *
 * - `https://js.stripe.com` in `script-src`, for Stripe.js itself. It is
 *   deliberately *not* covered by `'strict-dynamic'`: `loadStripe` appends the
 *   script tag from a nonced module, which `'strict-dynamic'` would already
 *   allow, but naming the host means a policy reader can see where the one
 *   third-party script comes from. Both mechanisms are present and the
 *   narrower one is the documented intent.
 * - `https://js.stripe.com` and `https://hooks.stripe.com` in `frame-src`,
 *   which is the iframe the card fields live in and the one 3-D Secure opens.
 * - `https://api.stripe.com` in `connect-src`, which is where the iframe
 *   tokenises.
 *
 * Nothing else is added. In particular `img-src` is untouched: Stripe's own
 * assets come from inside its frame, and widening `img-src` for a third party
 * is how a pixel ends up somewhere nobody meant.
 *
 * **When the publishable key is absent the widening is absent too.** A
 * deployment with no Stripe key renders no card form, and a policy that named
 * Stripe anyway would be three origins allowed for a feature that is off.
 *
 * ## The narrowing: no `media-src` beyond the CDN
 *
 * Unlike `apps/web` this surface plays nothing a user uploaded except its own
 * gallery, which is the CDN — so `media-src` is `'self'` plus the CDN and never
 * `blob:`. A dashboard has no need to play an object URL.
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
 * The header name `proxy.ts` puts the policy on the *request* under, so a
 * Server Component can read the nonce Next generated for this render.
 */
export const CSP_REQUEST_HEADER = 'Content-Security-Policy' as const;

export const CSP_REPORT_PATH = '/api/csp-report';

/** Stripe.js and the frames it opens. See the header. */
export const STRIPE_SCRIPT_ORIGIN = 'https://js.stripe.com';
export const STRIPE_FRAME_ORIGINS = ['https://js.stripe.com', 'https://hooks.stripe.com'] as const;
export const STRIPE_API_ORIGIN = 'https://api.stripe.com';

export interface CspOptions {
  /**
   * Development needs `'unsafe-eval'` — React rebuilds server error stacks in
   * the browser with `eval`, and without it every dev page reports. Neither
   * React nor Next uses `eval` in a production build.
   */
  readonly dev: boolean;
  /** The API origin the browser talks to directly, if any. */
  readonly apiOrigin?: string | undefined;
  /** The CDN serving product and gallery media (MED-*). */
  readonly cdnOrigin?: string | undefined;
  /**
   * True when this deployment has a Stripe publishable key.
   *
   * Off by default, so the three Stripe origins are absent from a policy that
   * has no card form to serve.
   */
  readonly stripe?: boolean | undefined;
  /**
   * `upgrade-insecure-requests`, on only when the policy enforces and the site
   * is served over HTTPS ({@link servedOverHttps}).
   */
  readonly upgradeInsecureRequests?: boolean | undefined;
}

/** A fresh nonce per request. 16 bytes is what the CSP spec's examples use. */
export function createNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

export function buildCsp(nonce: string, options: CspOptions): string {
  const { dev, apiOrigin, cdnOrigin, stripe = false } = options;

  const connect = ["'self'", apiOrigin, cdnOrigin, ...(stripe ? [STRIPE_API_ORIGIN] : [])].filter(
    isPresent,
  );
  const img = ["'self'", 'blob:', 'data:', cdnOrigin].filter(isPresent);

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
     * positions its switch thumb, the availability calendar sizes a column).
     * Splitting the two is what keeps this narrow: `style-src` above still
     * governs `<style>` elements with a nonce, so an injected style *block* is
     * reported. A style attribute cannot execute script, and
     * `frame-ancestors 'none'` covers the overlay attack.
     */
    'style-src-attr': ["'unsafe-inline'"],
    'img-src': img,
    'font-src': ["'self'"],
    'connect-src': connect,
    // See the header: no `blob:`. A dashboard plays its own gallery and
    // nothing else.
    'media-src': ["'self'", ...(cdnOrigin === undefined ? [] : [cdnOrigin])],
    'worker-src': ["'self'", 'blob:'],
    'manifest-src': ["'self'"],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'none'"],
    // `'none'` when Stripe is not configured, which is the point of the flag.
    'frame-src': stripe ? [...STRIPE_FRAME_ORIGINS] : ["'none'"],
    'report-uri': [CSP_REPORT_PATH],
  };

  const policy = Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(' ')}`)
    .join('; ');

  // HSTS already forces HTTPS at the transport level; this catches a stray
  // `http://` reference in markup before it is ever requested.
  return options.upgradeInsecureRequests === true ? `${policy}; upgrade-insecure-requests` : policy;
}

function isPresent(value: string | undefined): value is string {
  return value !== undefined && value.length > 0;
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
