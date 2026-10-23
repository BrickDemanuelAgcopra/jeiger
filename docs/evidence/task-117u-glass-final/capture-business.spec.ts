/**
 * TASK-117u4 (darker orange + glass on every page, business) evidence: screenshots, not a test. Never run
 * in CI. Adapted from `task-117u-business/capture.spec.ts`, which took the
 * matching `before/` shots from origin/main (1301b1ae).
 *
 * Kept here rather than in `apps/business/e2e` so no suite picks it up. To run
 * it, copy it to `apps/business/e2e/zz-capture-117u4.spec.ts`, serve a build on
 * :3151, export DATABASE_URL / REDIS_URL / DATABASE_SSL_CA_PATH, then
 *
 *   BUSINESS_E2E_PORT=3151 pnpm exec playwright test e2e/zz-capture-117u4.spec.ts --project=chromium
 *
 * Seeds one owner and one approved listing (two products, one inbox thread),
 * captures the overview and products screens at desktop 1440×900 and phone
 * 390×844@2x in the OS dark and light preference, and removes everything it
 * created.
 */

import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Cookie } from '@playwright/test';

import { sessionCookies } from './support/dashboard';
import {
  apiIsUp,
  claimAndApprove,
  cleanUp,
  cleanUpInboxThreads,
  databaseIsLocal,
  plantInboxThread,
  seedAccount,
  seedCategory,
  seedStaff,
  seedUnclaimedBusiness,
  STACK_REQUIRED,
} from './support/fixtures';

/* oxlint-disable no-await-in-loop -- one shot after another on purpose. */

const PREFIX = 'p117g4shot';
// TASK-117v: `CAPTURE_OUT` points a re-capture elsewhere (docs/evidence/task-117v/after).
const OUT =
  process.env['CAPTURE_OUT'] ??
  join(
    fileURLToPath(new URL('../../../docs/evidence/task-117u-glass-final/', import.meta.url)),
    'after',
  );

const VIEWPORTS = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, isMobile: false },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true },
} as const;
const SCHEMES = ['dark', 'light'] as const;

let businessId = '';
let session: readonly Cookie[] = [];

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;
  await cleanUp(PREFIX);

  const unique = Date.now().toString(36);
  const [owner, operator, category] = await Promise.all([
    seedAccount(PREFIX),
    seedStaff(PREFIX, 'business_verification'),
    seedCategory(`${PREFIX}-cat-${unique}`),
  ]);
  const business = await seedUnclaimedBusiness({
    name: `${PREFIX} Harbour Bakery`,
    slug: `${PREFIX}-harbour-${unique}`,
    categoryId: category.id,
  });
  await claimAndApprove({ claimant: owner, operator, businessId: business.id });
  businessId = business.id;
  session = await sessionCookies(browser, owner);

  const context = await browser.newContext();
  await context.addCookies([...session]);
  const page = await context.newPage();
  for (const [name, price] of [
    ['Sourdough loaf', '4.50'],
    ['Cardamom bun', '3.20'],
  ] as const) {
    await page.goto(`/b/${businessId}/products/new`);
    await page.getByLabel(/^name$/iu).fill(name);
    await page.getByLabel(/^price$/iu).fill(price);
    await page.getByLabel(/^currency$/iu).fill('GBP');
    await page.getByRole('button', { name: /add a product/iu }).click();
    await expect(page).toHaveURL(/\/products\/[0-9a-f-]{36}$/u, { timeout: 30_000 });
  }
  await context.close();

  await plantInboxThread({
    businessId,
    createdBy: owner.userId,
    title: 'Do you take orders for Saturday?',
    aiSummary: null,
  });
});

test.afterAll(async () => {
  if (!(await databaseIsLocal())) return;
  if (businessId !== '') await cleanUpInboxThreads(businessId);
  await cleanUp(PREFIX);
});

test('capture', async ({ browser }) => {
  test.skip(businessId === '', STACK_REQUIRED);
  test.setTimeout(600_000);
  await mkdir(OUT, { recursive: true });

  const screens = [
    ['overview', `/b/${businessId}`, true],
    ['products', `/b/${businessId}/products`, true],
    // TASK-117u4 extra: a section tab strip, now glass chips.
    ['reservations', `/b/${businessId}/reservations`, true],
  ] as const;

  for (const [name, path, signedIn] of screens) {
    for (const [viewportName, viewport] of Object.entries(VIEWPORTS)) {
      for (const scheme of SCHEMES) {
        const context = await browser.newContext({
          ...viewport,
          hasTouch: viewport.isMobile,
          colorScheme: scheme,
          reducedMotion: 'reduce',
        });
        if (signedIn) await context.addCookies([...session]);
        const page = await context.newPage();
        await page.goto(path, { waitUntil: 'networkidle' });
        await expect(page.locator('h1').first()).toBeVisible();
        await page.waitForTimeout(300);
        await page.screenshot({
          path: join(OUT, `business-${name}-${viewportName}-${scheme}.png`),
        });
        await context.close();
      }
    }
  }
});
