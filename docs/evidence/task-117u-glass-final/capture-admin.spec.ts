/**
 * TASK-117u4 (darker orange + glass on every page, admin) evidence: screenshots, not a test. Never run in
 * CI. The matching `before/` shots are TASK-117u's admin set, taken from
 * origin/main (1301b1ae) the same way.
 *
 * Kept here rather than in `apps/admin/e2e` so no suite picks it up. To run
 * it, copy it to `apps/admin/e2e/zz-capture-117u4.spec.ts`, serve a build on
 * :3152, export DATABASE_URL / REDIS_URL / DATABASE_SSL_CA_PATH, then
 *
 *   ADMIN_E2E_PORT=3152 pnpm exec playwright test e2e/zz-capture-117u4.spec.ts --project=chromium
 *
 * Seeds one `super_admin` with the suite's `seedStaff` (prefix `p117g3admin`),
 * relaxes the internal-role second factor for the run with the suite's
 * `relaxInternalMfa` (restored after), captures the dashboard and a list at
 * desktop 1440×900 and phone 390×844@2x in the OS dark and light preference,
 * and removes the account.
 */

import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Cookie } from '@playwright/test';

import { sessionCookies } from './support/console';
import {
  apiIsUp,
  cleanUpAccounts,
  databaseIsLocal,
  relaxInternalMfa,
  restoreInternalMfa,
  seedStaff,
} from './support/fixtures';

/* oxlint-disable no-await-in-loop -- one shot after another on purpose. */

const PREFIX = 'p117g4admin';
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

let session: readonly Cookie[] = [];

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;
  await relaxInternalMfa();
  const admin = await seedStaff({ prefix: PREFIX, role: 'super_admin' });
  session = await sessionCookies(browser, admin);
});

test.afterAll(async () => {
  if (!(await databaseIsLocal())) return;
  await cleanUpAccounts(PREFIX);
  await restoreInternalMfa();
});

test('capture', async ({ browser }) => {
  test.skip(session.length === 0, 'needs the local stack');
  test.setTimeout(300_000);
  await mkdir(OUT, { recursive: true });

  for (const [name, path] of [
    ['home', '/'],
    ['list', '/businesses/all-pending-claimed'],
    // TASK-117u4 extra: the audience switch, now glass chips.
    ['plans', '/subscriptions/plans'],
  ] as const) {
    for (const [viewportName, viewport] of Object.entries(VIEWPORTS)) {
      for (const scheme of SCHEMES) {
        const context = await browser.newContext({
          ...viewport,
          hasTouch: viewport.isMobile,
          colorScheme: scheme,
          reducedMotion: 'reduce',
        });
        await context.addCookies([...session]);
        const page = await context.newPage();
        await page.goto(path, { waitUntil: 'networkidle' });
        await expect(page.locator('h1').first()).toBeVisible();
        await page.waitForTimeout(300);
        await page.screenshot({ path: join(OUT, `admin-${name}-${viewportName}-${scheme}.png`) });
        await context.close();
      }
    }
  }
});
