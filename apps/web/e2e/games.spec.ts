/**
 * `/games` and `/games/leaderboard` (`RPS-7`; P64 · TASK-064).
 *
 * A fresh account has no game, so what the two pages prove is the shape they
 * render from and the one decision they carry: the record reads as zeros and
 * an empty history, the board reads as not built (no job has run on a fresh
 * stack) with the viewer unranked — and the privacy opt-out, saved on
 * `/profile/privacy`, turns the board's "not on this board yet" into the
 * sentence that names the choice. That sentence is the API's `viewer.hidden`,
 * rendered rather than elided (the P51 rule).
 */

import { expect, test } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import { DATABASE_REQUIRED, cleanUpAccounts, databaseIsLocal } from './support/fixtures';

const PREFIX = 'p64web';

test.describe.configure({ timeout: 180_000 });

test.describe('games', () => {
  test.beforeAll(async () => {
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await cleanUpAccounts(PREFIX);
  });

  test('a new player sees an empty record, starts off the boards, then opts in and out', async ({
    page,
  }) => {
    const account = { ...freshAccount(), displayName: `${PREFIX}${Date.now().toString(36)}` };
    await registerThroughForm(page, account);

    await page.goto('/games');
    await expect(page.getByRole('heading', { level: 1, name: /your games/iu })).toBeVisible();
    // A `<dt>` takes no name from its contents (HTML-AAM), so the label is matched as text.
    await expect(page.getByText('Played', { exact: true })).toBeVisible();
    await expect(page.getByText(/have not finished a challenge yet/iu)).toBeVisible();
    await expect(page.getByText(/no rps badge yet/iu)).toBeVisible();

    // TASK-125 (q684): a new account's profile row hides it from the boards
    // until the person changes it.
    await page.getByRole('link', { name: /leaderboard/iu }).click();
    await expect(page.getByRole('heading', { level: 1, name: /leaderboard/iu })).toBeVisible();
    await expect(page.getByText(/not shown on leaderboards/iu)).toBeVisible();

    await page.goto('/profile/privacy');
    await expect(page.getByLabel(/keep me off the rps leaderboards/iu)).toBeChecked();
    await page.getByLabel(/keep me off the rps leaderboards/iu).uncheck();
    await page.getByRole('button', { name: /^save$/iu }).click();
    await expect(page.getByText(/^saved\.$/iu)).toBeVisible();

    await page.goto('/games/leaderboard?period=all_time');
    await expect(page.getByText(/not on this board yet/iu)).toBeVisible();

    await page.goto('/profile/privacy');
    await page.getByLabel(/keep me off the rps leaderboards/iu).check();
    await page.getByRole('button', { name: /^save$/iu }).click();
    await expect(page.getByText(/^saved\.$/iu)).toBeVisible();

    await page.goto('/games/leaderboard?period=all_time');
    await expect(page.getByText(/not shown on leaderboards/iu)).toBeVisible();
    await expect(page.getByText(/not on this board yet/iu)).toHaveCount(0);
  });

  test('sends a signed-out visitor to sign in and back', async ({ page }) => {
    await page.goto('/games');
    await expect(page).toHaveURL(/\/login\?next=%2Fgames/u);
  });
});
