/**
 * Signing in to the console from a spec.
 *
 * Through the **form**, not through a BFF route: every mutation checks CSRF,
 * and a `request` fixture carries the cookie but not the `x-jeiger-csrf`
 * header the double-submit needs. The form submits the hidden field instead,
 * which is exactly why that field exists — and it means this helper exercises
 * the same path a person does.
 *
 * The generous timeout is the Argon2id hash, which is deliberately expensive:
 * `CREDENTIAL_TIMEOUT_MS` in `lib/server/api-client.ts` records the same number
 * and the same reason.
 *
 * ## Once per spec file, not once per test
 *
 * `POST /auth/login` is in the `auth` throttle bucket — 20 a minute per address
 * — and each attempt costs an Argon2id hash. A suite of twenty tests that each
 * signed in would spend minutes hashing and would trip that bucket, which is a
 * suite that fails for a reason that is not a defect. So {@link sessionCookies}
 * signs in once in a throwaway context and {@link useSession} hands the cookies
 * to each test's own page.
 *
 * The cookies are the *whole* session — `jga_at`, `jga_rt`, `jga_at_exp` and
 * `jga_csrf` — so a page given them is indistinguishable from one that signed
 * in, including for the CSRF double-submit.
 */

import { expect, type Browser, type Cookie, type Page } from '@playwright/test';

import type { StaffAccount } from './fixtures';

/** The same origin `playwright.config.ts` builds and serves. */
const BASE_URL =
  process.env['ADMIN_E2E_BASE_URL'] ?? `http://localhost:${process.env['ADMIN_E2E_PORT'] ?? 3003}`;

/** Sign in on this page and land on the dashboard. */
export async function signIn(page: Page, account: StaffAccount): Promise<void> {
  await page.goto('/login');
  await page.getByLabel(/email address/iu).fill(account.email);
  await page.getByLabel(/^password/iu).fill(account.password);
  await page.getByRole('button', { name: /sign in/iu }).click();

  // The dashboard's own heading, so this waits for the console rather than for
  // a URL that a gate could still redirect away from.
  await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible({
    timeout: 60_000,
  });
}

/** Sign in once, in a context that is thrown away, and keep the cookies. */
export async function sessionCookies(
  browser: Browser,
  account: StaffAccount,
): Promise<readonly Cookie[]> {
  const context = await browser.newContext({ baseURL: BASE_URL });
  try {
    await signIn(await context.newPage(), account);
    return (await context.storageState()).cookies;
  } finally {
    await context.close();
  }
}

/** Give a test's page a session that was established once. */
export async function useSession(page: Page, cookies: readonly Cookie[]): Promise<void> {
  await page.context().addCookies([...cookies]);
}

/**
 * What the public `/flags/evaluate` answers, with no session at all.
 *
 * The acceptance criterion is about the *public* route changing, so this
 * deliberately does not reuse the browser's cookies — a resolution that
 * depended on being signed in would prove something narrower than what was
 * claimed.
 */
export async function publicFlagValue(key: string): Promise<boolean | undefined> {
  const base = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';
  const response = await fetch(`${base}/api/v1/flags/evaluate`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) return undefined;

  const payload = (await response.json()) as { flags?: Record<string, boolean> };
  return payload.flags?.[key];
}
