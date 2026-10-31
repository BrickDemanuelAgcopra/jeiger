/**
 * P31's first acceptance criterion, end to end.
 *
 * > Playwright as Super Admin: toggle a flag and see `/flags/evaluate` change.
 *
 * The chain this exercises is the whole point: the console's form → a Server
 * Action that checks CSRF and the permission → `PUT /admin/flags/:key` →
 * a `feature_flags` row and an `admin_audit` row in one transaction → a
 * `DEL flags:v1:<key>` that busts the 60-second Redis cache → the **public**
 * `/flags/evaluate` resolving differently, read with no session at all.
 *
 * Every one of those links has failed in this repository at some point. A test
 * that asserted the form posted would have caught none of them.
 */

import { expect, test } from '@playwright/test';

import { publicFlagValue, sessionCookies, useSession } from './support/console';
import {
  apiIsUp,
  cleanUpAccounts,
  clearFlag,
  databaseIsLocal,
  relaxInternalMfa,
  restoreInternalMfa,
  seedStaff,
  STACK_REQUIRED,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 'p31flag';

/**
 * A flag with no gated feature behind it, so flipping it changes a boolean and
 * nothing a user could notice mid-suite.
 */
const FLAG = 'masonry_home_v2';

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
  await clearFlag(FLAG);
  await restoreInternalMfa();
  await cleanUpAccounts(PREFIX);
});

test.beforeEach(() => {
  // A skipped run is visible in the report. A mocked one looks like a pass.
  test.skip(admin === undefined, STACK_REQUIRED);
});

test('toggling a flag changes what the public /flags/evaluate answers', async ({ page }) => {
  await useSession(page, session);

  // The starting point, read publicly. Every flag ships off, so this is false
  // unless something else in the suite left it on — asserting it rather than
  // assuming it is what makes the change below meaningful.
  await clearFlag(FLAG);
  expect(await publicFlagValue(FLAG)).toBe(false);

  await page.goto('/system/feature-flags');
  await expect(page.getByRole('heading', { name: 'Feature Flags', level: 1 })).toBeVisible();

  const row = page.locator('article').filter({ has: page.getByRole('heading', { name: FLAG }) });
  await expect(row).toBeVisible();

  await row.getByLabel('State').selectOption('enabled');
  await row.getByRole('button', { name: 'Save' }).click();

  // The console's own confirmation. `FormMessage` announces every result
  // precisely so a save that did nothing cannot look like one that worked.
  await expect(row.getByText(/\/flags\/evaluate answers the new rule/u)).toBeVisible();
  // The form shows what was saved, not what it first drew: React resets a form
  // after its action, and a native <select> went back to "disabled" (2026-10-31).
  await expect(row.getByLabel('State')).toHaveValue('enabled');

  // The criterion. Read with no session, from the public route.
  await expect
    .poll(async () => publicFlagValue(FLAG), {
      message: 'the public evaluation should follow the admin write once the cache is busted',
      timeout: 15_000,
    })
    .toBe(true);
});

test('removing the row puts the flag back to its shipped default, which is off', async ({
  page,
}) => {
  await useSession(page, session);
  await page.goto('/system/feature-flags');

  const row = page.locator('article').filter({ has: page.getByRole('heading', { name: FLAG }) });

  await row.getByLabel('State').selectOption('enabled');
  await row.getByRole('button', { name: 'Save' }).click();
  await expect(row.getByText(/answers the new rule/u)).toBeVisible();

  await row.getByRole('button', { name: 'Remove the row' }).click();
  await expect(row.getByText(/This flag is off again/u)).toBeVisible();

  await expect.poll(async () => publicFlagValue(FLAG), { timeout: 15_000 }).toBe(false);
});

test('the change is in the audit log, with both sides of it', async ({ page }) => {
  await useSession(page, session);
  await page.goto('/system/feature-flags');

  const row = page.locator('article').filter({ has: page.getByRole('heading', { name: FLAG }) });
  await row.getByLabel('State').selectOption('beta');
  await row.getByRole('button', { name: 'Save' }).click();
  await expect(row.getByText(/answers the new rule/u)).toBeVisible();

  await page.goto('/system/audit-logs?entityType=feature_flag');

  const entry = page.getByRole('row').filter({ hasText: FLAG }).first();
  await expect(entry).toBeVisible();
  await entry.getByRole('group').click();
  await expect(entry.getByText('beta')).toBeVisible();
});
