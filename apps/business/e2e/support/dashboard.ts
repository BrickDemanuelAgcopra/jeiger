/**
 * Signing in to the dashboard, and the two helpers every spec shares.
 */

import { expect, test, type Browser, type Cookie, type Page } from '@playwright/test';

import type { Account } from './fixtures';

const BASE_URL =
  process.env['BUSINESS_E2E_BASE_URL'] ??
  `http://localhost:${process.env['BUSINESS_E2E_PORT'] ?? 3002}`;

/**
 * Sign in, and wait until the browser has actually **left** `/login`.
 *
 * The first version of this waited for any `<h1>` — and the sign-in page's own
 * heading *is* an `<h1>` reading "Sign in", so it returned before the form had
 * submitted. Every spec that then navigated somewhere raced the redirect and
 * landed back on the sign-in page, which reads as a broken session and is not.
 *
 * The landing path itself cannot be asserted here: it depends on how many
 * listings the account works at — one redirects straight into it, several
 * render the picker, none renders the onboarding — so the helper waits for
 * "not the sign-in page" and leaves *which* page to the spec.
 */
/** The browser has left the sign-in page. */
function left(url: URL): boolean {
  return !url.pathname.startsWith('/login');
}

export async function signIn(page: Page, account: Account): Promise<void> {
  // The `auth` bucket is twenty a minute (P83d). A suite run in one go crosses
  // it (TASK-108g), and the form then shows the API's own sentence: wait the
  // window out and press again, at most twice, like `authPost` does.
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one attempt after another.
    await page.goto('/login');
    // oxlint-disable-next-line no-await-in-loop
    await page.getByLabel(/email address/iu).fill(account.email);
    // oxlint-disable-next-line no-await-in-loop
    await page.getByLabel(/^password/iu).fill(account.password);
    // oxlint-disable-next-line no-await-in-loop
    await page.getByRole('button', { name: /sign in/iu }).click();

    // oxlint-disable-next-line no-await-in-loop
    const outcome = await Promise.race([
      page
        .waitForURL(left, { timeout: 60_000 })
        .then(() => 'in' as const)
        .catch(() => 'timeout' as const),
      page
        .getByText(/too many requests/iu)
        .waitFor({ timeout: 60_000 })
        .then(() => 'throttled' as const)
        .catch(() => 'timeout' as const),
    ]);
    if (outcome !== 'throttled' || attempt === 3) break;
    test.info().setTimeout(test.info().timeout + 61_000);
    // oxlint-disable-next-line no-await-in-loop
    await page.waitForTimeout(61_000);
  }

  await page.waitForURL(left, { timeout: 60_000 });
  await expect(page.locator('h1').first()).toBeVisible({ timeout: 60_000 });
}

export async function sessionCookies(
  browser: Browser,
  account: Account,
): Promise<readonly Cookie[]> {
  const context = await browser.newContext({ baseURL: BASE_URL });
  try {
    await signIn(await context.newPage(), account);
    return (await context.storageState()).cookies;
  } finally {
    await context.close();
  }
}

export async function useSession(page: Page, cookies: readonly Cookie[]): Promise<void> {
  await page.context().addCookies([...cookies]);
}
