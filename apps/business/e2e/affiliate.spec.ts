/**
 * TASK-106p's dashboard acceptance, end to end: a business applies to the
 * affiliate program, makes links to another business's product and venue,
 * disables one, and reads what its links earned — as its owner, its Billing
 * Only member and its Marketing member, each offered exactly the section its
 * permission's routes answer (PRD §12 q1114).
 *
 * ## What is real and what is planted
 *
 * **Real, through the dashboard and P106c's routes:** applying (a field
 * refused on its box first), finding a listing by its address and making a
 * product link and a venue link from it, refusing to offer the business's own
 * listing, disabling — each asserted **in the stored row** — and the 403 a
 * Marketing member gets from the earnings route.
 *
 * **Planted, and why:** the partner's activation and its contract (an
 * administrator's acts — TASK-106l's console), and two conversions with an
 * accrual (attribution needs a paid gift and `api-worker`). Those rows are
 * append-only or keyed on this run's own business and stay; the listings and
 * accounts carry the prefix and are cleaned up.
 *
 * ## Payouts (TASK-106u)
 *
 * **Real:** P106i's balance read — the earnings held while
 * `affiliates.payout_hold_days` is unset and said so, then payable once the
 * hold and a GBP minimum are written (each set for the test and put back as
 * found), and the missing payout account named with a link to Billing.
 * **Planted:** one failed payout (the run is `api-worker`'s and transfers
 * need Stripe).
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Cookie, type Page } from '@playwright/test';

import { sessionCookies, useSession } from './support/dashboard';
import {
  activateAffiliatePartner,
  affiliateLinkRows,
  apiAs,
  apiIsUp,
  cleanUp,
  databaseIsLocal,
  grantBusinessRole,
  livePartnerOf,
  plantFailedAffiliatePayout,
  restoreGlobalConfig,
  setGlobalConfig,
  plantAffiliateConversions,
  plantLiveProduct,
  seedAccount,
  seedCategory,
  seedUnclaimedBusiness,
  setFlagState,
  STACK_REQUIRED,
  type Account,
} from './support/fixtures';

const PREFIX = 'p106p';

interface Fixtures {
  readonly owner: Account;
  readonly billing: Account;
  readonly marketing: Account;
  /** The partner: the business whose dashboard this is. */
  readonly businessId: string;
  readonly businessSlug: string;
  /** Another business, whose venue and product are linked. */
  readonly sellerId: string;
  readonly sellerSlug: string;
  readonly productId: string;
  readonly flag: string;
}

let fixtures: Fixtures | undefined;
const cookies = new Map<string, readonly Cookie[]>();

test.beforeAll(async ({ browser }) => {
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;
  await cleanUp(PREFIX);

  const unique = Date.now().toString(36);
  const [owner, billing, marketing, category] = await Promise.all([
    seedAccount(`${PREFIX}own`),
    seedAccount(`${PREFIX}bill`),
    seedAccount(`${PREFIX}mkt`),
    seedCategory(`${PREFIX}-concierge-${unique}`),
  ]);
  const businessSlug = `${PREFIX}-concierge-${unique}`;
  const sellerSlug = `${PREFIX}-bakery-${unique}`;
  const business = await seedUnclaimedBusiness({
    name: `${PREFIX} Concierge ${unique}`,
    slug: businessSlug,
    categoryId: category.id,
  });
  const seller = await seedUnclaimedBusiness({
    name: `${PREFIX} Bakery ${unique}`,
    slug: sellerSlug,
    categoryId: category.id,
  });
  const productId = await plantLiveProduct({
    businessId: seller.id,
    slug: `${PREFIX}-lemon-cake-${unique}`,
    name: `${PREFIX} Lemon cake`,
  });
  for (const [account, role] of [
    [owner, 'business.owner'],
    [billing, 'business.billing_only'],
    [marketing, 'business.marketing'],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- three grants, in order.
    await grantBusinessRole({ userId: account.userId, businessId: business.id, role });
  }
  const flag = await setFlagState('affiliates', 'enabled');

  for (const account of [owner, billing, marketing]) {
    // One sign-in per account: the auth bucket is twenty a minute (P83d).
    // oxlint-disable-next-line no-await-in-loop -- sequential, for the throttle.
    cookies.set(account.email, await sessionCookies(browser, account));
  }

  fixtures = {
    owner,
    billing,
    marketing,
    businessId: business.id,
    businessSlug,
    sellerId: seller.id,
    sellerSlug,
    productId,
    flag,
  };
});

test.afterAll(async () => {
  if (fixtures === undefined) return;
  await setFlagState('affiliates', fixtures.flag === 'enabled' ? 'enabled' : 'disabled');
  await cleanUp(PREFIX);
});

test.describe.configure({ mode: 'serial' });

function need(): Fixtures {
  test.skip(fixtures === undefined, STACK_REQUIRED);
  return fixtures as Fixtures;
}

async function as(page: Page, account: Account): Promise<void> {
  await useSession(page, cookies.get(account.email) ?? []);
}

function visible(page: Page, testId: string) {
  return page.getByTestId(testId).filter({ visible: true });
}

async function axe(page: Page): Promise<void> {
  // `color-contrast` is P28's palette question, tracked in `a11y.spec.ts`.
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .disableRules(['color-contrast'])
    .analyze();
  expect(result.violations).toEqual([]);
}

test('the owner applies, and waits for an administrator before making links', async ({ page }) => {
  test.setTimeout(120_000);
  const { owner, businessId } = need();
  await as(page, owner);

  await page.goto(`/b/${businessId}/affiliate`);
  await expect(visible(page, 'affiliate-apply-form')).toBeVisible();
  await axe(page);

  // A country that is not one is refused on its box, in words, and nothing is stored.
  const form = visible(page, 'affiliate-apply-form');
  await form.getByTestId('affiliate-apply-country').fill('X');
  await form.getByTestId('affiliate-apply').click();
  await expect(visible(page, 'affiliate-apply-refusal')).toHaveAttribute(
    'data-code',
    'validation_failed',
  );
  await expect(form.getByText('Enter a two-letter country code, like GB.')).toBeVisible();
  expect(await livePartnerOf(businessId)).toBeUndefined();

  await form.getByTestId('affiliate-apply-country').fill('gb');
  await expect(form.getByTestId('affiliate-apply-country')).toHaveValue('gb');
  await form.getByTestId('affiliate-apply').click();
  await page.waitForURL('**/affiliate?done=applied', { timeout: 60_000 });
  await expect(visible(page, 'affiliate-done')).toHaveAttribute('data-outcome', 'applied');
  expect(await livePartnerOf(businessId)).toMatchObject({ state: 'pending', country: 'GB' });
  await expect(visible(page, 'affiliate-state')).toHaveAttribute('data-state', 'pending');
  // A live partner is held, so Apply is no longer offered — the service would say `already_partner`.
  await expect(visible(page, 'affiliate-apply-form')).toHaveCount(0);

  // Links wait for the activation, and the page says so rather than offering a form that 409s.
  await visible(page, 'affiliate-other-section').click();
  await page.waitForURL(`**/b/${businessId}/affiliate-links`);
  await expect(visible(page, 'link-wait')).toHaveAttribute('data-wait', 'pending');
  await expect(visible(page, 'affiliate-find')).toHaveCount(0);
  await axe(page);
});

test('an active partner links another business’s product and venue, and disables one', async ({
  page,
}) => {
  test.setTimeout(150_000);
  const { owner, businessId, businessSlug, sellerId, sellerSlug, productId } = need();
  const partnerId = await activateAffiliatePartner(businessId, 30);
  await as(page, owner);

  await page.goto(`/b/${businessId}/affiliate-links`);
  await expect(visible(page, 'affiliate-state')).toHaveAttribute('data-state', 'active');
  await expect(visible(page, 'affiliate-window')).toHaveText('30 days');

  // Its own listing is found, and explained instead of offered (`own_target`).
  await visible(page, 'affiliate-find').fill(`https://jeiger.app/biz/${businessSlug}`);
  await visible(page, 'affiliate-find-submit').click();
  await page.waitForURL('**/affiliate-links?find=*');
  await expect(visible(page, 'found-venue')).toContainText('This is your own business.');
  await expect(visible(page, `make-link-${businessId}`)).toHaveCount(0);

  // The seller's listing, by the address a visitor would copy: its venue and its products.
  await visible(page, 'affiliate-find').fill(`https://jeiger.app/biz/${sellerSlug}/products`);
  await visible(page, 'affiliate-find-submit').click();
  await expect(visible(page, 'found-products')).toContainText('p106p Lemon cake', {
    timeout: 30_000,
  });
  await axe(page);
  await visible(page, `link-label-${productId}`).fill('Spring newsletter');
  await expect(visible(page, `link-label-${productId}`)).toHaveValue('Spring newsletter');
  await visible(page, `make-link-${productId}`).click();
  await page.waitForURL('**/affiliate-links?done=linked', { timeout: 60_000 });
  await expect(visible(page, 'affiliate-done')).toHaveAttribute('data-outcome', 'linked');

  const [product] = await affiliateLinkRows(partnerId);
  expect(product).toMatchObject({
    targetKind: 'product',
    targetId: productId,
    label: 'Spring newsletter',
    disabled: false,
  });
  // The address to share is the consumer origin's /a/<code>, answered by the API.
  await expect(visible(page, `link-code-${product!.id}`)).toHaveText(product!.code);
  await expect(visible(page, `link-url-${product!.id}`)).toHaveText(
    new RegExp(`^https?://[^/]+/a/${product!.code}$`, 'u'),
  );

  // A venue link from the same search, with no label.
  await visible(page, 'affiliate-find').fill(`/biz/${sellerSlug}`);
  await visible(page, 'affiliate-find-submit').click();
  await visible(page, `make-link-${sellerId}`).click();
  await page.waitForURL('**/affiliate-links?done=linked', { timeout: 60_000 });
  const rows = await affiliateLinkRows(partnerId);
  expect(rows[0]).toMatchObject({ targetKind: 'venue', targetId: sellerId, label: null });

  // Disabling asks to be ticked first, and is stored.
  await visible(page, `disable-confirm-${product!.id}`).check();
  await visible(page, `disable-${product!.id}`).click();
  await page.waitForURL('**/affiliate-links?done=disabled', { timeout: 60_000 });
  expect((await affiliateLinkRows(partnerId)).find((row) => row.id === product!.id)?.disabled).toBe(
    true,
  );
  await expect(visible(page, `link-state-${product!.id}`)).toHaveAttribute(
    'data-state',
    'disabled',
  );
  await expect(visible(page, `disable-${product!.id}`)).toHaveCount(0);
  await axe(page);
});

test('Billing Only reads the earnings — never who bought — and not the links', async ({ page }) => {
  test.setTimeout(120_000);
  const { billing, businessId, sellerId, productId } = need();
  const partnerId = await activateAffiliatePartner(businessId, 30);
  const code = `P${Date.now().toString(36).toUpperCase()}`
    .replace(/[^23456789ABCDEFGHJKMNPQRSTVWXYZ]/gu, 'Z')
    .padEnd(10, 'Z')
    .slice(0, 10);
  const { credited, refused } = await plantAffiliateConversions({
    partnerId,
    productId,
    sellerBusinessId: sellerId,
    code,
  });
  await as(page, billing);

  await page.goto(`/b/${businessId}/affiliate`);
  // The standing is a marketing read, so it is named rather than drawn.
  await expect(page.getByText('permission.marketing.manage')).toBeVisible();
  await expect(visible(page, 'affiliate-other-section')).toHaveCount(0);
  await expect(visible(page, `conversion-state-${credited}`)).toHaveAttribute(
    'data-state',
    'attributed',
  );
  await expect(visible(page, `conversion-commission-${credited}`)).toHaveText('£2.00');
  await expect(visible(page, `conversion-state-${refused}`)).toHaveAttribute(
    'data-state',
    'refused',
  );
  await expect(visible(page, `conversion-refusal-${refused}`)).toHaveText(
    'Bought by this business or its people.',
  );
  await expect(visible(page, 'affiliate-apply-form')).toHaveCount(0);
  await axe(page);

  // The links section is not this member's.
  await page.goto(`/b/${businessId}/affiliate-links`);
  await expect(page.getByRole('heading', { name: /permission\.marketing\.manage/u })).toBeVisible();
});

test('a Marketing member works the links, and is refused the earnings by the API', async ({
  page,
}) => {
  const { marketing, businessId } = need();
  await activateAffiliatePartner(businessId, 30);
  await as(page, marketing);

  await page.goto(`/b/${businessId}/affiliate-links`);
  await expect(visible(page, 'affiliate-state')).toHaveAttribute('data-state', 'active');
  await expect(visible(page, 'affiliate-find')).toBeVisible();

  await page.goto(`/b/${businessId}/affiliate`);
  await expect(page.getByRole('heading', { name: /permission\.billing\.manage/u })).toBeVisible();
  const response = await apiAs(marketing, `/businesses/${businessId}/affiliate-conversions`);
  expect(response.status).toBe(403);
});

test('Billing Only reads the payouts: held until JEIGER schedules them, then what is owed', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { billing, businessId } = need();
  const partner = await livePartnerOf(businessId);
  test.skip(partner?.state !== 'active', 'needs the active partner the earlier tests made');
  await as(page, billing);

  // Nothing scheduled: the £2.00 earned is held, and the page says why.
  const holdBefore = await setGlobalConfig('affiliates.payout_hold_days', 0);
  await restoreGlobalConfig('affiliates.payout_hold_days', undefined);
  const minimumsBefore = await setGlobalConfig('affiliates.payout_minimums', {});
  try {
    await page.goto(`/b/${businessId}/affiliate`);
    await expect(visible(page, 'payouts-wait')).toHaveAttribute('data-wait', 'not_scheduled');
    await expect(visible(page, 'payout-payable-GBP')).toHaveText('£0.00');
    await expect(page.getByText('Not paid in this currency yet')).toBeVisible();
    await axe(page);

    // Scheduled with no hold and a £1.00 minimum: payable now, waiting on a payout account.
    await setGlobalConfig('affiliates.payout_hold_days', 0);
    await setGlobalConfig('affiliates.payout_minimums', { GBP: 100 });
    const payoutId = await plantFailedAffiliatePayout({
      partnerId: partner!.id,
      amountMinor: 500,
      currency: 'GBP',
    });
    await page.reload();
    await expect(visible(page, 'payouts-wait')).toHaveAttribute('data-wait', 'no_account');
    await expect(
      visible(page, 'payouts-wait').getByRole('link', { name: 'Set one up on Billing' }),
    ).toHaveAttribute('href', `/b/${businessId}/billing`);
    await expect(visible(page, 'payouts-held')).toHaveText(
      'Each purchase is held 0 days before it can be paid.',
    );
    await expect(visible(page, 'payout-payable-GBP')).toHaveText('£2.00');
    await expect(page.getByRole('cell', { name: '£1.00' })).toBeVisible();
    await expect(visible(page, `payout-status-${payoutId}`)).toHaveAttribute(
      'data-status',
      'failed',
    );
    await expect(visible(page, `payout-error-${payoutId}`)).toHaveText(
      'No payout account could receive it. It is paid once one is set up and the payout is tried again.',
    );
    await expect(page.getByText(/not available yet/u)).toHaveCount(0);
    await axe(page);
  } finally {
    await restoreGlobalConfig('affiliates.payout_hold_days', holdBefore);
    await restoreGlobalConfig('affiliates.payout_minimums', minimumsBefore);
  }
});
