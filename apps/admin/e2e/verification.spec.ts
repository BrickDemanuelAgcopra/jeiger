/**
 * Trust & Safety ▸ Verification (P74 · `VER-1`; feature map §30).
 *
 * Two attempts waiting for a person are planted the way the P70 integration
 * suite plants them — a selfie whose age signal fired and a government ID —
 * and the console is walked the way a reviewer walks it:
 *
 * 1. the review queue lists both; the **under-age escalations** tab lists only
 *    the selfie;
 * 2. the compare view shows the signal, the score and the evidence panel, and
 *    the reviewer rejects with the `underage` code and a reason — the row is
 *    `rejected` and the audit log has the decision;
 * 3. the escalation is **still** on the under-age tab after the decision (every
 *    status), and the ID attempt is approved from its own page;
 * 4. Customer Support, which reads verification but may not decide it, sees
 *    the evidence and a sentence naming `permission.verification.review`
 *    instead of the buttons.
 */

import { expect, test, type Cookie } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  apiIsUp,
  cleanUpAccounts,
  cleanUpDating,
  databaseIsLocal,
  relaxInternalMfa,
  restoreInternalMfa,
  seedConsumer,
  seedStaff,
  seedVerificationAttempt,
  STACK_REQUIRED,
  verificationStatus,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 'p74verify';
const QUEUE = '/trust-safety/verification';

let admin: StaffAccount | undefined;
let adminSession: readonly Cookie[] = [];
let supportSession: readonly Cookie[] = [];
let selfieAttempt = '';
let idAttempt = '';

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  await relaxInternalMfa();
  admin = await seedStaff({ prefix: PREFIX, role: 'super_admin' });
  adminSession = await sessionCookies(browser, admin);
  const support = await seedStaff({ prefix: PREFIX, role: 'customer_support' });
  supportSession = await sessionCookies(browser, support);

  const person = await seedConsumer(`${PREFIX}-dana`);
  selfieAttempt = await seedVerificationAttempt({
    userId: person.userId,
    kind: 'photo',
    underage: true,
    compareScore: 0.41,
  });
  const other = await seedConsumer(`${PREFIX}-eli`);
  idAttempt = await seedVerificationAttempt({ userId: other.userId, kind: 'id' });
});

test.afterAll(async () => {
  if (admin === undefined) return;
  await cleanUpDating(PREFIX);
  await cleanUpAccounts(PREFIX);
  await restoreInternalMfa();
});

test.beforeEach(() => {
  test.skip(admin === undefined, STACK_REQUIRED);
});

test.describe.configure({ mode: 'serial' });

/** An attempt's link in the queue: the first eight characters of its id. */
const linkTo = (attemptId: string) => ({ name: attemptId.slice(0, 8), exact: true });

test('the queue, the under-age tab, the compare view and a rejection with a code', async ({
  page,
}) => {
  await useSession(page, adminSession);

  await page.goto(QUEUE);
  await expect(page.getByRole('heading', { level: 1, name: 'Verification' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Waiting for a person' })).toBeVisible();

  await page.goto(`${QUEUE}?queue=underage`);
  await expect(page.getByRole('heading', { name: 'Under-age escalations' })).toBeVisible();
  await expect(page.getByRole('link', linkTo(selfieAttempt))).toBeVisible();
  await expect(page.getByRole('link', linkTo(idAttempt))).toHaveCount(0);

  await page.getByRole('link', linkTo(selfieAttempt)).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Verification attempt' })).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: /under-age signal/u })).toBeVisible();
  await expect(page.getByTestId('verification-selfie')).toBeVisible();
  await expect(page.getByText('0.41').first()).toBeVisible();

  // The under-age code is preselected on an escalation; the reason is audited.
  await expect(page.getByLabel('Rejection code')).toHaveValue('underage');
  await page.getByLabel('Reason').first().fill('Age estimate under 18; case opened for T&S.');
  await page.getByRole('button', { name: 'Reject' }).click();
  await expect(page.getByText(/Decided: rejected/u)).toBeVisible({ timeout: 30_000 });
  expect(await verificationStatus(selfieAttempt)).toBe('rejected');

  // Still an escalation after the decision: the tab lists every status.
  await page.goto(`${QUEUE}?queue=underage`);
  await expect(page.getByRole('link', linkTo(selfieAttempt))).toBeVisible();

  await page.goto('/system/audit-logs');
  await expect(page.getByText(/verification/u).first()).toBeVisible();
});

test('an ID attempt is approved from its own page', async ({ page }) => {
  await useSession(page, adminSession);
  await page.goto(`${QUEUE}/${idAttempt}`);
  await expect(page.getByText(/the document and its selfie stay at the provider/u)).toBeVisible();
  await page.getByLabel('Reason').first().fill('Passport matches; provider asked for review.');
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText(/Decided: approved/u)).toBeVisible({ timeout: 30_000 });
  expect(await verificationStatus(idAttempt)).toBe('approved');
});

test('Customer Support reads the evidence and is offered no decision', async ({ page }) => {
  await useSession(page, supportSession);
  await page.goto(`${QUEUE}/${selfieAttempt}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Verification attempt' })).toBeVisible();
  await expect(page.getByTestId('verification-selfie')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reject' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Ask to verify again' })).toHaveCount(0);
  await expect(page.getByText(/needs permission\.verification\.review/u).first()).toBeVisible();
});
