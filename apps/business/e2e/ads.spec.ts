/**
 * P93a's acceptance, end to end: the Ads console as its owner uses it, and as
 * three other members see it (TASK-093 · "Playwright smoke per module with role
 * checks").
 *
 * ## The owner's campaign, through the console's own forms
 *
 * Draft → submit, refused `no_billing` because nobody pays yet → "Pay with my
 * card" → submit → `in_review` → a settings edit (the reviewed half is locked)
 * → cancel. Every step is asserted **in the row the API stores**
 * (`adCampaignStatus`), not only in the text the page shows, because a success
 * message is on screen whether or not the write happened (P83d).
 *
 * Nothing is planted by SQL except what a fresh database gives nobody — the
 * `business` audience, the `ads.campaigns` cell, the `ads` flag, the budget
 * limits (q506) — and a saved-card row standing in for Stripe Elements, which
 * needs a Stripe account this machine does not have. All of it is restored.
 *
 * ## The role checks
 *
 * The console's split is two permissions, never a role: Marketing sees the
 * campaigns and not the card controls, Billing Only sees the billing tab and
 * not the campaigns, Customer Service sees neither — and the API refuses each
 * the other half with a 403 even when the page is bypassed.
 *
 * A campaign row cannot be deleted (its transitions are append-only), so the
 * spec leaves it **cancelled** rather than removed.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Cookie, type Page } from '@playwright/test';

import { sessionCookies, useSession } from './support/dashboard';
import {
  adCampaignStatus,
  allowAds,
  apiAs,
  apiIsUp,
  cleanUp,
  databaseIsLocal,
  grantBusinessRole,
  plantSavedCard,
  removeSavedCards,
  restoreAds,
  seedAccount,
  seedCategory,
  seedUnclaimedBusiness,
  STACK_REQUIRED,
  type Account,
  type AdsRestore,
} from './support/fixtures';

const PREFIX = 'p93ads';
const BUDGET_LIMITS = { currency: 'USD', minDailyMinor: 500, maxDailyMinor: 1_000_000 };

interface Fixtures {
  readonly owner: Account;
  readonly marketing: Account;
  readonly billing: Account;
  readonly service: Account;
  readonly businessId: string;
  readonly restore: AdsRestore;
}

let fixtures: Fixtures | undefined;
const cookies = new Map<string, readonly Cookie[]>();

test.beforeAll(async ({ browser }) => {
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;
  await cleanUp(PREFIX);

  const unique = Date.now().toString(36);
  const [owner, marketing, billing, service, category] = await Promise.all([
    seedAccount(`${PREFIX}own`),
    seedAccount(`${PREFIX}mkt`),
    seedAccount(`${PREFIX}bill`),
    seedAccount(`${PREFIX}cs`),
    seedCategory(`${PREFIX}-cat-${unique}`),
  ]);
  const business = await seedUnclaimedBusiness({
    name: `${PREFIX} Bakery ${unique}`,
    slug: `${PREFIX}-bakery-${unique}`,
    categoryId: category.id,
  });

  for (const [account, role] of [
    [owner, 'business.owner'],
    [marketing, 'business.marketing'],
    [billing, 'business.billing_only'],
    [service, 'business.customer_service'],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- four grants, in order.
    await grantBusinessRole({ userId: account.userId, businessId: business.id, role });
  }

  // Before the first sign-in, so every principal read after it carries the audience.
  const restore = await allowAds([owner.userId, marketing.userId], BUDGET_LIMITS);

  for (const account of [owner, marketing, billing, service]) {
    // One sign-in per account: the auth bucket is twenty a minute (P83d).
    // oxlint-disable-next-line no-await-in-loop -- sequential, for the throttle.
    cookies.set(account.email, await sessionCookies(browser, account));
  }

  fixtures = { owner, marketing, billing, service, businessId: business.id, restore };
});

test.afterAll(async () => {
  if (fixtures === undefined) return;
  await restoreAds(fixtures.restore, [fixtures.owner.userId, fixtures.marketing.userId]);
  await removeSavedCards(fixtures.owner.userId);
  await cleanUp(PREFIX);
});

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

test('the owner drafts, submits, tunes and cancels a campaign', async ({ page }) => {
  test.setTimeout(180_000);
  const { owner, businessId } = need();
  await as(page, owner);

  await page.goto(`/b/${businessId}/ads`);
  await visible(page, 'ads-new').click();
  await page.waitForURL(`**/b/${businessId}/ads/new`);

  const form = page.getByTestId('campaign-form');
  await form.getByTestId('campaign-name').fill('Spring loaves');
  await expect(form.getByTestId('campaign-name')).toHaveValue('Spring loaves');
  await form.getByTestId('campaign-bid').fill('0.50');
  await form.getByTestId('campaign-daily').fill('20');
  await form.getByTestId('campaign-headline').fill('Fresh bread every morning');
  await expect(form.getByTestId('campaign-headline')).toHaveValue('Fresh bread every morning');
  // The listing itself is the default subject; every placement that can draw it starts checked.
  await expect(form.getByTestId('campaign-placement-home_masonry')).toHaveCount(0);
  await form.getByTestId('campaign-save').click();

  await page.waitForURL(new RegExp(`/b/${businessId}/ads/[0-9a-f-]{36}\\?done=saved`), {
    timeout: 60_000,
  });
  const campaignId = new URL(page.url()).pathname.split('/').at(-1) ?? '';
  expect(await adCampaignStatus(owner, businessId, campaignId)).toMatchObject({
    status: 'draft',
    dailyBudgetMinor: 2000,
  });
  await expect(visible(page, 'campaign-status')).toHaveAttribute('data-status', 'draft');

  // Nobody pays yet: the submission is refused, worded, and nothing moved.
  await visible(page, `campaign-submit-${campaignId}`).click();
  await expect(visible(page, `campaign-refusal-${campaignId}`)).toHaveAttribute(
    'data-code',
    'no_billing',
  );
  expect((await adCampaignStatus(owner, businessId, campaignId)).status).toBe('draft');

  // Become the payer, with a card on file.
  await page.goto(`/b/${businessId}/ads/billing`);
  await visible(page, 'ads-become-payer').click();
  await page.waitForURL('**/ads/billing?done=billing');
  await expect(visible(page, 'ads-payer-who')).toContainText(/you/iu);
  await plantSavedCard(owner.userId);

  await page.goto(`/b/${businessId}/ads/${campaignId}`);
  await visible(page, `campaign-submit-${campaignId}`).click();
  await page.waitForURL(`**/ads/${campaignId}?done=submitted`);
  expect((await adCampaignStatus(owner, businessId, campaignId)).status).toBe('in_review');
  await expect(visible(page, 'campaign-status')).toHaveAttribute('data-status', 'in_review');

  // In review: only its settings may change, and Submit is gone.
  await expect(visible(page, 'campaign-locked')).toBeVisible();
  await expect(visible(page, `campaign-submit-${campaignId}`)).toHaveCount(0);
  await expect(visible(page, 'campaign-headline')).toHaveAttribute('readonly', '');
  await visible(page, 'campaign-daily').fill('30');
  await expect(visible(page, 'campaign-daily')).toHaveValue('30');
  await visible(page, 'campaign-save').click();
  await page.waitForURL(`**/ads/${campaignId}?done=saved`);
  expect(await adCampaignStatus(owner, businessId, campaignId)).toMatchObject({
    status: 'in_review',
    dailyBudgetMinor: 3000,
  });

  await visible(page, `campaign-cancel-${campaignId}`).click();
  await page.waitForURL(`**/ads/${campaignId}?done=cancelled`);
  expect((await adCampaignStatus(owner, businessId, campaignId)).status).toBe('cancelled');
  await expect(visible(page, `campaign-settled-${campaignId}`)).toBeVisible();
});

test('a Marketing member runs campaigns and is told what paying needs', async ({ page }) => {
  const { marketing, businessId } = need();
  await as(page, marketing);

  await page.goto(`/b/${businessId}/ads`);
  await expect(visible(page, 'ads-tab-campaigns')).toBeVisible();
  await expect(visible(page, 'ads-new')).toBeVisible();

  // The page reads who pays on this member's permission, so its tab is drawn.
  await visible(page, 'ads-tab-billing').click();
  await page.waitForURL(`**/b/${businessId}/ads/billing`);
  await expect(visible(page, 'ads-payer')).toBeVisible();
  await expect(visible(page, 'ads-needs-billing')).toContainText('permission.billing.manage');
  await expect(visible(page, 'ads-become-payer')).toHaveCount(0);
  await expect(visible(page, 'ads-invoices-need-billing')).toBeVisible();

  // The page is presentation: the API refuses the half it hid.
  const forced = await apiAs(marketing, `/businesses/${businessId}/ads/advertiser`, {
    method: 'PUT',
    body: {},
  });
  expect(forced.status).toBe(403);
});

test('a Billing Only member pays and never sees a campaign', async ({ page }) => {
  const { billing, businessId } = need();
  await as(page, billing);

  await page.goto(`/b/${businessId}/billing`);
  await visible(page, 'billing-ads-link').click();
  await page.waitForURL(`**/b/${businessId}/ads/billing`);
  await expect(visible(page, 'ads-tab-billing')).toBeVisible();
  await expect(visible(page, 'ads-tab-campaigns')).toHaveCount(0);
  await expect(visible(page, 'ads-payer-needs-marketing')).toContainText(
    'permission.marketing.manage',
  );
  await expect(visible(page, 'ads-become-payer')).toBeVisible();

  await page.goto(`/b/${businessId}/ads`);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(
    'permission.marketing.manage',
  );

  const forced = await apiAs(billing, `/businesses/${businessId}/ads/campaigns`);
  expect(forced.status).toBe(403);
});

test('a Customer Service member reaches neither half', async ({ page }) => {
  const { service, businessId } = need();
  await as(page, service);

  await page.goto(`/b/${businessId}`);
  await expect(page.getByRole('link', { name: 'Ads', exact: true })).toHaveCount(0);

  await page.goto(`/b/${businessId}/ads`);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(
    'permission.marketing.manage',
  );
  await page.goto(`/b/${businessId}/ads/billing`);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('permission.billing.manage');

  for (const path of ['campaigns', 'invoices']) {
    // oxlint-disable-next-line no-await-in-loop -- two reads, in order.
    const forced = await apiAs(service, `/businesses/${businessId}/ads/${path}`);
    expect(forced.status, path).toBe(403);
  }
});

/*
 * `a11y.spec.ts` walks these routes with `ads` off, where they draw a sentence.
 * One test per screen, each with the default budget, and WebKit runs axe in the
 * page itself (`setLegacyMode`): TASK-163, as `a11y.spec.ts`, which says why.
 */
test.describe('the forms themselves have no axe violations with advertising on', () => {
  for (const suffix of ['/ads', '/ads/new', '/ads/promotions', '/ads/billing']) {
    test(`/b/:id${suffix}`, async ({ page, browserName }) => {
      const { owner, businessId } = need();
      await as(page, owner);
      const route = `/b/${businessId}${suffix}`;
      await page.goto(route, { waitUntil: 'networkidle' });
      if (suffix === '/ads/new') await expect(visible(page, 'campaign-form')).toBeVisible();
      const { violations } = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .disableRules(['color-contrast'])
        .setLegacyMode(browserName === 'webkit')
        .analyze();
      const found = violations.map((violation) => [
        violation.id,
        violation.nodes.map((node) => node.target),
      ]);
      expect(violations, `${route} ${JSON.stringify(found)}`).toEqual([]);
    });
  }
});
