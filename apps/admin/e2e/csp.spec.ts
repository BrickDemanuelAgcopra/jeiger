/**
 * The CSP is clean across the console, and the guards behave.
 *
 * ## A policy is promoted on evidence, not on hope
 *
 * `lib/security/csp.ts` shipped `Content-Security-Policy-Report-Only` until
 * TASK-109a promoted it. This is the evidence: every screen is walked and every
 * `securitypolicyviolation` event is collected — the event fires for a blocked
 * resource as it did for a reported one, so the sweep still means the same.
 *
 * The structured DOM event, never the console — a console-scraping check picks
 * up *warnings* too, which is how an `upgrade-insecure-requests` notice was
 * briefly read as a violation in P28.
 */

import { expect, test } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import { collectCspViolations, describeViolations } from './support/csp';
import {
  apiIsUp,
  cleanUpAccounts,
  databaseIsLocal,
  relaxInternalMfa,
  restoreInternalMfa,
  seedStaff,
  STACK_REQUIRED,
  type StaffAccount,
} from './support/fixtures';

/* oxlint-disable no-await-in-loop -- each iteration navigates the same page. */

const PREFIX = 'p31csp';

const PAGES = [
  '/',
  '/users',
  '/system',
  '/system/feature-flags',
  '/system/global-settings',
  '/system/roles-permissions',
  '/system/audit-logs',
  '/system/health',
  '/system/maintenance',
  '/system/experiments',

  // One per P32 section, plus the three screens that render an image, a
  // `<textarea>` or a client-side chart-free grid — the shapes most likely to
  // need a directive the policy does not grant.
  '/profiles/field-catalog',
  '/profiles/media',
  '/locations/countries',
  '/businesses/all-pending-claimed',
  '/businesses/categories-services-amenities-attributes',
  '/businesses/products',
  '/home-feed/masonry-rules',
  '/home-feed/card-actions-likes-wishlists-ratings-gifts',
  '/content/reviews',
  '/content/photos-videos',
  '/subscriptions/entitlements',
  '/trust-safety/moderation-queue',
  '/notifications/templates',
  '/notifications/triggers',

  // P55 · one per community section, plus the scheme editor — the only new
  // screen with a client-side form per row, which is the shape most likely to
  // need a directive the policy does not grant.
  '/groups/all',
  '/groups/roles',
  '/events',
  '/events/cost-share-proposals',
  '/events/venue-bookings',
  '/rsvps-attendance/rsvps',

  // P74 · the Dating consoles' two form-heavy screens and the verification queue.
  '/dating/matching-rules',
  '/dating/travel-snooze-incognito',
  '/dating/share-date',
  '/trust-safety/verification',
  /*
   * P85e · the detection console is the new screen most likely to need a
   * directive the policy does not grant: per-row client forms and a JSON
   * textarea. The other two are read-mostly and are here because a page
   * nobody swept is a page whose first violation ships.
   */
  '/trust-safety/spam-fraud-deception',
  '/restaurants/surveys',
  '/users/elite-recognitions',
];

let admin: StaffAccount | undefined;
/** One sign-in per file — see `support/console.ts`. */
let session: readonly import('@playwright/test').Cookie[] = [];

test.beforeAll(async ({ browser }) => {
  /*
   * Registration and sign-in each cost an Argon2id hash, which is deliberately
   * expensive — the security control, not a slow implementation. Two of them
   * plus a first console render is comfortably past Playwright's 30-second
   * default for a hook, and a timeout here reads as "the console is broken"
   * rather than "the hash took eight seconds".
   */
  test.setTimeout(180_000);

  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  await relaxInternalMfa();
  admin = await seedStaff({ prefix: PREFIX, role: 'super_admin' });
  session = await sessionCookies(browser, admin);
});

test.afterAll(async () => {
  if (admin === undefined) return;
  await restoreInternalMfa();
  await cleanUpAccounts(PREFIX);
});

test('the sign-in page reports no violation', async ({ page }) => {
  const violations = await collectCspViolations(page);
  await page.goto('/login', { waitUntil: 'networkidle' });

  expect(violations, describeViolations('/login', violations)).toEqual([]);
});

test('the response carries the policy and the hardening headers', async ({ page }) => {
  const response = await page.goto('/login');
  const headers = response?.headers() ?? {};

  // Enforcing since TASK-109a (PRD §12 q118).
  expect(headers['content-security-policy-report-only']).toBeUndefined();
  const policy = headers['content-security-policy'] ?? '';
  expect(policy).toContain("object-src 'none'");
  expect(policy).toContain("frame-ancestors 'none'");
  expect(policy).toContain("connect-src 'self'");

  /*
   * Scoped to `script-src`, not the whole policy: `style-src-attr` is
   * deliberately `'unsafe-inline'` because a nonce cannot authorise an
   * attribute and the values are computed at runtime. `test/unit/csp.test.ts`
   * makes the same distinction, and a blanket assertion here would have failed
   * on a policy that is exactly as intended.
   */
  const scriptSrc = policy.split('; ').find((part) => part.startsWith('script-src ')) ?? '';
  expect(scriptSrc).not.toContain("'unsafe-inline'");
  expect(scriptSrc).not.toContain("'unsafe-eval'");

  expect(headers['x-frame-options']).toBe('DENY');
  expect(headers['x-content-type-options']).toBe('nosniff');
  // A staff console is never a search result — and this header covers the
  // redirect to `/login`, which has no HTML for a meta tag.
  expect(headers['x-robots-tag']).toContain('noindex');
  // The framework and its version are not something to announce.
  expect(headers['x-powered-by']).toBeUndefined();
});

test('a signed-out visitor is sent to sign in, with where they were going', async ({ page }) => {
  await page.goto('/system/audit-logs');

  await expect(page).toHaveURL(/\/login\?next=%2Fsystem%2Faudit-logs/u);
  await expect(page.getByRole('heading', { name: 'JEIGER Admin', level: 1 })).toBeVisible();
});

test('every console screen reports no violation', async ({ page }) => {
  test.skip(admin === undefined, STACK_REQUIRED);

  // Ten navigations, each waiting for the network to settle.
  test.setTimeout(120_000);

  const violations = await collectCspViolations(page);
  await useSession(page, session);

  for (const route of PAGES) {
    await page.goto(route, { waitUntil: 'networkidle' });
    expect(violations, describeViolations(route, violations)).toEqual([]);
  }
});

test('a path the catalogue does not know renders the not-found page', async ({ page }) => {
  test.skip(admin === undefined, STACK_REQUIRED);
  await useSession(page, session);

  // The catch-all renders "planned in TASK-###" only for a node feature map §40
  // actually lists. Anything else must be the not-found page, or every typo
  // becomes a page and a genuinely missing route becomes impossible to spot.
  // And clean under the enforced policy: PRD §12 q161 saw Next's not-found
  // boundary inject an un-nonced `<style>` in WebKit (TASK-109a).
  const violations = await collectCspViolations(page);
  const response = await page.goto('/system/not-a-section', { waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { name: /no such screen/iu })).toBeVisible();
  expect(violations, describeViolations('/system/not-a-section', violations)).toEqual([]);

  /*
   * **200, not 404**, and that is a Next limitation rather than a choice.
   *
   * Under `cacheComponents` the response is committed before the dynamic part
   * runs, so `notFound()` arrives too late to set the status — the same
   * behaviour `apps/web` measured on a missing listing and recorded as PRD §12
   * question 123. What ships is `X-Robots-Tag: noindex` on every response, which
   * is what a crawler acts on.
   *
   * Asserted rather than ignored, so the day Next fixes it this suite says so.
   */
  expect(response?.status()).toBe(200);
});

test('a section that was planned draws its console, not the panel that promised it', async ({
  page,
}) => {
  test.skip(admin === undefined, STACK_REQUIRED);
  await useSession(page, session);

  // Calls was the planned example (Kiosks before it) until TASK-104c built it.
  // Since TASK-107e no §40 node is planned (`nav.test.ts` pins the list empty),
  // so what is left to assert is that the promise went with the build.
  await page.goto('/social/calls');
  await expect(page.getByRole('heading', { name: 'Calls', level: 1 })).toBeVisible();
  await expect(page.getByText(/Not built yet/u)).toHaveCount(0);
});
