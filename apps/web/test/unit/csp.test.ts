/**
 * The Content Security Policy — P28's third acceptance criterion, at the level
 * a unit test can reach.
 *
 * The end-to-end half ("CSP report-only clean on all pages") is
 * `e2e/csp.spec.ts`, which loads every route in a real browser and collects
 * violations. What is asserted here is the *policy itself*: that the directives
 * a reviewer would look for are present, and — more usefully — that the ones
 * that would quietly defeat it are absent.
 *
 * A policy nobody can test is a policy nobody can change safely, which is why
 * `buildCsp` takes everything it depends on as an argument.
 */

import { describe, expect, it } from 'vitest';

import {
  buildCsp,
  createNonce,
  CSP_REQUEST_HEADER,
  CSP_REPORT_PATH,
  CSP_ENFORCE_HEADER,
  CSP_REPORT_ONLY_HEADER,
  cspReportOnly,
  cspResponseHeader,
  GIPHY_MEDIA,
  httpTwinOf,
  originOf,
  servedOverHttps,
} from '@/lib/security/csp';
import { securityHeaders } from '@/lib/security/headers';

const PROD = { dev: false } as const;

/** Pull one directive's values out of a policy string. */
function directive(policy: string, name: string): string[] {
  const found = policy
    .split(';')
    .map((part) => part.trim())
    .find((part) => part === name || part.startsWith(`${name} `));

  if (found === undefined) return [];
  return found.split(/\s+/u).slice(1);
}

describe('buildCsp', () => {
  it('enforces by default, and observes only when told exactly `true`', () => {
    // TASK-109a promoted the policy (PRD §12 q118); the chart's
    // `cspReportOnly` writes `CSP_REPORT_ONLY=true`, the rollback (TASK-109a2).
    expect(cspResponseHeader(cspReportOnly(undefined))).toBe('Content-Security-Policy');
    expect(cspResponseHeader(cspReportOnly('false'))).toBe(CSP_ENFORCE_HEADER);
    expect(cspResponseHeader(cspReportOnly('1'))).toBe(CSP_ENFORCE_HEADER);
    expect(cspResponseHeader(cspReportOnly('true'))).toBe('Content-Security-Policy-Report-Only');
    expect(CSP_REPORT_ONLY_HEADER).toBe('Content-Security-Policy-Report-Only');
  });

  it('gives the renderer the canonical header name, so Next can find the nonce', () => {
    /*
     * The subtlety `e2e/csp.spec.ts` caught: Next parses
     * `Content-Security-Policy` off the *request* to extract the nonce. Given
     * only the Report-Only name it emits unnonced script tags and every page
     * reports a violation for Next's own chunks.
     */
    expect(CSP_REQUEST_HEADER).toBe('Content-Security-Policy');
    expect(CSP_REQUEST_HEADER).not.toBe(CSP_REPORT_ONLY_HEADER);
  });

  it('carries the nonce and `strict-dynamic` on scripts', () => {
    const policy = buildCsp('abc123', PROD);

    expect(directive(policy, 'script-src')).toContain("'nonce-abc123'");
    expect(directive(policy, 'script-src')).toContain("'strict-dynamic'");
  });

  it('never allows inline script in production', () => {
    // The single directive that would make the whole policy decorative.
    expect(directive(buildCsp('n', PROD), 'script-src')).not.toContain("'unsafe-inline'");
    expect(directive(buildCsp('n', PROD), 'script-src')).not.toContain("'unsafe-eval'");
  });

  it('allows `unsafe-eval` in development only', () => {
    // React rebuilds server error stacks in the browser with `eval`, so without
    // this every dev page reports and everyone learns to ignore the reports.
    expect(directive(buildCsp('n', { dev: true }), 'script-src')).toContain("'unsafe-eval'");
  });

  it('nonces styles in production and relaxes them in development', () => {
    expect(directive(buildCsp('n', PROD), 'style-src')).toContain("'nonce-n'");
    // Next injects its hot-reload stylesheet inline without a nonce.
    expect(directive(buildCsp('n', { dev: true }), 'style-src')).toContain("'unsafe-inline'");
  });

  it('forbids plugins, framing and off-origin form posts', () => {
    const policy = buildCsp('n', PROD);

    expect(directive(policy, 'object-src')).toEqual(["'none'"]);
    // Clickjacking.
    expect(directive(policy, 'frame-ancestors')).toEqual(["'none'"]);
    // A form posting off-origin is how a phished credential leaves.
    expect(directive(policy, 'form-action')).toEqual(["'self'"]);
    // `base-uri` unset would let an injected <base> retarget every relative URL.
    expect(directive(policy, 'base-uri')).toEqual(["'self'"]);
  });

  it('points reports at a same-origin collector', () => {
    expect(directive(buildCsp('n', PROD), 'report-uri')).toEqual([CSP_REPORT_PATH]);
    expect(CSP_REPORT_PATH.startsWith('/')).toBe(true);
  });

  it('admits the API, socket and CDN origins to `connect-src` and nothing else', () => {
    const policy = buildCsp('n', {
      dev: false,
      apiOrigin: 'https://api.jeiger.com',
      socketOrigin: 'wss://rps.jeiger.com',
      cdnOrigin: 'https://cdn.jeiger.com',
    });

    // The socket host twice (P62): the Colyseus SDK match-makes with an HTTPS
    // POST to the same host before the socket upgrades, and `connect-src`
    // matches by scheme.
    expect(directive(policy, 'connect-src')).toEqual([
      "'self'",
      'https://api.jeiger.com',
      'wss://rps.jeiger.com',
      'https://rps.jeiger.com',
      'https://cdn.jeiger.com',
    ]);
  });

  it('admits a plain ws:// socket host through its http:// twin, and nothing for no host', () => {
    expect(httpTwinOf('ws://localhost:2567')).toBe('http://localhost:2567');
    expect(httpTwinOf('wss://rps.jeiger.com')).toBe('https://rps.jeiger.com');
    expect(httpTwinOf('https://rps.jeiger.com')).toBeUndefined();
    expect(httpTwinOf(undefined)).toBeUndefined();
    const policy = buildCsp('n', { dev: false, socketOrigin: 'ws://localhost:2567' });
    expect(directive(policy, 'connect-src')).toEqual([
      "'self'",
      'ws://localhost:2567',
      'http://localhost:2567',
    ]);
  });

  it('admits GIPHY to `img-src` only, by its subdomain wildcard (P72, q422)', () => {
    const policy = buildCsp('n', PROD);

    expect(directive(policy, 'img-src')).toContain(GIPHY_MEDIA);
    expect(GIPHY_MEDIA).toBe('https://*.giphy.com');
    // A GIF is an image. Nothing else from that host may load or connect.
    for (const name of ['script-src', 'connect-src', 'media-src', 'default-src']) {
      expect(directive(policy, name).some((value) => value.includes('giphy'))).toBe(false);
    }
  });

  it('plays a recorded-but-unsent voice note from `blob:`, and media from the CDN', () => {
    const policy = buildCsp('n', { ...PROD, cdnOrigin: 'https://cdn.example.com' });

    expect(directive(policy, 'media-src')).toEqual(["'self'", 'blob:', 'https://cdn.example.com']);
  });

  it('omits an origin that is not configured rather than emitting an empty token', () => {
    // An empty entry in a directive is a parse error that browsers handle
    // inconsistently — some drop the directive entirely, which fails open.
    const policy = buildCsp('n', { dev: false });

    expect(directive(policy, 'connect-src')).toEqual(["'self'"]);
    expect(policy).not.toContain('  ');
  });

  it('keeps style *elements* nonce-only while allowing style attributes', () => {
    /*
     * The split is the point. A nonce cannot authorise a `style="..."`
     * attribute, and Radix and React both write them at runtime — so
     * `style-src-attr` is `'unsafe-inline'` and `style-src-elem` is not, which
     * means an injected `<style>` block is still reported.
     */
    const policy = buildCsp('n', PROD);

    expect(directive(policy, 'style-src-attr')).toEqual(["'unsafe-inline'"]);
    expect(directive(policy, 'style-src')).not.toContain("'unsafe-inline'");
  });

  it('loads fonts only from this origin, because `next/font` self-hosts them', () => {
    expect(directive(buildCsp('n', PROD), 'font-src')).toEqual(["'self'"]);
  });

  it('adds upgrade-insecure-requests only for an enforcing policy on an HTTPS site', () => {
    // A browser ignores it in a Report-Only policy, and on a plain-HTTP origin
    // (a local run, the Playwright suites) it would send the page's own
    // requests to an `https` nobody serves. The proxy decides; this holds both.
    expect(buildCsp('n', PROD)).not.toContain('upgrade-insecure-requests');
    expect(buildCsp('n', { dev: false, upgradeInsecureRequests: true })).toMatch(
      /; upgrade-insecure-requests$/u,
    );
    expect(servedOverHttps('https://jeiger.com')).toBe(true);
    for (const url of [undefined, '', 'http://localhost:3000', 'not a url']) {
      expect(servedOverHttps(url)).toBe(false);
    }
  });
});

/**
 * P76 · the gift checkout. Stripe Elements needs exactly three origins and gets
 * them only where the deployment has a publishable key — the business
 * dashboard's rule and its test, restated for the consumer site.
 */
describe('the Stripe widening', () => {
  const withStripe = buildCsp('NONCE', { dev: false, stripe: true });
  const withoutStripe = buildCsp('NONCE', { dev: false });

  it('adds Stripe.js to script-src only when asked', () => {
    expect(directive(withStripe, 'script-src')).toContain('https://js.stripe.com');
    expect(directive(withoutStripe, 'script-src')).not.toContain('https://js.stripe.com');
  });

  it('opens the card iframe and the 3-D Secure one, and only those', () => {
    expect(directive(withStripe, 'frame-src')).toEqual([
      'https://js.stripe.com',
      'https://hooks.stripe.com',
    ]);
    expect(directive(withoutStripe, 'frame-src')).toEqual(["'none'"]);
  });

  it('lets the iframe tokenise, and widens nothing else', () => {
    expect(directive(withStripe, 'connect-src')).toEqual(["'self'", 'https://api.stripe.com']);
    expect(directive(withoutStripe, 'connect-src')).toEqual(["'self'"]);
    expect(directive(withStripe, 'img-src')).toEqual(directive(withoutStripe, 'img-src'));
    expect(directive(withStripe, 'frame-ancestors')).toEqual(["'none'"]);
  });
});

describe('createNonce', () => {
  it('is unpredictable and never repeats', () => {
    const nonces = new Set(Array.from({ length: 500 }, () => createNonce()));
    expect(nonces.size).toBe(500);
  });

  it('is at least 128 bits, which is what makes guessing it infeasible', () => {
    // 16 bytes → 24 base64 characters including padding.
    expect(createNonce().length).toBeGreaterThanOrEqual(20);
  });
});

describe('originOf', () => {
  it('reduces a URL to its origin', () => {
    expect(originOf('https://cdn.jeiger.com/media-public/')).toBe('https://cdn.jeiger.com');
  });

  it('answers undefined for anything unusable, so the caller omits it', () => {
    expect(originOf(undefined)).toBeUndefined();
    expect(originOf('')).toBeUndefined();
    expect(originOf('not a url')).toBeUndefined();
  });
});

describe('the call screen’s frame (TASK-104b)', () => {
  const JITSI = 'https://meet.jeiger.test';

  it('names the Jitsi origin in frame-src, beside Stripe’s, and nothing when unset', () => {
    expect(directive(buildCsp('n', { ...PROD, jitsiOrigin: JITSI }), 'frame-src')).toEqual([JITSI]);
    expect(
      directive(buildCsp('n', { ...PROD, jitsiOrigin: JITSI, stripe: true }), 'frame-src'),
    ).toEqual(['https://js.stripe.com', 'https://hooks.stripe.com', JITSI]);
    expect(directive(buildCsp('n', PROD), 'frame-src')).toEqual(["'none'"]);
  });

  it('adds no script origin: the deployment’s script rides strict-dynamic', () => {
    const scripts = directive(buildCsp('n', { ...PROD, jitsiOrigin: JITSI }), 'script-src');
    expect(scripts).not.toContain(JITSI);
    expect(scripts).toContain("'strict-dynamic'");
  });

  it('delegates camera, microphone, autoplay and fullscreen to that origin alone', () => {
    const policy = securityHeaders({ dev: false, jitsiOrigin: JITSI })['Permissions-Policy'];
    const grants = Object.fromEntries(
      (policy ?? '').split(', ').map((entry) => entry.split('=') as [string, string]),
    );
    expect(grants['camera']).toBe(`(self "${JITSI}")`);
    expect(grants['microphone']).toBe(`(self "${JITSI}")`);
    expect(grants['fullscreen']).toBe(`(self "${JITSI}")`);
    expect(grants['autoplay']).toBe(`("${JITSI}")`);
    // Nothing a call does not use: no screen capture, no payment.
    expect(grants['display-capture']).toBe('()');
    expect(grants['payment']).toBe('()');
  });

  it('grants the frame nothing while no origin is configured', () => {
    const policy = securityHeaders({ dev: false })['Permissions-Policy'] ?? '';
    expect(policy).toContain('camera=(self)');
    expect(policy).toContain('microphone=(self)');
    expect(policy).toContain('autoplay=()');
    expect(policy).not.toContain('"');
  });
});
