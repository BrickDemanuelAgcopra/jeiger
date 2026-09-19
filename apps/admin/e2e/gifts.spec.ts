/**
 * Money ▸ Gifts (P76 · TASK-076b · `HOME-5`; feature map §40).
 *
 * - **Finance/Billing** (`permission.finance.manage` + `permission.refund.issue`)
 *   sees the gift with what was charged, the payout less commission, and the
 *   per-currency totals; refunds it; and is told the truth about the money:
 *   this deployment has no Stripe keys, so the gift is closed and the Refund
 *   column says the refund has not gone through — the retry is offered, not a
 *   "refund issued" the processor never saw.
 * - **Customer Support** holds neither permission and is refused the page.
 */

import { expect, test, type Cookie } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  apiIsUp,
  cleanUpAccounts,
  databaseIsLocal,
  plantGift,
  relaxInternalMfa,
  restoreInternalMfa,
  seedStaff,
  STACK_REQUIRED,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 'p76gifts';

let finance: StaffAccount | undefined;
let financeSession: readonly Cookie[] = [];
let supportSession: readonly Cookie[] = [];
let productName = '';

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  await relaxInternalMfa();
  finance = await seedStaff({ prefix: PREFIX, role: 'finance_billing' });
  financeSession = await sessionCookies(browser, finance);
  const support = await seedStaff({ prefix: PREFIX, role: 'customer_support' });
  supportSession = await sessionCookies(browser, support);

  productName = `Chocolate cake ${Date.now().toString(36)}`;
  await plantGift({ productName, businessName: 'Corner Bakery' });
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

test('finance sees a gift and its money, and a refund that did not reach Stripe says so', async ({
  page,
}) => {
  await useSession(page, financeSession);
  await page.goto('/money/gifts?status=active');

  const row = page.getByRole('row', { name: new RegExp(productName) });
  await expect(row).toContainText('active');
  await expect(row).toContainText('£26.50');
  await expect(row).toContainText('£22.50');
  await expect(page.getByTestId('gift-totals')).toContainText('GBP');

  await row.getByRole('button', { name: `Refund: ${productName}` }).click();
  // Refunded, so it leaves the "active" filter the page revalidates into.
  await expect(row).toHaveCount(0);

  await page.goto('/money/gifts?status=refunded');
  const refunded = page.getByRole('row', { name: new RegExp(productName) });
  await expect(refunded).toContainText('refunded');
  await expect(refunded).toContainText('not issued — retry');
  await expect(refunded.getByRole('button', { name: `Refund: ${productName}` })).toBeVisible();
});

test('customer support is not shown the finance console', async ({ page }) => {
  await useSession(page, supportSession);
  await page.goto('/money/gifts');
  await expect(page.getByText(productName)).toHaveCount(0);
});
