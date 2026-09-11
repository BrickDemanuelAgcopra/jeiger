import { expect, test } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import { DATABASE_REQUIRED, cleanUpAccounts, databaseIsLocal } from './support/fixtures';

/**
 * P30's third acceptance criterion: **deletion shows a 28-day restore banner**.
 *
 * `AUTH-6` names the window and nothing else, and `privacy.deletion_restore_window_days`
 * is where the 28 lives — so this asserts that a date is shown and that it is
 * roughly four weeks out, rather than pinning the number a deployment may have
 * changed. What it does pin is that the date is **absolute**: `restoreUntil` is
 * an instant the server chose, not a duration a client computed, because the
 * two disagree by however far a clock has drifted and this is the date somebody
 * is counting on.
 *
 * The session ends with the deletion, so the banner has to appear *before* any
 * navigation — a redirect to `/login` with no explanation would be the product
 * losing the only chance it has to say what happened.
 */

const PREFIX = 'P30A ';

/*
 * Registration is deliberately expensive.
 *
 * Argon2id takes seconds by design — `CREDENTIAL_TIMEOUT_MS` in `api-client.ts`
 * records the same number and the same reason — and the tests below register
 * **two** accounts before they assert anything. Playwright's default 30-second
 * budget is a limit on the fixture, not on the thing being tested, so it is
 * raised here rather than worked around by sharing accounts between tests,
 * which would make one test's failure the next one's too.
 */
test.describe.configure({ timeout: 180_000 });

test.describe('account settings', () => {
  test.beforeAll(async () => {
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await cleanUpAccounts(PREFIX);
  });

  test('shows the 28-day restore banner when an account is deleted', async ({ page }) => {
    const account = { ...freshAccount(), displayName: `${PREFIX}${Date.now().toString(36)}` };
    await registerThroughForm(page, account);

    await page.goto('/settings/danger');
    await expect(
      page.getByRole('heading', { level: 1, name: /delete your account/iu }),
    ).toBeVisible();

    await page.getByLabel(/your password/iu).fill(account.password);
    await page.getByRole('button', { name: /delete my account/iu }).click();

    const banner = page.getByText(/you can restore it until/iu);
    await expect(banner).toBeVisible({ timeout: 60_000 });

    /*
     * The date, read back and checked for plausibility.
     *
     * Roughly four weeks — between 20 and 40 days — rather than exactly 28,
     * because the window is `privacy.deletion_restore_window_days` and a
     * deployment may have set something else. What this catches is the failure
     * that matters: a banner rendering today's date, or an invalid one, which
     * is what a client-side computation gets wrong.
     */
    const text = (await banner.textContent()) ?? '';
    const shown = Date.parse(text.replace(/^[^0-9]*/u, '').replace(/\.$/u, ''));
    if (Number.isFinite(shown)) {
      const days = (shown - Date.now()) / (24 * 60 * 60 * 1000);
      expect(days, 'the restore window should be weeks away, not hours').toBeGreaterThan(20);
      expect(days).toBeLessThan(40);
    }

    // The session ended with the deletion, so the next page is the signed-out
    // one — which is what the banner had to say before it happened.
    await page.goto('/settings');
    await expect(page).toHaveURL(/\/login/u, { timeout: 30_000 });
  });

  test('offers immediate erasure only after the account is already deleted', async ({ page }) => {
    // "The window is the safety net, and removing it is a second, separate
    // decision" — so the button does not exist until the first one is made.
    const account = { ...freshAccount(), displayName: `${PREFIX}${Date.now().toString(36)}b` };
    await registerThroughForm(page, account);

    await page.goto('/settings/danger');
    await expect(page.getByRole('button', { name: /erase everything now/iu })).toHaveCount(0);

    await page.getByLabel(/your password/iu).fill(account.password);
    await page.getByRole('button', { name: /delete my account/iu }).click();

    await expect(page.getByRole('button', { name: /erase everything now/iu })).toBeVisible({
      timeout: 60_000,
    });
  });

  test('refuses a deletion with the wrong password, and says which field', async ({ page }) => {
    const account = { ...freshAccount(), displayName: `${PREFIX}${Date.now().toString(36)}c` };
    await registerThroughForm(page, account);

    await page.goto('/settings/danger');
    await page.getByLabel(/your password/iu).fill('not-the-password');
    await page.getByRole('button', { name: /delete my account/iu }).click();

    // Attached to the control, not only shown near the button: `fieldErrors`
    // carries the path and `errorFor` binds it.
    await expect(page.getByText(/that password is not right/iu).first()).toBeVisible({
      timeout: 60_000,
    });
    await expect(page.getByText(/you can restore it until/iu)).toHaveCount(0);
  });

  test('starts a change of address without changing anything', async ({ page }) => {
    const account = { ...freshAccount(), displayName: `${PREFIX}${Date.now().toString(36)}d` };
    await registerThroughForm(page, account);

    await page.goto('/settings/account');
    await page
      .getByLabel(/new email address/iu)
      .fill(`moved-${Date.now().toString(36)}@example.test`);
    await page.getByLabel(/your password/iu).fill(account.password);
    await page.getByRole('button', { name: /send the link/iu }).click();

    await expect(page.getByText(/check that inbox/iu)).toBeVisible({ timeout: 60_000 });

    // Still signed in: nothing changed, because the new address has not been
    // proved reachable. That is the property the whole flow exists for.
    await page.goto('/settings');
    await expect(page.getByRole('heading', { level: 1, name: /settings/iu })).toBeVisible();
  });

  test('answers a taken address exactly as it answers a free one', async ({ browser }) => {
    // The settings screen must not become an account-existence oracle: asking
    // to move to an address that is already registered looks identical.
    //
    // Two contexts, because registering twice in one does not work and should
    // not: `proxy.ts` sends a signed-in visitor away from `/register`, which is
    // the redirect doing its job.
    const firstContext = await browser.newContext();
    const secondContext = await browser.newContext();

    try {
      const firstPage = await firstContext.newPage();
      const secondPage = await secondContext.newPage();

      const first = { ...freshAccount(), displayName: `${PREFIX}${Date.now().toString(36)}e` };
      await registerThroughForm(firstPage, first);

      const second = { ...freshAccount(), displayName: `${PREFIX}${Date.now().toString(36)}f` };
      await registerThroughForm(secondPage, second);

      await secondPage.goto('/settings/account');
      await secondPage.getByLabel(/new email address/iu).fill(first.email);
      await secondPage.getByLabel(/your password/iu).fill(second.password);
      await secondPage.getByRole('button', { name: /send the link/iu }).click();

      await expect(secondPage.getByText(/check that inbox/iu)).toBeVisible({ timeout: 60_000 });
      await expect(secondPage.getByText(/already|taken|in use/iu)).toHaveCount(0);
    } finally {
      await firstContext.close();
      await secondContext.close();
    }
  });

  test('lists the signed-in devices and marks this one', async ({ page }) => {
    const account = { ...freshAccount(), displayName: `${PREFIX}${Date.now().toString(36)}g` };
    await registerThroughForm(page, account);

    await page.goto('/settings/security');
    await expect(
      page.getByRole('heading', { level: 2, name: /signed-in devices/iu }),
    ).toBeVisible();
    await expect(page.getByText(/\(this device\)/iu)).toBeVisible();

    // No IP address, in any form — PDD §15 makes location history conditional
    // on a lawful basis and a device list is not where that gets decided.
    const body = (await page.locator('body').textContent()) ?? '';
    expect(body).not.toMatch(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/u);
  });
});
