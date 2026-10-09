/**
 * Gifts at the counter (P76 · TASK-076b · `HOME-5` "business fulfils/redeems").
 *
 * - A **Restaurant Host** — who holds `permission.gift.redeem` and edits no
 *   product — sees the gift in the list, redeems its code typed the way a
 *   person reads it off a phone (lower case, spaces), and is told it is
 *   redeemed and that the payout has not gone through (this deployment has no
 *   payout account, so the transfer is refused and retried later — the gift
 *   stays redeemed).
 * - The same code a second time is refused in words ("already been redeemed").
 * - A code that is not this business's is the same refusal as a typo.
 * - A **Marketing** member, who does not hold the permission, gets the
 *   sentence naming it rather than a form that would 403.
 *
 * The purchase is planted (`plantGift`): paying is the API's integration
 * suite's subject, against a real webhook signature.
 */

import { expect, test, type Page } from '@playwright/test';

import { signIn } from './support/dashboard';
import {
  apiIsUp,
  claimAndApprove,
  databaseIsLocal,
  grantBusinessRole,
  plantGift,
  seedAccount,
  seedCategory,
  seedStaff,
  seedUnclaimedBusiness,
  STACK_REQUIRED,
  type Account,
} from './support/fixtures';

const PREFIX = 'p76gifts';

interface Fixtures {
  readonly host: Account;
  readonly marketer: Account;
  readonly businessId: string;
  readonly code: string;
  readonly productName: string;
}

let fixtures: Fixtures | undefined;

function shown(page: Page, testId: string) {
  return page.getByTestId(testId).filter({ visible: true });
}

test.beforeAll(async () => {
  test.setTimeout(240_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  const unique = Date.now().toString(36);
  const [owner, host, marketer, operator, category] = await Promise.all([
    seedAccount(PREFIX),
    seedAccount(PREFIX),
    seedAccount(PREFIX),
    seedStaff(PREFIX, 'business_verification'),
    seedCategory(`${PREFIX}-cat-${unique}`),
  ]);
  const businessName = `${PREFIX} Corner Bakery ${unique}`;
  const { id: businessId } = await seedUnclaimedBusiness({
    name: businessName,
    slug: `${PREFIX}-bakery-${unique}`,
    categoryId: category.id,
  });
  await claimAndApprove({ claimant: owner, operator, businessId });
  await Promise.all([
    grantBusinessRole({ userId: host.userId, businessId, role: 'business.restaurant_host' }),
    grantBusinessRole({ userId: marketer.userId, businessId, role: 'business.marketing' }),
  ]);

  const productName = `Chocolate cake ${unique}`;
  const { code } = await plantGift({ businessId, productName, businessName });
  fixtures = { host, marketer, businessId, code, productName };
});

test('a host redeems a gift at the counter, once', async ({ page }) => {
  test.skip(fixtures === undefined, STACK_REQUIRED);
  if (fixtures === undefined) return;

  await signIn(page, fixtures.host);
  await page.goto(`/b/${fixtures.businessId}/gifts`);

  const list = page.getByRole('table');
  await expect(list.getByRole('row', { name: new RegExp(fixtures.productName) })).toContainText(
    'Ready to redeem',
  );

  const typed = `${fixtures.code.slice(0, 4)} ${fixtures.code.slice(4, 8)} ${fixtures.code.slice(8)}`;
  await page.getByLabel('Gift code').fill(typed.toLowerCase());
  // `exact`: since P101 the page also carries the counter-code form's "Redeem code".
  await page.getByRole('button', { name: 'Redeem', exact: true }).click();

  await expect(shown(page, 'gift-redeemed')).toContainText(`Redeemed: ${fixtures.productName}`);
  await expect(shown(page, 'gift-redeemed')).toContainText("hasn't gone through yet");

  await page.reload();
  await expect(
    page.getByRole('table').getByRole('row', { name: new RegExp(fixtures.productName) }),
  ).toContainText('Redeemed');

  await page.getByLabel('Gift code').fill(fixtures.code);
  await page.getByRole('button', { name: 'Redeem', exact: true }).click();
  await expect(page.getByText('That gift has already been redeemed.')).toBeVisible();

  await page.getByLabel('Gift code').fill('ZZZZ-ZZZZ-ZZZZ');
  await page.getByRole('button', { name: 'Redeem', exact: true }).click();
  await expect(page.getByText('That code isn’t for a gift at this business.')).toBeVisible();
});

test('a member without permission.gift.redeem is told which permission it takes', async ({
  page,
}) => {
  test.skip(fixtures === undefined, STACK_REQUIRED);
  if (fixtures === undefined) return;

  await signIn(page, fixtures.marketer);
  await page.goto(`/b/${fixtures.businessId}/gifts`);
  await expect(page.getByText('permission.gift.redeem')).toBeVisible();
  await expect(page.getByLabel('Gift code')).toHaveCount(0);
});
