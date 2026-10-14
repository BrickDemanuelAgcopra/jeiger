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
  originOf,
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

  it('loads no remote image, font or media when no storage origin is configured', () => {
    expect(directives(production).get('img-src')).toEqual(["'self'", 'data:']);
    expect(directives(production).get('font-src')).toEqual(["'self'"]);
    expect(directives(production).get('media-src')).toBeUndefined();
  });

  it('admits the storage origin for images only (PRD §12 q447)', () => {
    // The moderation queue and the verification compare view draw signed
    // storage URLs the API chose; an enforced policy would blank them.
    const withCdn = directives(
      buildCsp('n', { dev: false, cdnOrigin: originOf('https://cdn.jeiger.com/media-public') }),
    );
    expect(withCdn.get('img-src')).toEqual(["'self'", 'data:', 'https://cdn.jeiger.com']);
    expect(withCdn.get('connect-src')).toEqual(["'self'"]);
    expect(withCdn.get('media-src')).toBeUndefined();
    expect(originOf('not a url')).toBeUndefined();
  });

  it('refuses plugins, framing and off-origin form posts', () => {
    const map = directives(production);
    expect(map.get('object-src')).toEqual(["'none'"]);
    expect(map.get('frame-ancestors')).toEqual(["'none'"]);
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

  it('grants no device capability', () => {
    const policy = securityHeaders({ dev: false })['Permissions-Policy'] ?? '';
    for (const capability of ['camera', 'geolocation', 'microphone', 'payment']) {
      expect(policy).toContain(`${capability}=()`);
    }
  });
});
