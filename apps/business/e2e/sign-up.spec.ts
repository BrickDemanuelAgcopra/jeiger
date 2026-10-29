/**
 * Create a business account on business.jeiger.com — TASK-198 (`AUTH-1`; PRD
 * §12 q1305, q1306 = Option A).
 *
 * The three paths the prod operator asked for, on Chromium and WebKit:
 *
 * 1. **A new email** — `/login` → "Create a business account" → `/signup` →
 *    signed in on `/start`, the Add / Claim page.
 * 2. **An email the consumer site already registered** — the one sentence,
 *    then the sign-in form inline on the same page, the address still filled
 *    and never in a URL → the password → `/start`.
 * 3. **The account works on the consumer site** — the business-made account
 *    signs in at `POST /auth/login`, the call jeiger.com's sign-in makes (the
 *    web app is not running in this job; the account and the endpoint are the
 *    same, which is the point of q1306).
 */

import { expect, test } from '@playwright/test';

import {
  apiIsUp,
  authPost,
  cleanUp,
  databaseIsLocal,
  freshAccount,
  seedAccount,
  STACK_REQUIRED,
  verifiedAccountNamed,
  type Account,
} from './support/fixtures';

const PREFIX = 't198signup';

let consumer: Account | undefined;

test.beforeAll(async () => {
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;
  // `seedAccount` registers through `POST /auth/register` — a consumer account.
  consumer = await seedAccount(PREFIX);
});

test.afterAll(async () => {
  if (!(await databaseIsLocal())) return;
  await cleanUp(PREFIX);
});

test.beforeEach(() => {
  test.skip(consumer === undefined, STACK_REQUIRED);
});

test('a new email gets an account, signed in, on /start; the consumer site signs in with it', async ({
  page,
}) => {
  const fresh = freshAccount(PREFIX);

  await page.goto('/login');
  await page.getByRole('link', { name: 'Create a business account' }).click();
  await expect(page).toHaveURL(/\/signup$/u);

  const form = page.getByTestId('sign-up-form');
  await form.getByLabel('Display name').fill(fresh.displayName);
  await form.getByLabel('Email address').fill(fresh.email);
  await form.getByLabel('Password').fill(fresh.password);
  await form.getByRole('button', { name: 'Create account' }).click();

  await expect(page).toHaveURL(/\/start(?:\?|$)/u, { timeout: 60_000 });
  await expect(page.getByRole('link', { name: /add a business/iu }).first()).toBeVisible();
  const cookies = await page.context().cookies();
  expect(cookies.some((cookie) => cookie.name === 'jgb_at')).toBe(true);

  // Path 3: the same account, the consumer site's sign-in call.
  await verifiedAccountNamed(fresh.displayName);
  const login = await authPost('/auth/login', { email: fresh.email, password: fresh.password });
  expect(login.status).toBe(200);
});

test('an email the consumer site registered is told to sign in, and lands on /start', async ({
  page,
}) => {
  await page.goto('/signup');
  const form = page.getByTestId('sign-up-form');
  await form.getByLabel('Email address').fill(consumer!.email);
  await form.getByLabel('Password').fill(`${consumer!.password}-not-used`);
  await form.getByRole('button', { name: 'Create account' }).click();

  // Signed in right here: same page, the address carried from the form.
  const inline = page.getByTestId('sign-in-instead');
  await expect(
    inline.getByText(
      'You already have a JEIGER account with this email. Sign in with that account.',
    ),
  ).toBeVisible({ timeout: 60_000 });
  await expect(page).toHaveURL(/\/signup$/u);
  await expect(inline.getByLabel(/email address/iu)).toHaveValue(consumer!.email);
  await inline.getByLabel(/^password/iu).fill(consumer!.password);
  await inline.getByRole('button', { name: /sign in/iu }).click();

  await expect(page).toHaveURL(/\/start(?:\?|$)/u, { timeout: 60_000 });
  expect(page.url()).not.toContain(encodeURIComponent(consumer!.email));
});
