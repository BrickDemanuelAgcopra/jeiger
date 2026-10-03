/**
 * The security headers every response carries, beside the CSP.
 *
 * They live here rather than in `next.config.ts`'s `headers()` block because
 * the CSP has to be set in `proxy.ts` — it carries a per-request nonce — and
 * splitting the set across two files would leave two places to audit and one to
 * forget. `proxy.ts` applies both.
 *
 * Each one is a decision, so each one is argued:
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
  /**
   * TASK-104b · `SOC-3`: the Jitsi Meet origin the call screen frames, when
   * configured. It is granted the camera, the microphone, autoplay (the other
   * person's voice must play without a second press inside the frame) and
   * fullscreen — and nothing else: no screen capture, which no call offers.
   */
  readonly jitsiOrigin?: string | undefined;
}

export function securityHeaders(options: SecurityHeaderOptions): Record<string, string> {
  // A Permissions-Policy origin is a quoted string; an unset one grants nothing.
  const framed = options.jitsiOrigin === undefined ? '' : `"${options.jitsiOrigin}"`;
  const withFramed = framed.length === 0 ? '' : ` ${framed}`;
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
     * Deny by default, and grant a capability only once a feature uses it.
     *
     * Three have now shipped and are granted to **this origin alone**: the
     * microphone for `SRCH-2`'s voice search and geolocation for `SRCH-4`'s
     * "Near you" shelf (P83d), and the **camera** for `RSVP-3`'s door scanner
     * (P86c), which reads an attendee's QR at `/events/:id/door`. `(self)`
     * permits the API to be *called* here and nothing more — the browser still
     * asks the person, and all three controls only call it on a press, so no
     * prompt appears unasked. An embedded third party still gets none of them.
     *
     * This header is the thing that makes such a feature fail *silently*:
     * `getUserMedia` rejects and `getCurrentPosition` takes the error path, so
     * those controls would have shown "no microphone" and "location refused"
     * on every browser with nothing saying why. Found by reading the header,
     * not by a test — which is why `csp.spec.ts` asserts the grants **and**
     * that everything else stays closed.
     *
     * A profile photo is still a file input; the camera grant is the door's.
     *
     * TASK-104b: the call screen's Jitsi frame is the one embedded party that
     * gets any — the camera, the microphone, autoplay and fullscreen, named by
     * its exact origin and only once `CALLS_JITSI_ORIGIN` is set. Without the
     * delegation the frame's `allow` attribute is void and a call joins with
     * neither camera nor microphone, silently, the failure described above.
     */
    'Permissions-Policy': [
      'accelerometer=()',
      `autoplay=(${framed})`,
      `camera=(self${withFramed})`,
      'display-capture=()',
      'encrypted-media=()',
      `fullscreen=(self${withFramed})`,
      'geolocation=(self)',
      'gyroscope=()',
      `microphone=(self${withFramed})`,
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
  };

  if (!options.dev) {
    headers['Strict-Transport-Security'] =
      `max-age=${HSTS_MAX_AGE_SECONDS}; includeSubDomains; preload`;
  }

  return headers;
}
