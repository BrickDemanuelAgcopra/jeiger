/**
 * A listing's payout onboarding reaches the API's own decision (PRD §12 q1051).
 *
 * P68's Billing screen posted `POST /businesses/:id/payouts/onboarding` with no
 * body, and `StartConnectOnboardingDto` requires `country` — so the press could
 * only ever answer 400, and no listing could open a payout account. The panel
 * now asks for the country the first time.
 *
 * Locally there is no usable Stripe Connect (or no `billing.connect_countries`),
 * so the press is refused — but with the API's deliberate **503**, which it
 * only reaches once the body validated, worded by its status (q680). The old
 * press drew the validator's 400 ("Validation failed") instead, which is what
 * this spec tells apart. Nothing is written.
 */

import { expect, test } from '@playwright/test';

import { signIn } from './support/dashboard';
import {
  apiIsUp,
  businessPayoutAccountCount,
  cleanUp,
  databaseIsLocal,
  grantBusinessRole,
  seedAccount,
  seedCategory,
  seedUnclaimedBusiness,
  STACK_REQUIRED,
  type Account,
} from './support/fixtures';

const PREFIX = 'q1051payouts';

let fixtures: { readonly member: Account; readonly businessId: string } | undefined;

test.beforeAll(async () => {
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;
  const unique = Date.now().toString(36);
  const [member, category] = await Promise.all([
    seedAccount(PREFIX),
    seedCategory(`${PREFIX}-cat-${unique}`),
  ]);
  const business = await seedUnclaimedBusiness({
    name: `${PREFIX} Cafe ${unique}`,
    slug: `${PREFIX}-cafe-${unique}`,
    categoryId: category.id,
  });
  // Billing Only holds `permission.billing.manage`, which is all the panel asks.
  await grantBusinessRole({
    userId: member.userId,
    businessId: business.id,
    role: 'business.billing_only',
  });
  fixtures = { member, businessId: business.id };
});

test.afterAll(async () => {
  if (await databaseIsLocal()) await cleanUp(PREFIX);
});

test('the payout press sends a country and reaches the payout-account rule', async ({ page }) => {
  test.skip(fixtures === undefined, STACK_REQUIRED);
  if (fixtures === undefined) return;

  await signIn(page, fixtures.member);
  await page.goto(`/b/${fixtures.businessId}/billing`);

  const panel = page.locator('form').filter({
    has: page.getByRole('button', { name: 'Set up payouts' }),
  });
  await panel.getByLabel('Country of the bank account (two letters)').fill('gb');
  await panel.getByRole('button', { name: 'Set up payouts' }).click();

  const alert = panel.getByRole('alert');
  await expect(alert).toBeVisible();
  // The API's deliberate 503, worded by status — reachable only once the body
  // validated. Before q1051 this was the validator's 400 ("Validation failed").
  await expect(alert).toHaveText('Payouts can’t be set up on this deployment right now.');
  await expect(page.getByRole('link', { name: 'Finish setting up payouts' })).toHaveCount(0);
  expect(await businessPayoutAccountCount(fixtures.businessId)).toBe(0);
});
