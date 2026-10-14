/**
 * P28 acceptance criterion: **CSP report-only clean on all pages** — and,
 * since TASK-109a, the evidence that the enforced policy breaks none of them.
 *
 * Loads every route this app serves and fails if the browser reports a single
 * Content-Security-Policy violation.
 *
 * ## Why `securitypolicyviolation` and not the console
 *
 * A CSP violation *also* prints to the console, but so does everything else,
 * and a console-scraping test goes stale the first time a library logs a
 * warning. The DOM event is the browser's structured report: it carries the
 * directive, the blocked URI and the disposition, so a failure message names
 * exactly which rule to fix.
 *
 * ## It needs no API
 *
 * Every route here renders for a signed-out visitor — that is the point of
 * `/` being public — and a page whose data fetch fails still renders its shell,
 * scripts and styles, which is what the policy governs.
 */

import { expect, test } from '@playwright/test';

import { collectCspViolations, describeViolations } from './support/csp.js';

/** Pull the nonce out of a policy header. At module scope: it captures nothing. */
function nonceOf(value: string | undefined): string {
  return /'nonce-([A-Za-z0-9+/=]+)'/u.exec(value ?? '')?.[1] ?? '';
}

/**
 * Every route the app serves to a signed-out visitor.
 *
 * `/search` is here for a reason beyond coverage: it is the first page in this
 * app with a route segment that Next reports as partially prerenderable, and a
 * prerendered shell is built with **no request** — so its bootstrap script would
 * carry no nonce and every view would report. `instant = false` in the root
 * layout is what prevents that, and this is the test that would notice if it
 * stopped.
 */
const ROUTES = [
  '/',
  '/search',
  // P51. The browse page; the group pages need seeded rows and are covered by groups.spec.ts.
  '/groups',
  '/search?q=tea&openNow=true&types=business',
  '/login',
  '/register',
  '/register/phone',
  '/verify-email',
  '/password/forgot',
  '/password/reset',
  // P30: the emailed-link pages and the two placeholders. Every one is reached
  // by somebody following a link from outside the app, which is exactly where a
  // policy violation would be least likely to be noticed.
  '/auth/verify-email/example-token-value-0123456789',
  '/auth/reset-password/example-token-value-0123456789',
  '/account/restore/example-token-value-0123456789',
  '/account/email/example-token-value-0123456789',
  '/i/11111111-2222-4333-8444-555555555555',
  '/play/11111111-2222-4333-8444-555555555555',
  // P85f: opened from a text message, which is squarely 'a link from outside'.
  '/survey',
  '/survey/thanks',
  // A 404 still renders a full document, with the same scripts and the same
  // policy, and is the page most likely to be forgotten.
  '/this-route-does-not-exist',
] as const;

test.describe('Content Security Policy', () => {
  for (const route of ROUTES) {
    test(`${route} reports no violations`, async ({ page }) => {
      const violations = await collectCspViolations(page);

      await page.goto(route, { waitUntil: 'networkidle' });
      // Hydration and any lazily-injected script happen after load; a check
      // that ran at `domcontentloaded` would miss exactly the violations a
      // nonce policy is most likely to produce.
      await page.waitForTimeout(1_000);

      expect(violations, describeViolations(route, violations)).toEqual([]);
    });
  }

  test('enforces the policy, with a nonce', async ({ page }) => {
    const response = await page.goto('/login');
    const headers = response?.headers() ?? {};
    const policy = headers['content-security-policy'];

    // Enforcing since TASK-109a (PRD §12 q118); Report-Only now means somebody
    // set CSP_REPORT_ONLY on the server, which this run never does.
    expect(policy, 'no Content-Security-Policy header').toBeDefined();
    expect(headers['content-security-policy-report-only']).toBeUndefined();
    expect(policy).toMatch(/'nonce-[A-Za-z0-9+/=]+'/u);
    expect(policy).toContain("'strict-dynamic'");
    expect(policy).toContain("object-src 'none'");
    expect(policy).toContain("frame-ancestors 'none'");
  });

  test('mints a different nonce for every request', async ({ page }) => {
    // A reused nonce is no nonce at all.
    const first = await page.goto('/login');
    const second = await page.goto('/register');

    expect(nonceOf(first?.headers()['content-security-policy'])).not.toBe(
      nonceOf(second?.headers()['content-security-policy']),
    );
  });

  test('carries the other security headers on every response', async ({ page }) => {
    const response = await page.goto('/');
    const headers = response?.headers() ?? {};

    expect(headers['x-frame-options']).toBe('DENY');
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    /*
     * `(self)` rather than `()` for the three capabilities that now have a
     * feature behind them — voice search and the "Near you" shelf (P83d), and
     * the door scanner's camera (P86c) — and still closed for everything else.
     * Asserted both ways, because this header is the thing that makes such a
     * feature fail *silently*: a denied capability takes the error path and
     * the control says "unavailable" on every browser with nothing naming the
     * cause.
     */
    expect(headers['permissions-policy']).toContain('geolocation=(self)');
    /*
     * TASK-104b: the camera and microphone are also delegated to the call
     * screen's Jitsi frame — its exact origin, and only when the server runs
     * with `CALLS_JITSI_ORIGIN` (ADR-157 §5).
     */
    const framed = originOfEnv(process.env['CALLS_JITSI_ORIGIN']);
    const grant = framed === undefined ? '(self)' : `(self "${framed}")`;
    expect(headers['permissions-policy']).toContain(`microphone=${grant}`);
    expect(headers['permissions-policy']).toContain(`camera=${grant}`);
    expect(headers['permissions-policy']).toContain('payment=()');
    expect(headers['permissions-policy']).toContain('display-capture=()');
    expect(headers['permissions-policy']).toContain('usb=()');
    expect(headers['cross-origin-opener-policy']).toBe('same-origin');
    // The framework and its version, told to anyone who asks.
    expect(headers['x-powered-by']).toBeUndefined();
  });
});

/** The origin the web server was given for the call frame, as `proxy.ts` reads it. */
function originOfEnv(value: string | undefined): string | undefined {
  if (value === undefined || value.length === 0) return undefined;
  try {
    return new URL(value).origin;
  } catch {
    return undefined;
  }
}
