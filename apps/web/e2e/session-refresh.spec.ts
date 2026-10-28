/**
 * A consumer session survives two tabs refreshing it (`AUTH-3`; TASK-199b).
 *
 * The consumer site has refreshed silently since P07, but each tab runs its own
 * `SessionRefresher` from the same `jg_at_exp`, and two refreshes with one
 * token are one success and one `reuse_detected`, which revokes the family
 * (prod operator, 2026-10-27). This shortens
 * `security.access_token_ttl_minutes` to 2, opens two tabs on one browser,
 * keeps both open past the second token's expiry, then checks both are still
 * signed in and that no session was revoked as a reuse.
 */

import { expect, test, type Cookie } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import {
  cleanUpAccounts,
  clearConfig,
  databaseIsLocal,
  sessionRevocations,
  setConfig,
  userIdByDisplayName,
} from './support/fixtures';

const PREFIX = 't199bweb';
const TTL_KEY = 'security.access_token_ttl_minutes';

let ready = false;

test.beforeAll(async () => {
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;
  await setConfig(TTL_KEY, 2);
  ready = true;
});

test.afterAll(async () => {
  if (!ready) return;
  await clearConfig(TTL_KEY);
  await cleanUpAccounts(PREFIX);
});

test.beforeEach(() => {
  test.skip(!ready, API_REQUIRED);
});

function expiryOf(cookies: readonly Cookie[]): number {
  const value = cookies.find((cookie) => cookie.name === 'jg_at_exp')?.value;
  return value === undefined ? Number.NaN : Number.parseInt(value, 10);
}

test('two tabs stay signed in past two token lifetimes, with no reuse revocation', async ({
  page,
  context,
}) => {
  test.setTimeout(420_000);

  const fresh = { ...freshAccount(), displayName: `${PREFIX} ${Date.now().toString(36)}` };
  await registerThroughForm(page, fresh);
  await page.goto('/');
  const account = { userId: await userIdByDisplayName(fresh.displayName) };
  const first = expiryOf(await context.cookies());
  expect(first, 'no jg_at_exp after signing in').toBeGreaterThan(Date.now());
  // The shortened TTL took: the token dies within two minutes.
  expect(first - Date.now()).toBeLessThanOrEqual(2 * 60_000 + 5_000);

  // A second tab in the same browser: same cookies, its own refresher, both
  // scheduled from the same expiry.
  const second = await context.newPage();
  await second.goto('/');

  // Keep both open until 15 s past the SECOND token's expiry: two rotations,
  // each of which two timers wanted to make.
  await expect
    .poll(() => Date.now(), { timeout: 330_000, intervals: [5_000] })
    .toBeGreaterThan(first + 2 * 60_000 + 15_000);

  const cookies = await context.cookies();
  expect(expiryOf(cookies), 'the refreshers never rotated the session').toBeGreaterThan(
    first + 60_000,
  );

  // Both tabs: a signed-in visit to /login is sent on, so the URL is final
  // after `goto` (`not.toHaveURL` would pass at once and prove nothing).
  for (const tab of [page, second]) {
    // oxlint-disable-next-line no-await-in-loop -- one tab, then the other.
    await tab.goto('/login');
    expect(new URL(tab.url()).pathname).not.toBe('/login');
  }

  // The API side: one live family, nothing revoked as a reuse.
  const reasons = await sessionRevocations(account.userId);
  expect(reasons).not.toContain('reuse_detected');
  expect(reasons).toContain(null);
});
