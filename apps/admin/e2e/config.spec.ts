/**
 * P31's second acceptance criterion, end to end.
 *
 * > Playwright as Super Admin: edit config with audit diff visible.
 *
 * `ConfigStore.set` writes the `config` row and calls `AuditService.record`
 * **inside the same transaction**, so a change that committed without its audit
 * row is not a state this platform can reach. This asserts the other half: that
 * the console can then show it, with the value before and the value after.
 *
 * `GET /admin/audit` is the route P31 added for exactly this — the permission
 * `permission.audit.read` had been catalogued since P13 and gated nothing.
 */

import { expect, test } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  apiIsUp,
  cleanUpAccounts,
  databaseIsLocal,
  relaxInternalMfa,
  removeConfig,
  restoreInternalMfa,
  seedStaff,
  STACK_REQUIRED,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 'p31cfg';

/**
 * `rps.best_of` — a number with a refinement, which is what makes it a good
 * subject: its schema requires an **odd** value ("best_of must be odd so a
 * match cannot draw"), so the invalid case has a reason worth showing.
 */
const KEY = 'rps.best_of';

let admin: StaffAccount | undefined;
/** A second operator, whose page this file's saves do not touch (TASK-161). */
let otherSession: readonly import('@playwright/test').Cookie[] = [];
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
  otherSession = await sessionCookies(
    browser,
    await seedStaff({ prefix: PREFIX, role: 'super_admin' }),
  );
});

test.afterAll(async () => {
  if (admin === undefined) return;
  await removeConfig(KEY);
  await restoreInternalMfa();
  await cleanUpAccounts(PREFIX);
});

test.beforeEach(() => {
  test.skip(admin === undefined, STACK_REQUIRED);
  // A save may take most of `SAVED` on a CI runner, which left a 30-second
  // test no time for what follows it on WebKit (TASK-108g).
  test.slow();
});

/**
 * How long a save may take to announce itself. The PUT answers in tens of
 * milliseconds, but the action then re-renders the whole catalogue, and on a
 * two-core CI runner the browser took seven to ten seconds to apply that
 * payload on a page's first save, past the 10-second default (TASK-108g).
 */
const SAVED = { timeout: 30_000 };

/**
 * The row's stored `global` entry holding `value`, as the save's answer listed
 * it. The editor no longer refreshes its page (TASK-161), so this is the only
 * thing on screen that says what the API stored.
 */
function storedAt(row: import('@playwright/test').Locator, value: string) {
  return row
    .getByRole('listitem')
    .filter({ has: row.page().getByText('global', { exact: true }) })
    .filter({ has: row.page().getByText(value, { exact: true }) });
}

/**
 * Open the key's editor: its forms are drawn only on request (TASK-161), and
 * "Edit" is a disclosure that says so.
 */
async function openEditor(row: import('@playwright/test').Locator): Promise<void> {
  const toggle = row.getByRole('button', { name: `Edit ${KEY}`, exact: true });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(row.getByRole('button', { name: `Close ${KEY}`, exact: true })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
}

/** The panel for one key, found by its heading. */
function settingRow(page: import('@playwright/test').Page) {
  return page.locator('article').filter({ has: page.getByRole('heading', { name: KEY }) });
}

test('editing a value writes an audit entry the viewer shows with its diff', async ({ page }) => {
  await useSession(page, session);

  await page.goto('/system/global-settings');
  await expect(page.getByRole('heading', { name: 'Global Settings', level: 1 })).toBeVisible();

  const row = settingRow(page);
  await expect(row).toBeVisible();
  await openEditor(row);

  await row.getByLabel('Scope').fill('global');
  await row.getByLabel('Value', { exact: true }).fill('5');
  await row.getByRole('button', { name: 'Save' }).click();
  await expect(row.getByText(/recorded in the audit log/u)).toBeVisible(SAVED);
  await expect(storedAt(row, '5')).toBeVisible();

  // A second edit, so the entry has a real `before` rather than null. "Saved"
  // is already on screen from the first, so the stored row is what proves it.
  await row.getByLabel('Value', { exact: true }).fill('7');
  await row.getByRole('button', { name: 'Save' }).click();
  await expect(storedAt(row, '7')).toBeVisible(SAVED);
  await expect(storedAt(row, '5')).toHaveCount(0);
  await expect(row.getByText(/recorded in the audit log/u)).toBeVisible();

  // The criterion: the audit viewer, filtered to this exact row.
  await page.goto(
    `/system/audit-logs?entityType=config&entityId=${encodeURIComponent(`${KEY}@global`)}`,
  );

  const entry = page.getByRole('row').filter({ hasText: 'config.set' }).first();
  await expect(entry).toBeVisible();

  // The disclosure holds the diff. Opening it is what an auditor does.
  await entry.getByRole('group').click();
  const diff = entry.getByRole('table');
  await expect(diff.getByRole('cell', { name: '5', exact: true })).toBeVisible();
  await expect(diff.getByRole('cell', { name: '7', exact: true })).toBeVisible();
});

test('an invalid value is refused with the catalogue’s own reason', async ({ page }) => {
  await useSession(page, session);
  await page.goto('/system/global-settings');

  const row = settingRow(page);
  await openEditor(row);
  await row.getByLabel('Scope').fill('global');
  // Even, which the key's schema refuses so a match cannot draw.
  await row.getByLabel('Value', { exact: true }).fill('4');
  await row.getByRole('button', { name: 'Save' }).click();

  /*
   * The catalogue's message, not a generic 422 — which is the whole reason the
   * action validates with `parseConfigValue` before calling the API.
   *
   * `.first()` because the refusal is announced twice on purpose: once bound to
   * the field that caused it, and once beside the submit button. Both are
   * `role="alert"`, and both are wanted.
   */
  await expect(row.getByRole('alert').first()).toContainText(/odd/iu);
});

test('the history link from a row lands on that row’s entries', async ({ page }) => {
  await useSession(page, session);
  await page.goto('/system/global-settings');

  const row = settingRow(page);
  await openEditor(row);
  await row.getByLabel('Scope').fill('global');
  await row.getByLabel('Value', { exact: true }).fill('3');
  await row.getByRole('button', { name: 'Save' }).click();
  await expect(row.getByText(/recorded in the audit log/u)).toBeVisible(SAVED);

  await page.reload();
  await settingRow(page).getByRole('link', { name: 'history' }).first().click();

  await expect(page.getByRole('heading', { name: 'Audit Logs', level: 1 })).toBeVisible();
  await expect(
    page
      .getByRole('row')
      .filter({ hasText: `${KEY}@global` })
      .first(),
  ).toBeVisible();
});

test('another operator’s reload shows the value one operator saved', async ({ page, browser }) => {
  /*
   * The save no longer revalidates the page (TASK-161): the saving operator's
   * row shows its own answer. Nobody else's page is pushed anything, so what
   * has to hold is that their next read is the API's — not a cached render.
   */
  const other = await browser.newContext();
  try {
    const theirs = await other.newPage();
    await useSession(theirs, otherSession);
    await theirs.goto('/system/global-settings');
    await expect(storedAt(settingRow(theirs), '9')).toHaveCount(0);

    await useSession(page, session);
    await page.goto('/system/global-settings');
    const row = settingRow(page);
    await openEditor(row);
    await row.getByLabel('Scope').fill('global');
    await row.getByLabel('Value', { exact: true }).fill('9');
    await row.getByRole('button', { name: 'Save' }).click();
    await expect(storedAt(row, '9')).toBeVisible(SAVED);

    await theirs.reload();
    await expect(storedAt(settingRow(theirs), '9')).toBeVisible();
  } finally {
    await other.close();
  }
});
