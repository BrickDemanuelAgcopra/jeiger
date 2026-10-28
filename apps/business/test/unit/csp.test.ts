/**
 * The console's Content Security Policy and security headers.
 *
 * A policy nobody can test is a policy nobody can change safely, and this one
 * is deliberately **tighter** than the consumer app's — `connect-src 'self'`,
 * no CDN, no frames — because every read here is a Server Component and every
 * write is a Server Action or a route handler on this same origin. A future
 * edit that widened it would be a change worth noticing, so the narrowness is
 * asserted rather than assumed.
 */

import { describe, expect, it } from 'vitest';

import {
  buildCsp,
  createNonce,
  CSP_REPORT_PATH,
  CSP_REQUEST_HEADER,
  CSP_ENFORCE_HEADER,
  CSP_REPORT_ONLY_HEADER,
  cspReportOnly,
  cspResponseHeader,
  servedOverHttps,
} from '../../src/lib/security/csp';
import { securityHeaders } from '../../src/lib/security/headers';

/** The directives of a policy string, as a map. */
function directives(policy: string): Map<string, string[]> {
  return new Map(
    policy.split('; ').map((part) => {
      const [name, ...values] = part.split(' ');
      return [name ?? '', values];
    }),
  );
}

const production = buildCsp('NONCE', { dev: false });
const development = buildCsp('NONCE', { dev: true });

describe('the header names', () => {
  it('enforces by default, and observes only when told exactly `true`', () => {
    // TASK-109a promoted the policy (PRD §12 q118); the chart's
    // `cspReportOnly` writes `CSP_REPORT_ONLY=true`, the rollback (TASK-109a2).
    expect(cspResponseHeader(cspReportOnly(undefined))).toBe('Content-Security-Policy');
    expect(cspResponseHeader(cspReportOnly('false'))).toBe(CSP_ENFORCE_HEADER);
    expect(cspResponseHeader(cspReportOnly('1'))).toBe(CSP_ENFORCE_HEADER);
    expect(cspResponseHeader(cspReportOnly('true'))).toBe('Content-Security-Policy-Report-Only');
    expect(CSP_REPORT_ONLY_HEADER).toBe('Content-Security-Policy-Report-Only');
  });

  it('gives the renderer the canonical name, which is the subtle part', () => {
    /*
     * Next extracts the nonce by parsing `Content-Security-Policy` off the
     * incoming request. Given only the Report-Only name it finds nothing, emits
     * unnonced tags, and every page reports a violation for Next's own chunks —
     * which is what `apps/web`'s CSP spec caught in P28.
     */
    expect(CSP_REQUEST_HEADER).toBe('Content-Security-Policy');
    expect(CSP_REQUEST_HEADER).not.toBe(CSP_REPORT_ONLY_HEADER);
  });

  it('collects violations same-origin, so no third party sees them', () => {
    expect(CSP_REPORT_PATH).toBe('/api/csp-report');
    expect(directives(production).get('report-uri')).toEqual([CSP_REPORT_PATH]);
  });
});

describe('the production policy', () => {
  it('never allows inline script', () => {
    const script = directives(production).get('script-src') ?? [];
    expect(script).not.toContain("'unsafe-inline'");
    expect(script).not.toContain("'unsafe-eval'");
    expect(script).toContain("'nonce-NONCE'");
    // With `strict-dynamic` a browser trusts what a nonced script loads and
    // ignores host allow-lists, so a third-party tag cannot be smuggled in by
    // adding a domain somebody forgot to review.
    expect(script).toContain("'strict-dynamic'");
  });

  it('nonces styles rather than allowing them inline', () => {
    expect(directives(production).get('style-src')).toEqual(["'self'", "'nonce-NONCE'"]);
  });

  it('allows style attributes, and only attributes', () => {
    // A nonce cannot authorise an attribute, and the values are computed at
    // runtime. This console renders no user-supplied HTML at all — the audit
    // viewer renders both sides of a diff as escaped text — so the exposure is
    // presentational and `frame-ancestors 'none'` covers the overlay attack.
    expect(directives(production).get('style-src-attr')).toEqual(["'unsafe-inline'"]);
  });

  it('talks to this origin and nowhere else', () => {
    // The property that differs from `apps/web`: the browser never calls the
    // API directly, because the BFF pattern keeps the token in an HttpOnly
    // cookie. Widening this would be the visible change that says otherwise.
    expect(directives(production).get('connect-src')).toEqual(["'self'"]);
  });

  it('loads images only from this origin, a blob or a data URI', () => {
    /*
     * Unlike `apps/admin`, this surface renders user media — a product photo, a
     * gallery image — so `img-src` carries `blob:` for a local preview and the
     * CDN origin when one is configured. `data:` is Next's own inline
     * placeholder. What it does **not** carry is a third party: Stripe's assets
     * come from inside its own frame, and widening `img-src` for one is how a
     * pixel ends up somewhere nobody meant.
     */
    expect(directives(production).get('img-src')).toEqual(["'self'", 'blob:', 'data:']);
    expect(directives(production).get('font-src')).toEqual(["'self'"]);
    // `'self'` and no `blob:`: this app plays its own gallery and nothing else.
    expect(directives(production).get('media-src')).toEqual(["'self'"]);
  });

  it('names the CDN in img-src and connect-src when one is configured', () => {
    const withCdn = buildCsp('NONCE', { dev: false, cdnOrigin: 'https://cdn.example' });
    expect(directives(withCdn).get('img-src')).toContain('https://cdn.example');
    expect(directives(withCdn).get('connect-src')).toContain('https://cdn.example');
  });

  it('refuses plugins, framing and off-origin form posts', () => {
    const map = directives(production);
    expect(map.get('object-src')).toEqual(["'none'"]);
    expect(map.get('frame-ancestors')).toEqual(["'none'"]);
    // `'none'` with no Stripe key — see the Stripe block below.
    expect(map.get('frame-src')).toEqual(["'none'"]);
    // A form that posts off-origin is how a phished credential leaves.
    expect(map.get('form-action')).toEqual(["'self'"]);
    expect(map.get('base-uri')).toEqual(["'self'"]);
  });

  it('adds upgrade-insecure-requests only for an enforcing policy on an HTTPS site', () => {
    // A browser ignores it in a Report-Only policy, and on a plain-HTTP origin
    // (a local run, the Playwright suites) it would send the page's own
    // requests to an `https` nobody serves. The proxy decides; this holds both.
    expect(production).not.toContain('upgrade-insecure-requests');
    expect(buildCsp('n', { dev: false, upgradeInsecureRequests: true })).toMatch(
      /; upgrade-insecure-requests$/u,
    );
    expect(servedOverHttps('https://jeiger.com')).toBe(true);
    for (const url of [undefined, '', 'http://localhost:3000', 'not a url']) {
      expect(servedOverHttps(url)).toBe(false);
    }
  });
});

describe('the development policy', () => {
  it('allows eval and inline styles, which production does not', () => {
    // React rebuilds server error stacks with `eval` and Next injects its
    // hot-reload stylesheet without a nonce. Without these every dev page
    // reports, which teaches everyone to ignore the reports.
    expect(directives(development).get('script-src')).toContain("'unsafe-eval'");
    expect(directives(development).get('style-src')).toEqual(["'self'", "'unsafe-inline'"]);
  });
});

describe('createNonce', () => {
  it('is fresh every time — a reused nonce is no nonce', () => {
    const nonces = new Set(Array.from({ length: 50 }, () => createNonce()));
    expect(nonces.size).toBe(50);
  });

  it('is 128 bits of base64', () => {
    expect(createNonce()).toMatch(/^[A-Za-z0-9+/]{22}==$/u);
  });
});

describe('the security headers', () => {
  it('keeps the console out of search results, including on a redirect', () => {
    // The header covers a 307 to `/login`, which has no HTML for a meta tag.
    // `noarchive` matters as much as `noindex`: a cached support dossier
    // outliving the session that rendered it is the outcome worth preventing.
    const robots = securityHeaders({ dev: false })['X-Robots-Tag'];
    expect(robots).toContain('noindex');
    expect(robots).toContain('noarchive');
  });

  it('refuses framing and sniffing', () => {
    const headers = securityHeaders({ dev: false });
    expect(headers['X-Frame-Options']).toBe('DENY');
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
  });

  it('sets HSTS in production and not in development', () => {
    // A browser that receives HSTS on `http://localhost` refuses plain HTTP to
    // localhost for two years — for every project on the machine.
    expect(securityHeaders({ dev: false })['Strict-Transport-Security']).toContain('max-age=');
    expect(securityHeaders({ dev: true })['Strict-Transport-Security']).toBeUndefined();
  });

  it('grants no device capability but geolocation, to this origin only', () => {
    const policy = securityHeaders({ dev: false })['Permissions-Policy'] ?? '';
    for (const capability of ['camera', 'microphone', 'payment']) {
      expect(policy).toContain(`${capability}=()`);
    }
    // TASK-195b: Add a business's "Use my current location".
    expect(policy).toContain('geolocation=(self)');
  });
});

/**
 * `PAY-1`'s widening, and the fact that it is conditional.
 *
 * Stripe Elements needs exactly three origins and gets exactly three. A
 * deployment with no publishable key renders no card form, and a policy that
 * named Stripe anyway would be three origins allowed for a feature that is off
 * — which is the kind of "it was in the template" allowance a CSP audit exists
 * to find.
 */
describe('the Stripe widening', () => {
  const withStripe = directives(buildCsp('NONCE', { dev: false, stripe: true }));
  const withoutStripe = directives(buildCsp('NONCE', { dev: false, stripe: false }));

  it('adds Stripe.js to script-src and nothing else to it', () => {
    expect(withStripe.get('script-src')).toContain('https://js.stripe.com');
    expect(withoutStripe.get('script-src')).not.toContain('https://js.stripe.com');
  });

  it('opens the card iframe and the 3-D Secure one, and only those', () => {
    expect(withStripe.get('frame-src')).toEqual([
      'https://js.stripe.com',
      'https://hooks.stripe.com',
    ]);
    expect(withoutStripe.get('frame-src')).toEqual(["'none'"]);
  });

  it('lets the iframe tokenise, and does not widen connect-src further', () => {
    expect(withStripe.get('connect-src')).toEqual(["'self'", 'https://api.stripe.com']);
    expect(withoutStripe.get('connect-src')).toEqual(["'self'"]);
  });

  it('does not widen img-src for Stripe', () => {
    // Stripe's assets come from inside its frame. See the header.
    expect(withStripe.get('img-src')).toEqual(withoutStripe.get('img-src'));
  });

  it('leaves frame-ancestors at none either way', () => {
    // Framing *this* app is the clickjacking direction, and Stripe needs none
    // of it — the iframe goes the other way.
    expect(withStripe.get('frame-ancestors')).toEqual(["'none'"]);
  });
});
