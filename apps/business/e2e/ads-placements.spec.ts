/**
 * TASK-106q's acceptance, end to end: partner network reach on a campaign's
 * page and email placements under Ads ▸ Email, as their owner uses them and as
 * two other members see them (PRD MON-3; ADR-166).
 *
 * Every write is asserted **in the row the API stores** (`networkOptIn`,
 * `emailBookingRows`), not only in the words on the page (P83d).
 *
 * ## What is planted, and what stays
 *
 * A fresh database gives nobody what these need, so the spec plants: the ads
 * entitlement and flag (`allowAds`), the `ads_syndication` and `email_ads`
 * switches (both restored), a draft auction campaign, the newsletter's top
 * slot (reused and restored if one exists, left **closed** if this run made
 * it), a global `ad_email` row at £4.00 per thousand (removed), a saved card
 * standing in for Stripe Elements, and one active network with one reported
 * day — what the sweep and ingest would write once an adapter exists (none
 * ships, q1125). Bookings, reported days and campaign transitions are never
 * deleted (triggers and append-only children), so they stay under the
 * `p106q` prefix: bookings cancelled or rejected, the network retired, the
 * campaign cancelled.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Cookie, type Page } from '@playwright/test';

import { sessionCookies, useSession } from './support/dashboard';
import {
  allowAds,
  apiAs,
  apiIsUp,
  cleanUp,
  databaseIsLocal,
  emailBookingRows,
  grantBusinessRole,
  networkOptIn,
  openEmailSlot,
  plantAdEmailPrice,
  plantAuctionCampaign,
  plantNetworkDelivery,
  plantSavedCard,
  rejectEmailBooking,
  removeFeeRows,
  removeSavedCards,
  restoreAds,
  restoreEmailSlot,
  retirePlantedNetworks,
  seedAccount,
  seedCategory,
  seedUnclaimedBusiness,
  setFlagState,
  STACK_REQUIRED,
  type Account,
  type AdsRestore,
  type EmailSlotRestore,
} from './support/fixtures';

const PREFIX = 'p106q';
const BUDGET_LIMITS = { currency: 'GBP', minDailyMinor: 500, maxDailyMinor: 1_000_000 };

interface Fixtures {
  readonly owner: Account;
  readonly marketing: Account;
  readonly billing: Account;
  readonly businessId: string;
  readonly campaignId: string;
  readonly campaignName: string;
  readonly slot: EmailSlotRestore;
  readonly slotName: string;
  readonly restore: AdsRestore;
  readonly switches: { readonly syndication: string; readonly email: string };
}

let fixtures: Fixtures | undefined;
const cookies = new Map<string, readonly Cookie[]>();

test.beforeAll(async ({ browser }) => {
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;
  await cleanUp(PREFIX);

  const unique = Date.now().toString(36);
  const [owner, marketing, billing, category] = await Promise.all([
    seedAccount(`${PREFIX}own`),
    seedAccount(`${PREFIX}mkt`),
    seedAccount(`${PREFIX}bill`),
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
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- three grants, in order.
    await grantBusinessRole({ userId: account.userId, businessId: business.id, role });
  }

  const restore = await allowAds([owner.userId, marketing.userId], BUDGET_LIMITS);
  const switches = {
    syndication: await setFlagState('ads_syndication', 'enabled'),
    email: await setFlagState('email_ads', 'enabled'),
  };
  const campaignName = `${PREFIX} Spring loaves ${unique}`;
  const campaignId = await plantAuctionCampaign({ businessId: business.id, name: campaignName });
  const slotName = `${PREFIX} Newsletter top`;
  const slot = await openEmailSlot(slotName);
  await plantAdEmailPrice(`${PREFIX}-price`);

  for (const account of [owner, marketing, billing]) {
    // One sign-in per account: the auth bucket is twenty a minute (P83d).
    // oxlint-disable-next-line no-await-in-loop -- sequential, for the throttle.
    cookies.set(account.email, await sessionCookies(browser, account));
  }

  fixtures = {
    owner,
    marketing,
    billing,
    businessId: business.id,
    campaignId,
    campaignName,
    slot,
    slotName,
    restore,
    switches,
  };
});

test.afterAll(async () => {
  if (fixtures === undefined) return;
  const { owner, marketing, businessId, campaignId } = fixtures;
  await apiAs(owner, `/businesses/${businessId}/ads/campaigns/${campaignId}/cancel`, {
    method: 'POST',
    body: {},
  });
  for (const booking of await emailBookingRows(businessId)) {
    if (booking.status === 'in_review' || booking.status === 'approved') {
      // oxlint-disable-next-line no-await-in-loop -- a handful, in order.
      await apiAs(owner, `/businesses/${businessId}/ads/email/bookings/${booking.id}/cancel`, {
        method: 'POST',
        body: {},
      });
    }
  }
  await retirePlantedNetworks(PREFIX);
  await restoreEmailSlot(fixtures.slot);
  await removeFeeRows(`${PREFIX}-price`);
  await setFlagState(
    'ads_syndication',
    fixtures.switches.syndication === 'enabled' ? 'enabled' : 'disabled',
  );
  await setFlagState('email_ads', fixtures.switches.email === 'enabled' ? 'enabled' : 'disabled');
  await restoreAds(fixtures.restore, [owner.userId, marketing.userId]);
  await removeSavedCards(owner.userId);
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

async function axe(page: Page): Promise<void> {
  // `color-contrast` is P28's palette question, tracked in `a11y.spec.ts`.
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .disableRules(['color-contrast'])
    .analyze();
  expect(result.violations).toEqual([]);
}

/** A UTC date `days` from today — booking days are UTC days. */
function utcDay(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

test('the owner opts a campaign in to partner networks, reads its delivery and withdraws it', async ({
  page,
}) => {
  test.setTimeout(150_000);
  const { owner, businessId, campaignId } = need();
  await as(page, owner);

  await page.goto(`/b/${businessId}/ads/${campaignId}`);
  const panel = visible(page, 'network-reach');
  await expect(panel.getByTestId('reach-standing')).toHaveAttribute('data-opted-in', 'false');
  await expect(panel.getByTestId('reach-standing')).toHaveText('Not opted in.');
  await expect(panel).toContainText('invoiced daily with your other advertising');
  await axe(page);

  await panel.getByTestId('reach-opt_in').click();
  await page.waitForURL(`**/b/${businessId}/ads/${campaignId}?done=reach_on`);
  await expect(visible(page, 'ads-done')).toHaveAttribute('data-outcome', 'reach_on');
  expect(await networkOptIn(campaignId)).toEqual({ withdrawn: false });
  await expect(visible(page, 'reach-standing')).toHaveAttribute('data-opted-in', 'true');
  await expect(visible(page, 'reach-standing')).toContainText('Opted in since');

  // What the sweep and the ingest would write once a network's adapter exists.
  const networkId = await plantNetworkDelivery({
    campaignId,
    key: `${PREFIX}_${Date.now().toString(36)}`,
    name: `${PREFIX} Acme Ads`,
  });
  await page.reload();
  const network = visible(page, `reach-network-${networkId}`);
  await expect(network).toContainText(`${PREFIX} Acme Ads`);
  await expect(network).toContainText('Running');
  const days = visible(page, 'reach-days');
  await expect(days).toContainText(`${PREFIX} Acme Ads`);
  await expect(days).toContainText('1,200');
  await expect(days).toContainText('£1.23');
  await axe(page);

  await visible(page, 'reach-withdraw').click();
  await page.waitForURL(`**/b/${businessId}/ads/${campaignId}?done=reach_off`);
  expect(await networkOptIn(campaignId)).toEqual({ withdrawn: true });
  await expect(visible(page, 'reach-standing')).toContainText('Withdrawn on');

  // Switched off where the campaign runs: no Opt in, a sentence instead.
  await setFlagState('ads_syndication', 'disabled');
  try {
    await page.reload();
    await expect(visible(page, 'reach-unavailable')).toHaveText(
      'Partner network reach isn’t available here yet.',
    );
    await expect(visible(page, 'reach-opt_in')).toHaveCount(0);
  } finally {
    await setFlagState('ads_syndication', 'enabled');
  }
});

test('the owner books an email placement: refused, then priced, then cancelled', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const { owner, businessId, campaignName, slotName } = need();
  await as(page, owner);

  await setFlagState('email_ads', 'disabled');
  try {
    await page.goto(`/b/${businessId}/ads`);
    await visible(page, 'ads-tab-email').click();
    await page.waitForURL(`**/b/${businessId}/ads/email`);
    await expect(visible(page, 'email-how')).toContainText('invoiced daily');
    await axe(page);

    const form = visible(page, 'email-booking-form');
    await expect(form.getByTestId('email-booking-slot')).toContainText(slotName);
    await expect(form.getByTestId('email-booking-campaign')).toContainText(campaignName);
    await form.getByTestId('email-booking-ends').fill(utcDay(13));
    await form.getByTestId('email-booking-sends').fill('25,000');
    await form.getByTestId('email-booking-submit').click();
    // Switched off: no read says so beforehand, so the refusal is worded (q1144).
    await expect(form.getByTestId('email-booking-refusal')).toHaveAttribute(
      'data-code',
      'email_ads_unavailable',
    );
    await expect(form.getByTestId('email-booking-refusal')).toHaveText(
      'Email placements aren’t available here yet.',
    );
    expect(await emailBookingRows(businessId)).toEqual([]);
  } finally {
    await setFlagState('email_ads', 'enabled');
  }

  const form = visible(page, 'email-booking-form');
  // The refused form kept what was typed (P88e).
  await expect(form.getByTestId('email-booking-sends')).toHaveValue('25,000');

  await form.getByTestId('email-booking-sends').fill('12');
  await form.getByTestId('email-booking-submit').click();
  await expect(
    form.getByText('Enter a whole number of sends from 1,000 to 10,000,000.'),
  ).toBeVisible();
  expect(await emailBookingRows(businessId)).toEqual([]);

  await form.getByTestId('email-booking-sends').fill('25,000');
  await form.getByTestId('email-booking-submit').click();
  await expect(form.getByTestId('email-booking-refusal')).toHaveAttribute(
    'data-code',
    'no_billing',
  );
  expect(await emailBookingRows(businessId)).toEqual([]);

  // Somebody pays: a saved card and the owner as the billing member (`ads.spec.ts` drives that page).
  await plantSavedCard(owner.userId);
  const payer = await apiAs(owner, `/businesses/${businessId}/ads/advertiser`, {
    method: 'PUT',
    body: {},
  });
  expect(payer.ok).toBe(true);

  await form.getByTestId('email-booking-submit').click();
  await page.waitForURL(`**/b/${businessId}/ads/email/*?done=email_requested`);
  const [stored] = await emailBookingRows(businessId);
  expect(stored).toMatchObject({
    status: 'in_review',
    maxSends: 25_000,
    pricePerThousandMinor: 400,
  });
  expect(page.url()).toContain(`/ads/email/${stored!.id}`);
  await expect(visible(page, 'ads-done')).toHaveAttribute('data-outcome', 'email_requested');
  await expect(visible(page, 'email-booking-status')).toHaveAttribute('data-status', 'in_review');
  await expect(visible(page, 'email-booking-price')).toHaveText('£4.00 per thousand sends');
  await expect(visible(page, 'email-booking-cost')).toHaveText(
    '£0.00 so far, £100.00 if every send is made',
  );
  await expect(visible(page, 'email-booking-details')).toContainText(slotName);
  await expect(visible(page, 'email-booking-details')).toContainText(campaignName);
  await axe(page);

  // Listed on the tab, linking back here.
  await page.goto(`/b/${businessId}/ads/email`);
  const row = visible(page, `email-booking-${stored!.id}`);
  await expect(row).toContainText('In review');
  await expect(row).toContainText('0 of 25,000 sends');
  await row.getByRole('link', { name: campaignName }).click();
  await page.waitForURL(`**/b/${businessId}/ads/email/${stored!.id}`);

  // Unticked, the browser refuses the submit; ticked, it cancels.
  await visible(page, `email-cancel-${stored!.id}`).click();
  expect((await emailBookingRows(businessId))[0]?.status).toBe('in_review');
  await visible(page, `email-cancel-confirm-${stored!.id}`).check();
  await visible(page, `email-cancel-${stored!.id}`).click();
  await page.waitForURL(`**/b/${businessId}/ads/email/${stored!.id}?done=email_cancelled`);
  expect((await emailBookingRows(businessId))[0]?.status).toBe('cancelled');
  await expect(visible(page, 'email-booking-settled')).toHaveText('This booking was cancelled.');
  await expect(visible(page, `email-cancel-${stored!.id}`)).toHaveCount(0);
});

test('a rejected booking shows the administrator’s note and offers no cancel', async ({ page }) => {
  test.setTimeout(90_000);
  const { owner, businessId, campaignId, slot } = need();
  // Its own payer, whatever ran before it (`workers: 1` re-runs `beforeAll` after a failure).
  await removeSavedCards(owner.userId);
  await plantSavedCard(owner.userId);
  await apiAs(owner, `/businesses/${businessId}/ads/advertiser`, { method: 'PUT', body: {} });
  const response = await apiAs(owner, `/businesses/${businessId}/ads/email/bookings`, {
    method: 'POST',
    body: {
      slotId: slot.slotId,
      campaignId,
      startsOn: utcDay(1),
      endsOn: utcDay(5),
      maxSends: 2000,
    },
  });
  expect(response.status).toBe(201);
  const { id } = (await response.json()) as { id: string };
  await rejectEmailBooking(id, `${PREFIX}: the creative names a competitor.`);

  await as(page, owner);
  await page.goto(`/b/${businessId}/ads/email/${id}`);
  await expect(visible(page, 'email-booking-status')).toHaveAttribute('data-status', 'rejected');
  await expect(visible(page, 'email-booking-note')).toHaveText(
    `${PREFIX}: the creative names a competitor.`,
  );
  await expect(visible(page, 'email-booking-settled')).toHaveText(
    'This booking was rejected, so it never runs.',
  );
  await expect(visible(page, `email-cancel-${id}`)).toHaveCount(0);
  await axe(page);
});

test('Marketing books placements; Billing Only is refused the section and its routes', async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const { marketing, billing, businessId } = need();

  const marketingPage = await (await browser.newContext()).newPage();
  await as(marketingPage, marketing);
  await marketingPage.goto(`/b/${businessId}/ads/email`);
  await expect(visible(marketingPage, 'ads-tab-email')).toHaveAttribute('aria-current', 'page');
  await expect(visible(marketingPage, 'email-booking-form')).toBeVisible();
  await axe(marketingPage);

  const billingPage = await (await browser.newContext()).newPage();
  await as(billingPage, billing);
  await billingPage.goto(`/b/${businessId}/ads/billing`);
  await expect(visible(billingPage, 'ads-tabs')).toBeVisible();
  await expect(visible(billingPage, 'ads-tab-email')).toHaveCount(0);
  await billingPage.goto(`/b/${businessId}/ads/email`);
  await expect(billingPage.getByText('permission.marketing.manage')).toBeVisible();
  await expect(visible(billingPage, 'email-booking-form')).toHaveCount(0);

  const slots = await apiAs(billing, `/businesses/${businessId}/ads/email/slots`);
  expect(slots.status).toBe(403);
});
