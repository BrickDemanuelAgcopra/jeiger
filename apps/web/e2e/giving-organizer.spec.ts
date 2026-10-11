/**
 * TASK-103d · the donations half of an organizer's Money page (`RSVP-5`;
 * feature map §14 row 6 "Enable", §28 row 4; ADR-151).
 *
 * What is asserted is what the server stored, never only the text:
 *
 * 1. **Starting a campaign.** A fundraising event with no campaign links its
 *    organizer to Money, which is the form that starts one (the read is a 404
 *    until the write happens). Goal 500 GBP and a deadline of 18:00 **in the
 *    event's zone** write the row the form showed: 50 000, GBP, that instant.
 * 2. **Running one.** With a named and an anonymous gift planted as a settled
 *    checkout leaves them: raised is the gifts (£150.00, not the fees), the
 *    anonymous donor has no name, the payout is a dash and a reason; refunding
 *    is asked of Stripe first, which is not configured here, so the page says
 *    nothing was refunded and the gift is still `paid`; the goal is changed and
 *    stored; closing stores `closed` and the payout then waits for the
 *    organizer's payout account, whose set-up is offered and — with no Stripe
 *    here — refused without writing an account.
 * 3. **Whose page.** A donor is shown no Money link and no Money page.
 * 4. axe (WCAG 2.1 A/AA; `color-contrast` is `a11y.spec.ts`'s).
 */

/* oxlint-disable no-await-in-loop -- one page, driven in sequence. */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { zonedLocalToIso } from '@jeiger/contracts';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import {
  campaignRowOf,
  cleanUpAccounts,
  cleanUpEvents,
  cleanUpGivingFixtures,
  consumerPlanCell,
  DATABASE_REQUIRED,
  databaseIsLocal,
  donationStatusOf,
  flagStateOf,
  grantConsumerCapability,
  payoutAccountCount,
  plantDonation,
  plantFundraisingEvent,
  restoreFlagState,
  revokeConsumerCapability,
  seedProfileRow,
  userIdByDisplayName,
} from './support/fixtures';

const PREFIX = 'p103dgive';
const RUN = Date.now().toString(36);
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
/*
 * Never UTC: London is UTC from late October, which is exactly when a deadline
 * thirty days out lands — a mutation that read the deadline in UTC survived
 * against London. New York is five or four hours behind all year.
 */
const ZONE = 'America/New_York';

let flagBefore = 'disabled';
let cellBefore: unknown = null;
let organizerId = '';
let donorId = '';
let organizer: Page;
let donor: Page;

async function newPerson(browser: Browser): Promise<Page> {
  const context = await browser.newContext();
  return context.newPage();
}

async function signUp(page: Page): Promise<string> {
  const account = freshAccount();
  account.displayName = `${PREFIX} ${account.displayName}`;
  await registerThroughForm(page, account);
  return userIdByDisplayName(account.displayName);
}

async function expectAccessible(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(TAGS)
    .disableRules(['color-contrast'])
    .analyze();
  expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([]);
}

/** Fill a box until it holds the value — WebKit can leave a controlled input empty (P88d). */
async function fill(page: Page, label: string, value: string): Promise<void> {
  const box = page.getByLabel(label, { exact: true }).filter({ visible: true });
  await expect(async () => {
    await box.fill(value);
    await expect(box).toHaveValue(value);
  }).toPass({ timeout: 30_000 });
}

/** A calendar day `days` from now, as the event's zone writes it. */
function dayInZone(days: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(Date.now() + days * 86_400_000));
}

test.describe('RSVP-5 — running a fundraiser, the organizer’s Money page (TASK-103d)', () => {
  test.describe.configure({ mode: 'serial', timeout: 120_000 });

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180_000);
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);

    await cleanUpEvents(PREFIX);
    await cleanUpAccounts(PREFIX);
    await cleanUpGivingFixtures(PREFIX);
    flagBefore = await flagStateOf('fundraising');
    await restoreFlagState('fundraising', 'enabled');

    organizer = await newPerson(browser);
    donor = await newPerson(browser);
    organizerId = await signUp(organizer);
    donorId = await signUp(donor);
    for (const id of [organizerId, donorId]) await seedProfileRow(id);
    // Running a fundraiser is a sold capability; entitlements ship empty.
    cellBefore = await consumerPlanCell('event.create.fundraising');
    await grantConsumerCapability('event.create.fundraising', true, organizerId);
  });

  test.afterAll(async () => {
    await restoreFlagState('fundraising', flagBefore);
    if (cellBefore === null)
      await revokeConsumerCapability('event.create.fundraising', organizerId);
    else await grantConsumerCapability('event.create.fundraising', cellBefore, organizerId);
    await cleanUpGivingFixtures(PREFIX);
    await organizer?.context().close();
    await donor?.context().close();
  });

  test('a fundraiser with no campaign: Money is the form that starts one', async () => {
    const { eventId } = await plantFundraisingEvent({
      title: `${PREFIX} Roof fund ${RUN}`,
      organizerId,
      goalMinor: 1,
      currency: 'GBP',
      deadlineDays: 1,
      campaign: false,
      timezone: ZONE,
    });
    await organizer.goto(`/events/${eventId}`);
    await organizer.getByRole('link', { name: 'Money', exact: true }).click();
    await expect(organizer).toHaveURL(new RegExp(`/events/${eventId}/money$`, 'u'));
    await expect(organizer.getByTestId('campaign-none').filter({ visible: true })).toBeVisible();
    await expectAccessible(organizer);

    const date = dayInZone(30);
    await fill(organizer, 'Goal', '500');
    await fill(organizer, 'Currency', 'GBP');
    await fill(organizer, `Last day (${ZONE})`, date);
    await fill(organizer, 'Until', '18:00');
    await organizer.getByRole('button', { name: 'Start the campaign' }).click();

    await expect
      .poll(async () => campaignRowOf(eventId), { timeout: 30_000 })
      .toEqual({
        status: 'active',
        goalMinor: 50_000,
        currency: 'GBP',
        deadline: zonedLocalToIso({ date, time: '18:00' }, ZONE),
      });
    await expect(organizer.getByTestId('campaign-status').filter({ visible: true })).toHaveText(
      'Taking gifts',
    );
  });

  test('a running campaign: the API’s figures, anonymity, a refund Stripe must answer, close', async () => {
    const { eventId, campaignId } = await plantFundraisingEvent({
      title: `${PREFIX} Hall fund ${RUN}`,
      organizerId,
      goalMinor: 100_000,
      currency: 'GBP',
      deadlineDays: 10,
    });
    const named = await plantDonation({
      campaignId,
      eventId,
      donorUserId: donorId,
      payeeUserId: organizerId,
      amountMinor: 5_000,
      feeMinor: 200,
      currency: 'GBP',
      anonymous: false,
    });
    await plantDonation({
      campaignId,
      eventId,
      donorUserId: donorId,
      payeeUserId: organizerId,
      amountMinor: 10_000,
      feeMinor: 400,
      currency: 'GBP',
      anonymous: true,
    });

    await organizer.goto(`/events/${eventId}/money`);
    await expect(organizer.getByTestId('donation-raised').filter({ visible: true })).toHaveText(
      '£150.00',
    );
    const rows = organizer.getByTestId('donation-row').filter({ visible: true });
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: 'Anonymous' })).toHaveCount(1);
    await expect(rows.filter({ hasText: PREFIX })).toHaveCount(1);
    const payout = organizer.getByTestId('donation-payout').filter({ visible: true });
    await expect(payout).toContainText('—');
    await expect(payout).toContainText('Paid out once the campaign closes.');
    await expect(organizer.getByTestId('campaign-currency-locked')).toContainText('GBP');
    await expectAccessible(organizer);

    // A refund is asked of Stripe first; with no Stripe here nothing moves.
    const namedRow = rows.filter({ hasText: PREFIX });
    await expect(async () => {
      await namedRow.getByLabel('Reason', { exact: true }).fill('Asked for it back');
      await expect(namedRow.getByLabel('Reason', { exact: true })).toHaveValue('Asked for it back');
    }).toPass({ timeout: 30_000 });
    await namedRow.getByRole('button', { name: 'Refund' }).click();
    await expect(namedRow.getByText(/Nothing was refunded/u)).toBeVisible();
    expect(await donationStatusOf(named)).toBe('paid');

    await fill(organizer, 'Goal', '2000');
    await organizer.getByRole('button', { name: 'Save the campaign' }).click();
    await expect
      .poll(async () => (await campaignRowOf(eventId))?.goalMinor, { timeout: 30_000 })
      .toBe(200_000);
    // The row is stored before the save's `refresh()` has re-rendered the page:
    // on WebKit a Close pressed in between landed on the form being replaced
    // and was never sent (TASK-108h). "Saved." is drawn once the save settles.
    await expect(
      organizer
        .getByTestId('campaign-form')
        .filter({ visible: true })
        .getByText('Saved.', { exact: true }),
    ).toBeVisible();

    await organizer.getByRole('button', { name: 'Close the campaign now' }).click();
    await expect
      .poll(async () => (await campaignRowOf(eventId))?.status, { timeout: 30_000 })
      .toBe('closed');
    await expect(organizer.getByTestId('campaign-status').filter({ visible: true })).toHaveText(
      'Closed',
    );
    // Closed with no payout account: the payout waits for one, and says so.
    const setUp = organizer.getByTestId('donation-payouts').filter({ visible: true });
    await expect(setUp).toBeVisible();
    await expect(organizer.getByRole('button', { name: 'Save the campaign' })).toHaveCount(0);
    await fill(organizer, 'Country of your bank account (two letters)', 'GB');
    await setUp.getByRole('button', { name: 'Set up payouts' }).click();
    await expect(setUp.getByRole('alert')).toBeVisible();
    await expect(setUp.getByRole('link', { name: 'Continue to Stripe' })).toHaveCount(0);
    expect(await payoutAccountCount(organizerId)).toBe(0);
    await expectAccessible(organizer);
  });

  test('a donor is shown no Money link and no Money page', async () => {
    const { eventId } = await plantFundraisingEvent({
      title: `${PREFIX} Library fund ${RUN}`,
      organizerId,
      goalMinor: 10_000,
      currency: 'GBP',
      deadlineDays: 5,
    });
    await donor.goto(`/events/${eventId}`);
    await expect(donor.getByTestId('fundraising-totals').filter({ visible: true })).toBeVisible();
    await expect(donor.getByRole('link', { name: 'Money', exact: true })).toHaveCount(0);
    await donor.goto(`/events/${eventId}/money`);
    await expect(donor.getByRole('heading', { name: /page not found/iu })).toBeVisible();
  });
});
