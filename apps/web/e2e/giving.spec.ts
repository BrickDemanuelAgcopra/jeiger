/**
 * TASK-103c · membership dues and fundraising, the member's and donor's side
 * (`RSVP-5`; feature map §14 rows 6 and 7; ADR-150, ADR-151).
 *
 * What is asserted is what the server stored or served, never only the text:
 *
 * 1. **Dues on a group page.** The plan and its price are drawn; a member with
 *    no saved card is sent to the card step by the API's own refusal and no
 *    dues row is written; with a card saved, Start your free trial writes a
 *    `trialing` row; Stop paying sets `cancel_at_period_end`, Keep paying
 *    clears it; _My dues_ lists the group. A plan with no trial charges the
 *    first period at once — locally Stripe is not configured, so the press is
 *    refused and **nothing is active** (any refusal the panel draws passes;
 *    nothing may read as paid).
 * 2. **A fundraising event.** A visitor sees the totals bar computed from the
 *    stored gifts, the donor list with the named donor and **no name** for the
 *    anonymous one, and is asked to sign in. A signed-in donor pledges (an
 *    `open` row of the amount typed), sees it on the bar, withdraws it (the row
 *    `cancelled`), opens Donate — whose answer locally is "no card payments
 *    here" or a refusal, never a charge — and finds their gift on _My
 *    donations_.
 * 3. Every screen passes axe (WCAG 2.1 AA).
 *
 * The plan and the campaign are planted as their organizer routes write them:
 * setting them is TASK-103d's console. The saved card and the Connect account
 * are planted with made-up provider ids that nothing sends anywhere — a trial
 * and a pledge charge nothing.
 */

/* oxlint-disable no-await-in-loop -- one page, driven in sequence. */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import {
  cleanUpAccounts,
  cleanUpEvents,
  cleanUpGivingFixtures,
  cleanUpGroups,
  DATABASE_REQUIRED,
  databaseIsLocal,
  eventIdByTitle,
  flagStateOf,
  memberDuesOf,
  plantDonation,
  plantDuesGroup,
  plantFundraisingEvent,
  plantPayoutAccount,
  plantSavedCard,
  pledgesOf,
  restoreFlagState,
  seedProfileRow,
  userIdByDisplayName,
} from './support/fixtures';

const PREFIX = 'p103c';
const RUN = Date.now().toString(36);
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const FLAGS = ['member_dues', 'fundraising'] as const;

const flagsBefore = new Map<string, string>();
let organizerId = '';
let memberId = '';
let donorId = '';
let memberName = '';
let donorName = '';
let member: Page;
let donor: Page;

function shown(page: Page, testId: string) {
  return page.getByTestId(testId).filter({ visible: true });
}

async function newPerson(browser: Browser): Promise<Page> {
  const context = await browser.newContext();
  return context.newPage();
}

async function signUp(page: Page): Promise<{ id: string; name: string }> {
  const account = freshAccount();
  account.displayName = `${PREFIX} ${account.displayName}`;
  await registerThroughForm(page, account);
  return { id: await userIdByDisplayName(account.displayName), name: account.displayName };
}

/** WCAG 2.1 A and AA; `color-contrast` is `a11y.spec.ts`'s own tracked test (`ads-and-plans.spec.ts`'s rule). */
async function expectAccessible(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(TAGS)
    .disableRules(['color-contrast'])
    .analyze();
  expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([]);
}

test.describe('RSVP-5 — dues and giving, the member’s side (TASK-103c)', () => {
  test.describe.configure({ mode: 'serial', timeout: 90_000 });

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180_000);
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);

    await cleanUpGroups(PREFIX);
    await cleanUpEvents(PREFIX);
    await cleanUpAccounts(PREFIX);
    await cleanUpGivingFixtures(PREFIX);
    // Both ship off: a platform capability is an administrator's decision.
    for (const key of FLAGS) {
      flagsBefore.set(key, await flagStateOf(key));
      await restoreFlagState(key, 'enabled');
    }

    const organizerPage = await newPerson(browser);
    member = await newPerson(browser);
    donor = await newPerson(browser);
    organizerId = (await signUp(organizerPage)).id;
    ({ id: memberId, name: memberName } = await signUp(member));
    ({ id: donorId, name: donorName } = await signUp(donor));
    await organizerPage.context().close();
    // Registration writes `users.display_name`; the donor list reads `profiles` (q678).
    for (const id of [organizerId, memberId, donorId]) await seedProfileRow(id);
    // The organizer can be paid: without it both features refuse `payouts_unavailable`.
    await plantPayoutAccount(organizerId, PREFIX);
  });

  test.afterAll(async () => {
    for (const [key, state] of flagsBefore) await restoreFlagState(key, state);
    await cleanUpGivingFixtures(PREFIX);
    await member?.context().close();
    await donor?.context().close();
  });

  test('a member starts a free trial once a card is saved, stops it, and keeps it', async () => {
    const slug = `${PREFIX}-hikers-${RUN}`;
    const group = await plantDuesGroup({
      name: `${PREFIX} Hikers ${RUN}`,
      slug,
      organizerId,
      memberIds: [memberId],
      amountMinor: 500,
      currency: 'GBP',
      trialDays: 14,
    });

    await member.goto(`/groups/${slug}`);
    const panel = shown(member, 'dues-panel');
    await expect(panel).toBeVisible();
    await expect(shown(member, 'dues-price')).toHaveText('£5.00 a month');
    await expect(shown(member, 'dues-trial')).toHaveText('Your first 14 days are free.');
    await expectAccessible(member);

    // No saved card: the API refuses, and that refusal is what opens the card step.
    await shown(member, 'dues-join').click();
    await expect(shown(member, 'dues-add-card')).toContainText(
      'Dues renew on a saved card. Add one to join.',
    );
    expect(await memberDuesOf(group.id, memberId)).toBeNull();

    // A card saved (as the SetupIntent sync writes one), the same press starts the trial.
    await plantSavedCard(memberId, PREFIX);
    await member.reload();
    await shown(member, 'dues-join').click();
    await expect(shown(member, 'dues-status')).toHaveText('free trial');
    await expect(shown(member, 'dues-mine')).toContainText('Free trial until');
    expect(await memberDuesOf(group.id, memberId)).toEqual({
      status: 'trialing',
      cancelAtPeriodEnd: false,
    });

    // Stop: the trial runs to its end and nothing more is charged.
    await shown(member, 'dues-cancel').click();
    await expect(shown(member, 'dues-mine')).toContainText('Your dues end on');
    expect(await memberDuesOf(group.id, memberId)).toEqual({
      status: 'trialing',
      cancelAtPeriodEnd: true,
    });

    // Changing one's mind before the period ends carries the cycle on.
    await shown(member, 'dues-join').click();
    await expect(shown(member, 'dues-cancel')).toBeVisible();
    expect(await memberDuesOf(group.id, memberId)).toEqual({
      status: 'trialing',
      cancelAtPeriodEnd: false,
    });

    await member.goto('/dues');
    const row = shown(member, 'my-dues-row').filter({ hasText: `${PREFIX} Hikers ${RUN}` });
    await expect(row).toContainText('free trial');
    await expect(row.getByRole('link', { name: `Open ${PREFIX} Hikers ${RUN}` })).toHaveAttribute(
      'href',
      `/groups/${slug}`,
    );
    await expectAccessible(member);
  });

  test('a plan with no trial charges at once — and locally nothing is ever paid', async () => {
    const slug = `${PREFIX}-choir-${RUN}`;
    const group = await plantDuesGroup({
      name: `${PREFIX} Choir ${RUN}`,
      slug,
      organizerId,
      memberIds: [memberId],
      amountMinor: 1_200,
      currency: 'GBP',
      trialDays: 0,
    });

    await member.goto(`/groups/${slug}`);
    const join = shown(member, 'dues-join');
    // The total is on the button before anybody presses it.
    await expect(join).toHaveText(/^Join for £12\.\d\d$/u);
    await join.click();
    // Stripe is not configured here: the API's 503, which arrives with no reason
    // (q680), is worded by its status — and nothing is ever "paid".
    await expect(shown(member, 'dues-refusal')).toHaveText(
      "Payments aren't available right now. Nothing was charged.",
    );
    const stored = await memberDuesOf(group.id, memberId);
    expect(stored?.status ?? 'none').not.toBe('active');
  });

  test('a visitor sees the totals and the donor list, with no name for an anonymous gift', async ({
    browser,
  }) => {
    const title = `${PREFIX} Hall roof ${RUN}`;
    const { eventId, campaignId } = await plantFundraisingEvent({
      title,
      organizerId,
      goalMinor: 100_000,
      currency: 'GBP',
      deadlineDays: 10,
    });
    await plantDonation({
      campaignId,
      eventId,
      donorUserId: memberId,
      payeeUserId: organizerId,
      amountMinor: 10_000,
      feeMinor: 400,
      currency: 'GBP',
      anonymous: false,
    });
    await plantDonation({
      campaignId,
      eventId,
      donorUserId: donorId,
      payeeUserId: organizerId,
      amountMinor: 5_000,
      feeMinor: 200,
      currency: 'GBP',
      anonymous: true,
    });

    const visitor = await newPerson(browser);
    try {
      await visitor.goto(`/events/${eventId}`);
      const totals = shown(visitor, 'fundraising-totals');
      // Raised is the gifts, never the fee: 100 + 50, not 106.
      await expect(totals).toContainText('£150.00 raised');
      await expect(totals).toContainText('of £1,000.00');
      await expect(totals).toContainText('15%');
      await expect(totals).toContainText('2 donors');
      await expect(
        visitor.getByRole('progressbar', { name: 'Raised towards the goal' }),
      ).toHaveAttribute('value', '15');

      const donors = shown(visitor, 'fundraising-donor');
      await expect(donors).toHaveCount(2);
      await expect(donors.filter({ hasText: memberName })).toContainText('£100.00');
      await expect(donors.filter({ hasText: 'Anonymous' })).toContainText('£50.00');
      await expect(shown(visitor, 'fundraising-section')).not.toContainText(donorName);

      await expect(visitor.getByText('Sign in to donate or pledge.')).toBeVisible();
      await expect(shown(visitor, 'fundraising-donate')).toHaveCount(0);
      await expectAccessible(visitor);
    } finally {
      await visitor.context().close();
    }
  });

  test('a donor pledges, withdraws, opens Donate and finds their gift', async () => {
    const title = `${PREFIX} Hall roof ${RUN}`;
    // The event the visitor test planted, by its title.
    const eventId = await eventIdByTitle(title);

    await donor.goto(`/events/${eventId}`);
    await expect(shown(donor, 'fundraising-my-gifts')).toContainText('£50.00 · received');

    const amount = shown(donor, 'pledge-amount');
    await expect(async () => {
      await amount.fill('40');
      await expect(amount).toHaveValue('40', { timeout: 1_000 });
    }).toPass({ timeout: 15_000 });
    await shown(donor, 'pledge-submit').click();
    await expect(shown(donor, 'fundraising-my-pledge')).toContainText('You pledged £40.00.');
    await expect(shown(donor, 'fundraising-totals')).toContainText('£40.00 pledged');
    expect(await pledgesOf(eventId, donorId)).toEqual([
      { status: 'open', amountMinor: 4_000, anonymous: false },
    ]);
    await expect(shown(donor, 'fundraising-keep-pledge')).toHaveAttribute(
      'href',
      `/events/${eventId}/donate?pledge=1`,
    );
    await expectAccessible(donor);

    await shown(donor, 'pledge-withdraw').click();
    await expect(shown(donor, 'pledge-form')).toBeVisible();
    expect((await pledgesOf(eventId, donorId))[0]?.status).toBe('cancelled');

    await shown(donor, 'fundraising-donate').click();
    await expect(donor).toHaveURL(new RegExp(`/events/${eventId}/donate$`, 'u'));
    await expectAccessible(donor);
    const noStripe = shown(donor, 'donate-no-stripe');
    if (!(await noStripe.isVisible())) {
      const gift = shown(donor, 'donate-amount');
      await expect(async () => {
        await gift.fill('25');
        await expect(gift).toHaveValue('25', { timeout: 1_000 });
      }).toPass({ timeout: 15_000 });
      await shown(donor, 'donate-next').click();
      // Locally Stripe takes nothing: a refusal ("nothing was charged") or, with
      // test keys configured, the summary before the card — never a gift counted.
      await expect(
        shown(donor, 'donate-form').getByRole('alert').or(shown(donor, 'donate-summary')),
      ).toBeVisible();
    }

    await donor.goto('/donations');
    const row = shown(donor, 'my-donation-row').filter({ hasText: title });
    await expect(row).toContainText('received');
    await expect(row).toContainText('£50.00 gift · £52.00 charged');
    await expect(row).toContainText('Given anonymously');
    await expectAccessible(donor);
  });
});
