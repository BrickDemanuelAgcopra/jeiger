/**
 * Money — a venue's cost-share payouts (P77 · TASK-077b · `CS-8`, `PAY-3`;
 * feature map §28 "Receive payouts").
 *
 * - A **Billing only** member — who holds `permission.billing.manage` and
 *   nothing else — sees an event paid out to this business: what was agreed,
 *   what was collected, the payout net of JEIGER's commission, and when.
 * - A **Marketing** member, who does not hold the permission, is told which
 *   permission it takes instead of a table.
 *
 * The settlement is planted (`plantPaidOutSettlement`): the charge and the
 * transfer are the API's integration suite's subject, against a real webhook
 * signature.
 */

import { expect, test } from '@playwright/test';

import { signIn } from './support/dashboard';
import {
  apiIsUp,
  claimAndApprove,
  databaseIsLocal,
  grantBusinessRole,
  plantPaidOutSettlement,
  seedAccount,
  seedCategory,
  seedStaff,
  seedUnclaimedBusiness,
  STACK_REQUIRED,
  type Account,
} from './support/fixtures';

const PREFIX = 'p77settle';

interface Fixtures {
  readonly billing: Account;
  readonly marketer: Account;
  readonly businessId: string;
}

let fixtures: Fixtures | undefined;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  const unique = Date.now().toString(36);
  const [owner, billing, marketer, operator, category] = await Promise.all([
    seedAccount(PREFIX),
    seedAccount(PREFIX),
    seedAccount(PREFIX),
    seedStaff(PREFIX, 'business_verification'),
    seedCategory(`${PREFIX}-cat-${unique}`),
  ]);
  const { id: businessId } = await seedUnclaimedBusiness({
    name: `${PREFIX} Harbour Bistro ${unique}`,
    slug: `${PREFIX}-bistro-${unique}`,
    categoryId: category.id,
  });
  await claimAndApprove({ claimant: owner, operator, businessId });
  await Promise.all([
    grantBusinessRole({ userId: billing.userId, businessId, role: 'business.billing_only' }),
    grantBusinessRole({ userId: marketer.userId, businessId, role: 'business.marketing' }),
  ]);
  await plantPaidOutSettlement(businessId);
  fixtures = { billing, marketer, businessId };
});

test('billing sees an event paid out to the venue, net of commission', async ({ page }) => {
  test.skip(fixtures === undefined, STACK_REQUIRED);
  if (fixtures === undefined) return;

  await signIn(page, fixtures.billing);
  await page.goto(`/b/${fixtures.businessId}/money`);
  await expect(page.getByRole('heading', { level: 1, name: 'Money' })).toBeVisible();

  const row = page.getByRole('row', { name: /Untitled event/u });
  await expect(row).toContainText('Paid');
  await expect(row).toContainText('£60.00');
  await expect(row).toContainText('£54.00');
  await expect(row).toContainText('after £6.00 commission');
});

test('a member without permission.billing.manage is told which permission it takes', async ({
  page,
}) => {
  test.skip(fixtures === undefined, STACK_REQUIRED);
  if (fixtures === undefined) return;

  await signIn(page, fixtures.marketer);
  await page.goto(`/b/${fixtures.businessId}/money`);
  await expect(page.getByText('permission.billing.manage')).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
});
