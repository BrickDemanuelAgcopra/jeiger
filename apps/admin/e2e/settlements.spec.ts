/**
 * Money ▸ Cost-Share Settlements, Refunds, Payouts, Disputes (P77 · TASK-077b ·
 * `CS-8`, `PAY-3`; feature map §40; ADR-085).
 *
 * - **Finance/Billing** opens a settlement held because its venue cannot be
 *   paid, releases the hold — it returns to "scheduled", and in this keyless
 *   deployment the charge job leaves it there — and then cancels it. Each
 *   decision is offered only while the API's `actions` allow it, so the
 *   release button is gone once the hold is.
 * - The three ledger views render for finance.
 * - **Customer Support** holds neither permission and reads a refusal, not a
 *   settlement.
 */

/* oxlint-disable no-await-in-loop -- one page, visited one ledger at a time on purpose. */

import { expect, test, type Cookie } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  apiIsUp,
  cleanUpAccounts,
  databaseIsLocal,
  plantHeldSettlement,
  relaxInternalMfa,
  restoreInternalMfa,
  seedStaff,
  STACK_REQUIRED,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 'p77settle';

let finance: StaffAccount | undefined;
let financeSession: readonly Cookie[] = [];
let supportSession: readonly Cookie[] = [];
let settlementId = '';

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  await relaxInternalMfa();
  finance = await seedStaff({ prefix: PREFIX, role: 'finance_billing' });
  financeSession = await sessionCookies(browser, finance);
  const support = await seedStaff({ prefix: PREFIX, role: 'customer_support' });
  supportSession = await sessionCookies(browser, support);
  settlementId = await plantHeldSettlement();
});

test.afterAll(async () => {
  if (finance === undefined) return;
  await cleanUpAccounts(PREFIX);
  await restoreInternalMfa();
});

test.beforeEach(() => {
  test.skip(finance === undefined, STACK_REQUIRED);
});

test.describe.configure({ mode: 'serial' });

test('finance releases a held settlement and then cancels it', async ({ page }) => {
  await useSession(page, financeSession);
  await page.goto('/money/cost-share-settlements?status=on_hold');
  await expect(page.getByTestId('settlement-totals')).toContainText('GBP');

  await page.goto(`/money/cost-share-settlements/${settlementId}`);
  const terms = page.getByTestId('settlement-terms');
  await expect(terms).toContainText('on_hold');
  await expect(terms).toContainText('held: venue not payable');
  await expect(terms).toContainText('£42.00');
  await expect(page.getByText('the loser pays 100%')).toBeVisible();

  // Each decision redirects with `?done=`: the control that asked is gone once
  // the hold is, so a message kept in its form would unmount with it (P52).
  await page.getByRole('button', { name: 'Release hold: Untitled event' }).click();
  await page.waitForURL(/\?done=release$/u);
  await expect(page.getByTestId('settlement-done')).toHaveText('Hold released.');
  await expect(terms).toContainText('scheduled');
  await expect(page.getByRole('button', { name: 'Release hold: Untitled event' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Cancel settlement: Untitled event' }).click();
  await page.waitForURL(/\?done=cancel$/u);
  await expect(page.getByTestId('settlement-done')).toHaveText('Settlement cancelled.');
  await expect(terms).toContainText('cancelled');
  await expect(terms).toContainText('admin cancelled');
  await expect(page.getByText('Nothing to decide here now.')).toBeVisible();
});

test('the refund, payout and dispute ledgers render for finance', async ({ page }) => {
  await useSession(page, financeSession);
  for (const [path, heading] of [
    ['/money/refunds', 'Refunds'],
    ['/money/payouts', 'Payouts'],
    ['/money/disputes', 'Disputes'],
  ] as const) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    await expect(page.getByText('You do not hold the permission')).toHaveCount(0);
  }
});

test('customer support is refused the settlement console', async ({ page }) => {
  await useSession(page, supportSession);
  await page.goto('/money/cost-share-settlements');
  await expect(page.getByTestId('settlement-totals')).toHaveCount(0);
  await expect(page.getByText('Untitled event')).toHaveCount(0);
});
