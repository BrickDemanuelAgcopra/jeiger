/**
 * A dashboard session outlives its access token (`AUTH-3`; TASK-199b).
 *
 * The owner's bounce: `jgb_at`'s `maxAge` is the access-token lifetime, the
 * dashboard had no refresh, so the first click after it lapsed (15 minutes by
 * default) went to `/login`. This shortens `security.access_token_ttl_minutes`
 * to 2, signs in, opens a second tab in the same browser, keeps both open past
 * the second token's expiry, and then navigates in each: still signed in, on a
 * newer token. Before TASK-199b the navigation landed on `/login`.
 *
 * Two tabs, because each runs its own refresher from the same expiry cookie,
 * and two refreshes with one token are one success and one `reuse_detected`,
 * which revokes the family (prod operator, 2026-10-27). So the spec also reads
 * the account's sessions: none revoked as a reuse.
 *
 * Two minutes rather than one: the refresher runs a minute before expiry, so a
 * one-minute token would be refreshed every five seconds.
 */

import { expect, test, type Cookie } from '@playwright/test';

import { signIn } from './support/dashboard';
import {
  apiIsUp,
  cleanUp,
  databaseIsLocal,
  restoreGlobalConfig,
  seedAccount,
  sessionRevocations,
  setGlobalConfig,
  STACK_REQUIRED,
  type Account,
} from './support/fixtures';

const PREFIX = 't199bref';
const TTL_KEY = 'security.access_token_ttl_minutes';

let account: Account | undefined;
let previousTtl: unknown;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;
  account = await seedAccount(PREFIX);
  previousTtl = await setGlobalConfig(TTL_KEY, 2);
});

test.afterAll(async () => {
  if (account === undefined) return;
  await restoreGlobalConfig(TTL_KEY, previousTtl);
  await cleanUp(PREFIX);
});

test.beforeEach(() => {
  test.skip(account === undefined, STACK_REQUIRED);
});

function expiryOf(cookies: readonly Cookie[]): number {
  const value = cookies.find((cookie) => cookie.name === 'jgb_at_exp')?.value;
  return value === undefined ? Number.NaN : Number.parseInt(value, 10);
}

test('two tabs stay signed in past two token lifetimes, with no reuse revocation', async ({
  page,
  context,
}) => {
  test.setTimeout(420_000);
  if (account === undefined) return;

  await signIn(page, account);
  const first = expiryOf(await context.cookies());
  expect(first, 'no jgb_at_exp after signing in').toBeGreaterThan(Date.now());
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
