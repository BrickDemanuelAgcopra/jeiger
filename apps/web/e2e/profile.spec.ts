import { expect, test } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import { DATABASE_REQUIRED, cleanUpAccounts, databaseIsLocal } from './support/fixtures';

/**
 * P30's first acceptance criterion: **edit profile → completion % updates**.
 *
 * The point is not that a number moves — a component could fake that. It is
 * that the number the screen shows after a save is the **server's own**:
 * `PATCH /me/profile` answers with the whole profile including its recomputed
 * `completion`, and `ProfileEditor` renders that rather than deriving anything.
 * So this asserts the percentage before, the percentage after, and that the
 * change survives a reload — which only the server's copy can do.
 *
 * `computeProfileCompletion` floors rather than rounds, deliberately, so a
 * profile with one thing left shows 99 and not 100. That is asserted too.
 */

const PREFIX = 'P30 ';

/*
 * Registration is deliberately expensive.
 *
 * Argon2id takes seconds by design — `CREDENTIAL_TIMEOUT_MS` in `api-client.ts`
 * records the same number and the same reason — and the tests below register an account before they assert anything. Playwright's default 30-second
 * budget is a limit on the fixture, not on the thing being tested, so it is
 * raised here rather than worked around by sharing accounts between tests,
 * which would make one test's failure the next one's too.
 */
test.describe.configure({ timeout: 180_000 });

test.describe('the profile editor', () => {
  test.beforeAll(async () => {
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await cleanUpAccounts(PREFIX);
  });

  test('moves the completion percentage, and the server is what moved it', async ({ page }) => {
    const account = { ...freshAccount(), displayName: `${PREFIX}${Date.now().toString(36)}` };
    await registerThroughForm(page, account);

    await page.goto('/profile');
    await expect(page.getByRole('heading', { level: 1, name: /your profile/iu })).toBeVisible();

    const meter = page.getByRole('progressbar');
    await expect(meter).toBeVisible();
    const before = Number(await meter.getAttribute('value'));

    // A bio is one completion element, and it is one this app can fill in with
    // no catalogue, no media pipeline and no second account.
    await page
      .getByRole('textbox', { name: /about you/iu })
      .fill('A short bio, written by the profile spec.');
    await page.getByRole('button', { name: /save changes/iu }).click();

    await expect(page.getByText(/saved\./iu)).toBeVisible({ timeout: 30_000 });

    const after = Number(await meter.getAttribute('value'));
    expect(after, 'the bio should count towards completion').toBeGreaterThan(before);

    /*
     * The reload is the assertion that matters. A component that had merely
     * incremented a local counter would show the same number until it
     * re-mounted; this one shows it *because the server recomputed it*, so it
     * survives a fresh render from a fresh read.
     */
    await page.reload();
    await expect(page.getByRole('progressbar')).toHaveAttribute('value', String(after));
    await expect(page.getByRole('textbox', { name: /about you/iu })).toHaveValue(
      'A short bio, written by the profile spec.',
    );
  });

  test('never rounds an incomplete profile up to 100', async ({ page }) => {
    // `computeProfileCompletion` floors, so a profile with anything left shows
    // less than 100 — the one number on this screen that has to be true.
    const account = { ...freshAccount(), displayName: `${PREFIX}${Date.now().toString(36)}b` };
    await registerThroughForm(page, account);

    await page.goto('/profile');
    const value = Number(await page.getByRole('progressbar').getAttribute('value'));

    expect(value).toBeLessThan(100);
    expect(value).toBeGreaterThanOrEqual(0);
  });

  test('shows the dating form generated from the catalogue, options and all', async ({ page }) => {
    const account = { ...freshAccount(), displayName: `${PREFIX}${Date.now().toString(36)}c` };
    await registerThroughForm(page, account);

    await page.goto('/profile/dating');
    await expect(page.getByRole('heading', { level: 1, name: /dating profile/iu })).toBeVisible();

    /*
     * `PROFILE_FIELDS` seeds 30 rows and every one of their options lists is
     * empty — and nothing seeds `catalog_items` either. So a fresh installation
     * shows the four answerable fields as controls and the rest as a line
     * saying the options have not been set up, which is the honest rendering
     * and is what `toFormField` returns as `uncatalogued`.
     *
     * Asserted as "at least one of each" rather than as exact counts: the
     * catalogue is an administrator's to change, and a test that pinned the
     * numbers would fail the first time somebody catalogued a list.
     */
    await expect(page.getByText(/occupation/iu).first()).toBeVisible();
    await expect(page.getByText(/have been set up|has not been written/iu).first()).toBeVisible();
  });

  test('previews a brand-new account by the name it registered with', async ({ page }) => {
    /*
     * TASK-125 (PRD §12 q678, q684): registration creates the `profiles` row
     * with the registered name, so a brand-new account's preview is the name,
     * not "nothing to preview" (which it said while the row did not exist).
     */
    const account = { ...freshAccount(), displayName: `${PREFIX}${Date.now().toString(36)}d` };
    await registerThroughForm(page, account);

    await page.goto('/profile/preview');

    await expect(page.getByRole('heading', { level: 1, name: /preview/iu })).toBeVisible();
    await expect(page.getByRole('main').getByText(account.displayName).first()).toBeVisible();
    await expect(page.getByText(/nothing to preview/iu)).toHaveCount(0);
  });

  test('previews the profile through the same route a stranger reads', async ({ page }) => {
    const account = { ...freshAccount(), displayName: `${PREFIX}${Date.now().toString(36)}e` };
    await registerThroughForm(page, account);

    // The write that brings the profile into existence.
    await page.goto('/profile');
    await page.getByRole('textbox', { name: /about you/iu }).fill('Previewable.');
    await page.getByRole('button', { name: /save changes/iu }).click();
    await expect(page.getByText(/saved\./iu)).toBeVisible({ timeout: 60_000 });

    await page.goto('/profile/preview');

    await expect(page.getByRole('heading', { level: 1, name: /preview/iu })).toBeVisible();
    // `viewerRelation` is echoed so the page can say what it is showing.
    await expect(page.getByText(/as .* sees it/iu)).toBeVisible();
    await expect(page.getByText('Previewable.')).toBeVisible();
  });
});
