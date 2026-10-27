/**
 * A console session outlives its access token (`AUTH-3`; TASK-199b).
 *
 * The same bounce as on the dashboard: `jga_at`'s `maxAge` is the access-token
 * lifetime, the console had no refresh, so the first click after it lapsed (15
 * minutes by default) went to `/login`. This shortens `security.access_token_ttl_minutes`
 * to 2, signs in, keeps the page open past the first token's expiry and then
 * navigates: still signed in, on a newer token. Before TASK-199b the
 * navigation landed on `/login`.
 *
 * Two minutes rather than one: the refresher runs a minute before expiry, so a
 * one-minute token would be refreshed every five seconds.
 */

import { expect, test, type Cookie } from '@playwright/test';

import { signIn } from './support/console';
import {
  apiIsUp,
  cleanUpAccounts,
  databaseIsLocal,
  relaxInternalMfa,
  removeConfig,
  restoreInternalMfa,
  seedStaff,
  STACK_REQUIRED,
  writeConfig,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 't199bars';
const TTL_KEY = 'security.access_token_ttl_minutes';

let account: StaffAccount | undefined;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;
  await relaxInternalMfa();
  account = await seedStaff({ prefix: PREFIX, role: 'readonly_auditor' });
  // A fresh CI database holds no row for the key, so removing it afterwards is
  // the restore, as `entitlements.spec.ts` does for its own key.
  await writeConfig(TTL_KEY, 2);
});

test.afterAll(async () => {
  if (account === undefined) return;
  await removeConfig(TTL_KEY);
  await restoreInternalMfa();
  await cleanUpAccounts(PREFIX);
});

test.beforeEach(() => {
  test.skip(account === undefined, STACK_REQUIRED);
});

function expiryOf(cookies: readonly Cookie[]): number {
  const value = cookies.find((cookie) => cookie.name === 'jga_at_exp')?.value;
  return value === undefined ? Number.NaN : Number.parseInt(value, 10);
}

test('still signed in after the first access token has expired', async ({ page, context }) => {
  test.setTimeout(330_000);
  if (account === undefined) return;

  await signIn(page, account);
  const first = expiryOf(await context.cookies());
  expect(first, 'no jga_at_exp after signing in').toBeGreaterThan(Date.now());
  // The shortened TTL took: the token dies within two minutes.
  expect(first - Date.now()).toBeLessThanOrEqual(2 * 60_000 + 5_000);

  // Keep the page open until 15 s past the first token's expiry.
  await expect
    .poll(() => Date.now(), { timeout: 200_000, intervals: [5_000] })
    .toBeGreaterThan(first + 15_000);

  const cookies = await context.cookies();
  expect(expiryOf(cookies), 'the refresher never rotated the session').toBeGreaterThan(first);
  expect(cookies.some((cookie) => cookie.name === 'jga_at')).toBe(true);

  // `goto` resolves after `proxy.ts`'s redirect, so the URL is final here
  // (`not.toHaveURL` would pass at once and prove nothing).
  await page.goto('/');
  expect(new URL(page.url()).pathname).not.toBe('/login');
  await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible();
});
