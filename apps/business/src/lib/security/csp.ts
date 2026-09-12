/**
 * The Content-Security-Policy, built per request around a nonce.
 *
 * P28's policy with **one widening and one narrowing**, and both are argued
 * below because a CSP that nobody can explain is a CSP nobody dares tighten.
 *
 * ## Report-only, still
 *
 * The header name is `Content-Security-Policy-Report-Only` and the violations
 * land on `/api/csp-report`. The same posture the other two apps take: a policy
 * that breaks a page in production is worse than one that reports for a
 * release, and `e2e/csp.spec.ts` is what makes the reports get read. Flipping
 * to enforcing is a one-line change here plus `upgrade-insecure-requests`.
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

/** The header the response carries. Report-only until the policy has burned in. */
export const CSP_RESPONSE_HEADER = 'Content-Security-Policy-Report-Only' as const;

/**
 * The header name `proxy.ts` puts the policy on the *request* under, so a
 * Server Component can read the nonce Next generated for this render.
 */
export const CSP_REQUEST_HEADER = 'Content-Security-Policy' as const;

/** Kept for symmetry with the other two apps; both names are used above. */
export const CSP_HEADER = CSP_RESPONSE_HEADER;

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
}

/** A fresh nonce per request. 16 bytes is what the CSP spec's examples use. */
export function createNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

export function buildCsp(nonce: string, options: CspOptions): string {
  const { dev, apiOrigin, cdnOrigin, stripe = false } = options;

  const connect = [
    "'self'",
    apiOrigin,
    cdnOrigin,
    ...(stripe ? [STRIPE_API_ORIGIN] : []),
  ].filter(isPresent);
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

  return Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(' ')}`)
    .join('; ');

  /*
   * `upgrade-insecure-requests` is deliberately **absent while the policy is
   * Report-Only**, because a browser ignores it there and says so in the
   * console. Emitting a directive that cannot take effect is noise in every
   * developer's console and, worse, reads as protection that is not there. It
   * belongs with the switch to the enforcing header name.
   *
   * Nothing is lost meanwhile — HSTS already forces HTTPS at the transport
   * level in production, which is the stronger of the two mechanisms.
   */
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
