/**
 * Collecting CSP violations from a page.
 *
 * Shared by `csp.spec.ts` (which walks the signed-out routes) and
 * `auth.spec.ts` (which is the only place a signed-in route is reachable).
 *
 * ## The structured event, never the console
 *
 * A violation also prints to the console, but so does everything else — and a
 * console-scraping check picks up *warnings* as well, which is how an
 * `upgrade-insecure-requests` notice was briefly read as a violation. The DOM
 * event carries the directive, the blocked URI and the source location, so a
 * failure names the rule to fix rather than a line of prose.
 */

import type { Page } from '@playwright/test';

export interface CspViolation {
  readonly directive: string;
  readonly blocked: string;
  readonly disposition: string;
  /** Where the offending code is — the only way to act on a violation. */
  readonly source: string;
}

/** Install the collector. Call **before** the first navigation. */
export async function collectCspViolations(page: Page): Promise<CspViolation[]> {
  const violations: CspViolation[] = [];

  await page.exposeFunction('jeigerCspViolation', (violation: CspViolation) => {
    violations.push(violation);
  });

  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      const detail = event as SecurityPolicyViolationEvent;
      (
        globalThis as unknown as { jeigerCspViolation: (v: CspViolation) => void }
      ).jeigerCspViolation({
        directive: detail.effectiveDirective || detail.violatedDirective,
        blocked: detail.blockedURI,
        disposition: detail.disposition,
        source: `${detail.sourceFile ?? '?'}:${detail.lineNumber}:${detail.columnNumber}`,
      });
    });
  });

  return violations;
}

/** A readable failure message naming every rule that fired. */
export function describeViolations(route: string, violations: readonly CspViolation[]): string {
  return `CSP violations on ${route}:\n${violations
    .map((v) => `  ${v.directive} blocked ${v.blocked} (${v.disposition})\n    at ${v.source}`)
    .join('\n')}`;
}
