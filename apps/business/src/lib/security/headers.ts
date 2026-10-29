/**
 * The security headers every response carries, beside the CSP.
 *
 * They live here rather than in `next.config.ts`'s `headers()` block because
 * the CSP has to be set in `proxy.ts` — it carries a per-request nonce — and
 * splitting the set across two files would leave two places to audit and one to
 * forget. `proxy.ts` applies both.
 *
 * Each one is a decision, so each one is argued. The set is the consumer app's
 * plus one — `X-Robots-Tag` — because this surface must never be indexed and
 * `apps/web`'s must. The *listing* is the thing that wants indexing, and it is
 * rendered by the consumer app; what is here is the back office that edits it.
 */

/** Two years, with subdomains, preload-eligible. */
const HSTS_MAX_AGE_SECONDS = 63_072_000;

export interface SecurityHeaderOptions {
  /**
   * HSTS is omitted in development.
   *
   * A browser that receives it on `http://localhost` will refuse plain HTTP to
   * localhost for two years — for *every* project on the machine, not just this
   * one. That is a hard-to-diagnose foot-gun and the header buys nothing on a
   * loopback address.
   */
  readonly dev: boolean;
}

export function securityHeaders(options: SecurityHeaderOptions): Record<string, string> {
  const headers: Record<string, string> = {
    /*
     * Clickjacking, for agents that predate `frame-ancestors`. The CSP says the
     * same thing and wins where both are understood; this costs one header and
     * covers the rest.
     */
    'X-Frame-Options': 'DENY',

    /*
     * Stops a browser from re-interpreting a response as a type it did not
     * claim — the reason an uploaded "image" that is really HTML cannot run as
     * a page. The media pipeline already validates magic bytes (MED-*); this is
     * the same rule stated at the edge.
     */
    'X-Content-Type-Options': 'nosniff',

    /*
     * A JEIGER URL can name an event, a profile or an invitation. Sending the
     * full path to a third party as a referrer would leak which one somebody
     * was looking at; the origin alone is enough for analytics that deserve it.
     */
    'Referrer-Policy': 'strict-origin-when-cross-origin',

    /*
     * Deny by default and grant per feature, because a blanket grant here is
     * a permission prompt nobody asked for. Geolocation is the one grant, to
     * this origin only: Add a business's "Use my current location" fills the
     * map pin from where the owner is standing (TASK-195b), which needs no
     * geocoding provider.
     */
    'Permissions-Policy': [
      'accelerometer=()',
      'autoplay=()',
      'camera=()',
      'display-capture=()',
      'encrypted-media=()',
      'fullscreen=(self)',
      'geolocation=(self)',
      'gyroscope=()',
      'microphone=()',
      'payment=()',
      'usb=()',
    ].join(', '),

    /*
     * Cross-origin isolation, one step short of COEP.
     *
     * `same-origin` on the opener severs `window.opener` for anything this app
     * opens, which is what makes a `target="_blank"` link to an external site
     * unable to navigate the tab it came from. `same-site` on the resource
     * policy keeps another origin from embedding this app's responses as
     * subresources. COEP is deliberately absent: it would break `next/image`
     * against a CDN that does not send CORP, and it buys nothing until this app
     * wants `SharedArrayBuffer`.
     */
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-site',

    /*
     * A back office is never a search result.
     *
     * `robots.txt` is a request a crawler may honour; this header is applied to
     * every response including the redirect to the sign-in page, and it covers
     * the case `robots.txt` cannot — a URL somebody pasted into a tool that
     * fetches and indexes links. `noarchive` matters as much as `noindex`: a
     * cached copy of an inbox thread or an invoice outliving the session that
     * rendered it is the outcome worth preventing.
     *
     * It is here rather than in a `metadata.robots` block because a `<meta>`
     * tag is only seen by something that parses the HTML, and a 307 to
     * `/login` has none.
     */
    'X-Robots-Tag': 'noindex, nofollow, noarchive, nosnippet',
  };

  if (!options.dev) {
    headers['Strict-Transport-Security'] =
      `max-age=${HSTS_MAX_AGE_SECONDS}; includeSubDomains; preload`;
  }

  return headers;
}
