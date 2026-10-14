/**
 * The Content-Security-Policy, exercised in a real browser.
 *
 * The unit test asserts what `buildCsp` *emits*; this asserts that nothing the
 * dashboard actually renders is refused by it. Those are different questions,
 * and the second is the one that decided the policy could be promoted from
 * Report-Only to enforcing (TASK-109a).
 *
 * ## Why the whole tree rather than one page
 *
 * A violation is per resource, not per policy: an inline style Radix writes on
 * a switch, a `blob:` an uploader creates, a font a component pulls. Each shows
 * up on the one screen that renders it, which is why this walks every section
 * rather than sampling.
 */

import { expect, test, type Cookie } from '@playwright/test';

import { sessionCookies, useSession } from './support/dashboard';
import { collectCspViolations, describeViolations } from './support/csp';
import {
  apiIsUp,
  claimAndApprove,
  cleanUp,
  databaseIsLocal,
  seedAccount,
  seedCategory,
  seedStaff,
  seedUnclaimedBusiness,
  STACK_REQUIRED,
  type Account,
} from './support/fixtures';

/* oxlint-disable no-await-in-loop -- each iteration navigates the same page. */

const PREFIX = 'p33csp';

/** One per section, plus the account screens. */
const SECTIONS = [
  '',
  '/listing',
  '/hours',
  '/media',
  '/products',
  '/products/new',
  '/venue',
  '/inbox',
  '/bookings',
  '/reviews',
  '/team',
  '/verification',
  '/billing',
  '/activity',
  '/settings',
  '/analytics',
];

const ACCOUNT_PAGES = ['/start', '/start/add', '/start/claim', '/security'];

let owner: Account | undefined;
let businessId = '';
let session: readonly Cookie[] = [];

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  const unique = Date.now().toString(36);
  const [account, operator, category] = await Promise.all([
    seedAccount(PREFIX),
    seedStaff(PREFIX, 'business_verification'),
    seedCategory(`${PREFIX}-cat-${unique}`),
  ]);

  const business = await seedUnclaimedBusiness({
    name: `${PREFIX} Shop ${unique}`,
    slug: `${PREFIX}-shop-${unique}`,
    categoryId: category.id,
  });

  await claimAndApprove({ claimant: account, operator, businessId: business.id });

  owner = account;
  businessId = business.id;
  session = await sessionCookies(browser, account);
});

test.afterAll(async () => {
  if (await databaseIsLocal()) await cleanUp(PREFIX);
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

  // The whole point of the nonce: no blanket inline allowance in production.
  const scriptSrc = policy.split('; ').find((part) => part.startsWith('script-src ')) ?? '';
  expect(scriptSrc).not.toContain("'unsafe-inline'");
  expect(scriptSrc).not.toContain("'unsafe-eval'");

  expect(headers['x-frame-options']).toBe('DENY');
  expect(headers['x-content-type-options']).toBe('nosniff');
  // A back office is never a search result — and this header covers the
  // redirect to `/login`, which has no HTML for a meta tag.
  expect(headers['x-robots-tag']).toContain('noindex');
  // The framework and its version are not something to announce.
  expect(headers['x-powered-by']).toBeUndefined();
});

test('a signed-out visitor is sent to sign in, with where they were going', async ({ page }) => {
  await page.goto('/start/add');

  await expect(page).toHaveURL(/\/login\?next=/u);
  // `safeReturnTo` validates it on the way *out*, which is where the
  // open-redirect bug class actually lives.
  expect(new URL(page.url()).searchParams.get('next')).toBe('/start/add');
});

test.describe('signed in', () => {
  test.beforeEach(() => {
    test.skip(owner === undefined, STACK_REQUIRED);
  });

  test('no dashboard screen reports a violation', async ({ page }) => {
    test.setTimeout(180_000);
    const violations = await collectCspViolations(page);
    await useSession(page, session);

    for (const suffix of SECTIONS) {
      const route = `/b/${businessId}${suffix}`;
      violations.length = 0;
      await page.goto(route, { waitUntil: 'networkidle' });
      expect(violations, describeViolations(route, violations)).toEqual([]);
    }
  });

  test('no account screen reports a violation', async ({ page }) => {
    test.setTimeout(120_000);
    const violations = await collectCspViolations(page);
    await useSession(page, session);

    for (const route of ACCOUNT_PAGES) {
      violations.length = 0;
      await page.goto(route, { waitUntil: 'networkidle' });
      expect(violations, describeViolations(route, violations)).toEqual([]);
    }
  });

  /*
   * ## Both of these assert the *page*, not the status code
   *
   * Under `cacheComponents` a route streams: the shell goes out before the
   * segment that calls `notFound()` has resolved, so the HTTP status is already
   * committed as 200 and cannot be changed. That is Next's documented
   * behaviour rather than a bug here, and the fact a visitor experiences is
   * which page they are looking at — so that is what is asserted. PRD §12
   * records it.
   */
  test('a path outside the navigation renders the 404, not a "planned" page', async ({ page }) => {
    /*
     * The catch-all is catalogue-driven: a section `src/lib/nav.ts` names
     * renders the task that builds it, and anything else renders the 404. A
     * catch-all that answered "planned in TASK-???" for every path would make a
     * genuinely missing route impossible to spot.
     */
    // And the 404 is clean under the enforced policy: q161 saw Next's error
    // boundary inject an un-nonced `<style>` here in WebKit (TASK-109a).
    const violations = await collectCspViolations(page);
    await useSession(page, session);
    await page.goto(`/b/${businessId}/not-a-section`, { waitUntil: 'networkidle' });

    await expect(page.getByRole('heading', { name: /no such screen/iu })).toBeVisible();
    expect(violations, describeViolations('a section 404', violations)).toEqual([]);
  });

  test('the last planned section is a real screen, not a "planned" page', async ({ page }) => {
    /*
     * The other half of the same rule. P93c built the last node the catalogue
     * had planned, so the half this used to show ("a planned section names the
     * task that builds it") has no subject; what is left to hold is that the
     * section it sampled now renders its own screen rather than the catch-all.
     */
    await useSession(page, session);
    await page.goto(`/b/${businessId}/developer`);

    await expect(page.getByRole('heading', { name: /^developer$/iu })).toBeVisible();
    await expect(page.getByTestId('developer-tabs')).toBeVisible();
    await expect(page.getByText(/TASK-093/u)).toHaveCount(0);
  });

  test('a listing this account does not work at renders the 404, not a refusal', async ({
    page,
  }) => {
    /*
     * 404 rather than 403 deliberately: "you do not have permission for this
     * business" would confirm that the id names a real listing, which is a
     * probe. A made-up uuid gets the same answer.
     */
    const violations = await collectCspViolations(page);
    await useSession(page, session);
    await page.goto('/b/11111111-1111-4111-8111-111111111111', { waitUntil: 'networkidle' });

    await expect(page.getByRole('heading', { name: /no such screen/iu })).toBeVisible();
    expect(violations, describeViolations('a listing 404', violations)).toEqual([]);
    // And nothing that says "forbidden" or names a permission.
    await expect(page.getByText(/permission\./u)).toHaveCount(0);
  });
});
