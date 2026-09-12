/**
 * P32's first acceptance criterion, end to end.
 *
 * > create category → appears in consumer filters
 *
 * The chain: the console's form → a Server Action that checks CSRF and
 * `permission.taxonomy.edit` → `POST /admin/categories` → a `categories` row →
 * the **public** `/taxonomy/categories`, which is what every consumer filter
 * control is built from, read with no session at all.
 *
 * The step that surprises people is the last one, and it is why the second test
 * exists: a category is in the admin table the moment it is created and in
 * nobody's filters until it is `active`. A spec that only asserted the row
 * would have proved the half nobody doubts.
 */

import { expect, test, type Cookie } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  apiIsUp,
  cleanUpAccounts,
  cleanUpCategories,
  databaseIsLocal,
  publicCategorySlugs,
  relaxInternalMfa,
  restoreInternalMfa,
  seedStaff,
  STACK_REQUIRED,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 'p32tax';

/** Unique per run, so a re-run on the same machine is not a slug collision. */
const SLUG = `${PREFIX}-${Date.now().toString(36)}`;

let admin: StaffAccount | undefined;
let session: readonly Cookie[] = [];

test.beforeAll(async ({ browser }) => {
  // Registration and sign-in each cost an Argon2id hash, which is deliberately
  // expensive. See `support/console.ts`.
  test.setTimeout(180_000);

  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  await relaxInternalMfa();
  admin = await seedStaff({ prefix: PREFIX, role: 'super_admin' });
  session = await sessionCookies(browser, admin);
});

test.afterAll(async () => {
  if (admin === undefined) return;
  await cleanUpCategories(PREFIX);
  await restoreInternalMfa();
  await cleanUpAccounts(PREFIX);
});

test.beforeEach(() => {
  // A skipped run is visible in the report. A mocked one looks like a pass.
  test.skip(admin === undefined, STACK_REQUIRED);
});

test('a category created in the console appears in the public filter list', async ({ page }) => {
  await useSession(page, session);

  // The starting point, read publicly and with no session. Asserting it rather
  // than assuming it is what makes the change below mean anything.
  expect(await publicCategorySlugs()).not.toContain(SLUG);

  await page.goto('/businesses/categories-services-amenities-attributes');
  await expect(
    page.getByRole('heading', { name: 'Categories/Services/Amenities/Attributes', level: 1 }),
  ).toBeVisible();

  const form = page
    .locator('form')
    .filter({ has: page.getByRole('button', { name: 'Create category' }) });
  await form.getByLabel('Name').fill(`P32 ${SLUG}`);
  await form.getByLabel('Slug').fill(SLUG);
  await form.getByLabel('Kind (roots only)').selectOption('business');
  await form.getByLabel('Status').selectOption('active');
  await form.getByRole('button', { name: 'Create category' }).click();

  // The console's own confirmation, which names the surface rather than saying
  // "saved" — a create that silently did nothing must not look like one that
  // worked.
  await expect(form.getByText(/is in the public category list now/u)).toBeVisible();

  // The criterion. Public route, no session.
  await expect
    .poll(async () => publicCategorySlugs(), {
      message: 'the public category list should offer a category created in the console',
      timeout: 15_000,
    })
    .toContain(SLUG);
});

test('the row and the public list are shown as two different facts', async ({ page }) => {
  /*
   * The screen's whole claim: "it is in the admin table" and "a visitor can
   * filter by it" are different questions, and a disabled category answers yes
   * to the first and no to the second. That is the state somebody staging a
   * taxonomy change wants and the state that otherwise reads as "my category
   * did not save".
   */
  await useSession(page, session);
  await page.goto('/businesses/categories-services-amenities-attributes');

  const row = page
    .locator('article')
    .filter({ has: page.getByRole('heading', { name: `P32 ${SLUG}` }) });

  await expect(row).toBeVisible();
  await expect(row.getByText('in consumer filters')).toBeVisible();

  await row.getByRole('group').click();
  await row.getByLabel('Status').selectOption('disabled');
  await row.getByRole('button', { name: 'Save' }).click();
  await expect(row.getByText('Saved.')).toBeVisible();

  await page.reload();
  const disabled = page
    .locator('article')
    .filter({ has: page.getByRole('heading', { name: `P32 ${SLUG}` }) });

  await expect(disabled.getByText('not offered publicly')).toBeVisible();

  await expect.poll(async () => publicCategorySlugs(), { timeout: 15_000 }).not.toContain(SLUG);
});

test('the create is in the audit log, filed under the taxonomy entity type', async ({ page }) => {
  await useSession(page, session);
  await page.goto('/system/audit-logs?entityType=category');

  const entry = page.getByRole('row').filter({ hasText: SLUG }).first();
  await expect(entry).toBeVisible();
});
