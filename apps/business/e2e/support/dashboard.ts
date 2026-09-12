/**
 * Signing in to the dashboard, and the two helpers every spec shares.
 */

import { expect, type Browser, type Cookie, type Page } from '@playwright/test';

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
export async function signIn(page: Page, account: Account): Promise<void> {
  await page.goto('/login');
  await page.getByLabel(/email address/iu).fill(account.email);
  await page.getByLabel(/^password/iu).fill(account.password);
  await page.getByRole('button', { name: /sign in/iu }).click();

  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 60_000 });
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
