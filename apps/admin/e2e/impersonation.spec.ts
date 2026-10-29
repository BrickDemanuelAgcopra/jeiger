/**
 * Ending an impersonation returns the operator to the console (`AUTH-7`;
 * TASK-199b).
 *
 * "End impersonation" used to be a Server Action. The operator's refresh
 * cookie is path-scoped to `/api/auth`, so the action never had it: the
 * impersonation was revoked and the operator was then signed out instead of
 * restored. It is now `POST /api/auth/end-impersonation`. While the
 * impersonation runs, `POST /api/auth/refresh` refuses with 409, so a console
 * tab's refresher cannot swap the operator back without the closing audit row.
 */

import { expect, test } from '@playwright/test';

import { signIn } from './support/console';
import {
  apiIsUp,
  cleanUpAccounts,
  databaseIsLocal,
  relaxInternalMfa,
  restoreInternalMfa,
  seedConsumer,
  seedStaff,
  STACK_REQUIRED,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 't199bimp';

let operator: StaffAccount | undefined;
let subject: StaffAccount | undefined;

test.beforeAll(async () => {
  // Two registrations and a sign-in, each an Argon2id hash.
  test.setTimeout(180_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;
  await relaxInternalMfa();
  operator = await seedStaff({ prefix: PREFIX, role: 'customer_support' });
  subject = await seedConsumer(PREFIX);
});

test.afterAll(async () => {
  if (operator === undefined) return;
  await restoreInternalMfa();
  await cleanUpAccounts(PREFIX);
});

test.beforeEach(() => {
  test.skip(operator === undefined || subject === undefined, STACK_REQUIRED);
});

test('end impersonation stops it and puts the operator back in the console', async ({
  page,
  context,
}) => {
  test.setTimeout(180_000);
  if (operator === undefined || subject === undefined) return;

  await signIn(page, operator);
  await page.goto(`/users/${subject.userId}`);

  const form = page
    .locator('form')
    .filter({ has: page.getByRole('button', { name: 'Impersonate', exact: true }) });
  await form.getByLabel('Reason').fill('TASK-199b end-impersonation proof');
  await form.getByRole('button', { name: 'Impersonate', exact: true }).click();

  // The cookies arrive on the Server Action's response: navigating before it
  // lands aborts it and the browser never stores them (CI run 40444656011).
  await expect
    .poll(async () => (await context.cookies()).some((cookie) => cookie.name === 'jga_imp'), {
      message: 'the impersonation never set jga_imp',
      timeout: 30_000,
    })
    .toBe(true);

  await page.goto('/');
  await expect(
    page.getByRole('heading', { name: 'You are acting as another account' }),
  ).toBeVisible({ timeout: 30_000 });

  // A refresh now would swap the operator back without the closing audit row.
  const refused = await page.request.post('/api/auth/refresh');
  expect(refused.status()).toBe(409);

  await page.getByRole('button', { name: 'End impersonation and return to the console' }).click();

  // Restored, not signed out: before TASK-199b this ended on /login.
  await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible({
    timeout: 30_000,
  });
  expect(new URL(page.url()).pathname).toBe('/');
  const after = await context.cookies();
  expect(after.some((cookie) => cookie.name === 'jga_imp')).toBe(false);
  expect(after.some((cookie) => cookie.name === 'jga_rt')).toBe(true);
});
