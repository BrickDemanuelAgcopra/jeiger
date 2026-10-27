/**
 * Sign out revokes the session on the API, not only in this browser (`AUTH-3`;
 * TASK-199).
 *
 * The Sign out button used to post to a Server Action at the page's own path.
 * The refresh cookie is path-scoped to `/api/auth`, so the action never had it,
 * never called `/auth/logout`, and the refresh-token family stayed alive: a
 * copy of `jga_rt` taken before sign-out could still mint a session. The button
 * now posts a native form to `POST /api/auth/logout`, so this asserts the claim
 * that matters — the old refresh token is refused by the API afterwards — and
 * not only that the cookies are gone.
 */

import { expect, test } from '@playwright/test';

import { signIn } from './support/console';
import {
  apiIsUp,
  authPost,
  cleanUpAccounts,
  databaseIsLocal,
  relaxInternalMfa,
  restoreInternalMfa,
  seedStaff,
  STACK_REQUIRED,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 't199aso';

let account: StaffAccount | undefined;

test.beforeAll(async () => {
  // Registration and sign-in each cost an Argon2id hash.
  test.setTimeout(180_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;
  await relaxInternalMfa();
  account = await seedStaff({ prefix: PREFIX, role: 'readonly_auditor' });
});

test.afterAll(async () => {
  if (account === undefined) return;
  await restoreInternalMfa();
  await cleanUpAccounts(PREFIX);
});

test.beforeEach(() => {
  test.skip(account === undefined, STACK_REQUIRED);
});

test('sign out revokes the refresh token on the API and lands on /login', async ({
  page,
  context,
}) => {
  test.setTimeout(180_000);
  if (account === undefined) return;

  await signIn(page, account);
  const refresh = (await context.cookies()).find((cookie) => cookie.name === 'jga_rt');
  expect(refresh, 'no refresh cookie after signing in').toBeDefined();

  await page.getByRole('button', { name: /sign out/iu }).click();
  await expect(page).toHaveURL(/\/login(?:\?|$)/u, { timeout: 30_000 });

  const after = await context.cookies();
  for (const name of ['jga_at', 'jga_rt', 'jga_at_exp']) {
    expect(
      after.find((cookie) => cookie.name === name),
      `${name} left behind`,
    ).toBeUndefined();
  }

  // The proof: the token the browser held is dead on the API, not only gone
  // from the browser. Before TASK-199 this answered 200 with a new session.
  const replay = await authPost('/auth/refresh', { refreshToken: refresh?.value });
  expect(replay.status).toBe(401);
});
