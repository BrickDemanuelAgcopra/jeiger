/**
 * TASK-103d · a group's membership dues, the organizer's side (`RSVP-5`;
 * feature map §14 row 7 "Configure", §28 row 4; ADR-150).
 *
 * What is asserted is what the server stored, never only the text:
 *
 * 1. **No payout account, no plan form.** The Primary Organizer opens Dues
 *    from the group nav and is offered the payout step, not a plan the write
 *    would refuse; pressing it locally (no Stripe) is refused and **no**
 *    account row is written. With an account, the plan form is drawn from the
 *    rules read, and Start writes the `group_dues_plans` row it showed —
 *    5.50 GBP as **550**, monthly, a 7-day trial.
 * 2. **Paid, unpaid, waive, refund.** With one member owing and one paid up,
 *    the figures are the API's (collected £5.50, unpaid the period plus its
 *    fee); waiving the owed period writes `waived` and makes the member
 *    `active`; refunding the paid one is asked of Stripe first, which is not
 *    configured here, so the page says nothing was refunded and the charge is
 *    still `paid`.
 * 3. **Whose screen.** A member is shown no console at all.
 * 4. axe (WCAG 2.1 A/AA; `color-contrast` is `a11y.spec.ts`'s).
 *
 * The member dues are planted as the cycle leaves them (a failed renewal, a
 * paid period): producing them for real needs a card charged off-session.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Cookie, type Page } from '@playwright/test';

import { sessionCookies, useSession } from './support/dashboard';
import {
  apiAs,
  apiIsUp,
  cleanUp,
  cleanUpDuesFixtures,
  cleanUpGroups,
  databaseIsLocal,
  duesRowsOf,
  organizerPlanCell,
  payoutAccountCount,
  plantMemberDues,
  plantPayoutAccount,
  seedAccount,
  seedOrganizer,
  seedStaff,
  setFlagState,
  setOrganizerPlanCell,
  STACK_REQUIRED,
  type Account,
} from './support/fixtures';

const PREFIX = 'p103ddues';
const UNIQUE = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

interface Fixtures {
  readonly organizer: Account;
  readonly owing: Account;
  readonly paid: Account;
  readonly groupId: string;
}

let fixtures: Fixtures | undefined;
let skipReason: string | undefined;
let organizerCookies: readonly Cookie[] = [];
let memberCookies: readonly Cookie[] = [];
let flagBefore = 'disabled';
let cellBefore: unknown = null;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) {
    skipReason = STACK_REQUIRED;
    return;
  }
  await cleanUpGroups(PREFIX);
  await cleanUp(PREFIX);

  const organizer = await seedOrganizer(`${PREFIX}org`);
  const owing = await seedAccount(`${PREFIX}ana`);
  const paid = await seedAccount(`${PREFIX}ben`);
  const reviewer = await seedStaff(`${PREFIX}rev`, 'community_manager');

  flagBefore = await setFlagState('member_dues', 'enabled');
  cellBefore = await organizerPlanCell('group.dues');
  await setOrganizerPlanCell('group.dues', true, [organizer.userId]);

  const created = await apiAs(organizer, '/groups', {
    method: 'POST',
    body: {
      name: `${PREFIX} Rowing Club ${UNIQUE}`,
      slug: `p103d-rowing-${UNIQUE}`,
      membershipPolicy: 'open',
      photoRequired: false,
    },
  });
  expect(created.status, await created.clone().text()).toBe(201);
  const group = (await created.json()) as { id: string; status: string };
  if (group.status === 'pending') {
    const decided = await apiAs(reviewer, `/admin/groups/${group.id}/decision`, {
      method: 'POST',
      body: { decision: 'approve', note: 'TASK-103d acceptance run' },
    });
    expect(decided.status, await decided.clone().text()).toBeLessThan(300);
  }
  for (const member of [owing, paid]) {
    // oxlint-disable-next-line no-await-in-loop -- two joins, in order
    const joined = await apiAs(member, `/groups/${group.id}/members`, { method: 'POST', body: {} });
    expect(joined.status).toBe(201);
  }

  fixtures = { organizer, owing, paid, groupId: group.id };
  organizerCookies = await sessionCookies(browser, organizer);
  memberCookies = await sessionCookies(browser, owing);
});

test.afterAll(async () => {
  if (skipReason !== undefined) return;
  await setFlagState('member_dues', flagBefore === 'enabled' ? 'enabled' : 'disabled');
  await setOrganizerPlanCell(
    'group.dues',
    cellBefore,
    fixtures === undefined ? [] : [fixtures.organizer.userId],
  );
  await cleanUpDuesFixtures(PREFIX);
  await cleanUpGroups(PREFIX);
  await cleanUp(PREFIX);
});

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

test('payouts first, then a plan written exactly as the form showed it', async ({ page }) => {
  test.skip(fixtures === undefined, skipReason ?? 'no fixtures');
  if (fixtures === undefined) return;
  test.setTimeout(120_000);
  await useSession(page, organizerCookies);

  await page.goto(`/g/${fixtures.groupId}`);
  await page.getByRole('navigation').getByRole('link', { name: 'Dues', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/g/${fixtures.groupId}/dues$`, 'u'));
  await expect(page.getByTestId('dues-plan')).toHaveText('This group does not charge dues.');

  // No payout account: the payout step, and no plan form the write would refuse.
  const payouts = page.getByTestId('dues-payouts').filter({ visible: true });
  await expect(payouts).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start charging dues' })).toHaveCount(0);
  await expectAccessible(page);
  await fill(page, 'Country of your bank account (two letters)', 'GB');
  await payouts.getByRole('button', { name: 'Set up payouts' }).click();
  // Locally there is no Stripe (or no `billing.connect_countries`): refused, nothing opened.
  await expect(payouts.getByRole('alert')).toBeVisible();
  await expect(payouts.getByRole('link', { name: 'Continue to Stripe' })).toHaveCount(0);
  expect(await payoutAccountCount(fixtures.organizer.userId)).toBe(0);

  await plantPayoutAccount(fixtures.organizer.userId, PREFIX);
  await page.reload();
  await expect(page.getByTestId('dues-payouts')).toHaveCount(0);
  await fill(page, 'Amount', '5.50');
  await fill(page, 'Currency', 'GBP');
  await page.getByLabel('How often', { exact: true }).selectOption('month');
  await fill(page, 'Free trial (days, up to 30)', '7');
  await page.getByRole('button', { name: 'Start charging dues' }).click();

  await expect
    .poll(async () => (await duesRowsOf(fixtures!.groupId)).plan, { timeout: 30_000 })
    .toEqual({
      status: 'active',
      amountMinor: 550,
      currency: 'GBP',
      interval: 'month',
      trialDays: 7,
    });
  await expect(page.getByTestId('dues-plan').filter({ visible: true })).toHaveText(
    '£5.50 a month · 7 days free for new members',
  );
  await expectAccessible(page);
});

test('paid and unpaid members: the API’s figures, a waived period, a refund Stripe must answer', async ({
  page,
}) => {
  test.skip(fixtures === undefined, skipReason ?? 'no fixtures');
  if (fixtures === undefined) return;
  test.setTimeout(120_000);
  const owing = await plantMemberDues({
    groupId: fixtures.groupId,
    userId: fixtures.owing.userId,
    organizerId: fixtures.organizer.userId,
    state: 'owing',
    amountMinor: 550,
    feeMinor: 22,
    currency: 'GBP',
  });
  const paid = await plantMemberDues({
    groupId: fixtures.groupId,
    userId: fixtures.paid.userId,
    organizerId: fixtures.organizer.userId,
    state: 'paid',
    amountMinor: 550,
    feeMinor: 22,
    currency: 'GBP',
  });
  await useSession(page, organizerCookies);
  await page.goto(`/g/${fixtures.groupId}/dues`);

  await expect(page.getByTestId('dues-collected')).toHaveText('£5.50');
  await expect(page.getByTestId('dues-unpaid')).toHaveText('£5.72');
  await expect(page.getByTestId('dues-count-past_due')).toContainText('1');
  await expect(page.getByTestId('dues-count-active')).toContainText('1');
  // The paid period is the organizer's after its payout; until then it is refundable.
  const paidRow = page
    .getByTestId('dues-charge')
    .filter({ visible: true })
    .filter({ has: page.getByTestId('dues-charge-status').getByText('Paid', { exact: true }) });
  await expect(paidRow.getByTestId('dues-charge-payout')).toContainText('Pays out to you on');
  // The owing member can be waived; the period is what they owe, not a future one.
  const owingRow = page
    .getByTestId('dues-member')
    .filter({ visible: true })
    .filter({ hasText: 'Payment failed — retrying' });
  await expect(owingRow).toContainText('Owes £5.72');
  await expectAccessible(page);

  const waive = owingRow.getByRole('form');
  await expect(async () => {
    await waive.getByLabel('Note for your records', { exact: true }).fill('Hardship this month');
    await expect(waive.getByLabel('Note for your records', { exact: true })).toHaveValue(
      'Hardship this month',
    );
  }).toPass({ timeout: 30_000 });
  await waive.getByRole('button', { name: 'Waive the owed period' }).click();
  await expect
    .poll(async () => (await duesRowsOf(fixtures!.groupId)).charges[owing.chargeId], {
      timeout: 30_000,
    })
    .toBe('waived');
  expect((await duesRowsOf(fixtures.groupId)).dues[owing.duesId]).toBe('active');
  await expect(page.getByTestId('dues-unpaid').filter({ visible: true })).toHaveText('£0.00');

  const refund = paidRow.getByRole('form');
  await expect(async () => {
    await refund.getByLabel('Reason', { exact: true }).fill('Paid twice by mistake');
    await expect(refund.getByLabel('Reason', { exact: true })).toHaveValue('Paid twice by mistake');
  }).toPass({ timeout: 30_000 });
  await refund.getByRole('button', { name: 'Refund' }).click();
  await expect(refund.getByRole('alert')).toContainText('Nothing was refunded');
  expect((await duesRowsOf(fixtures.groupId)).charges[paid.chargeId]).toBe('paid');
});

test('a member is shown no dues console', async ({ page }) => {
  test.skip(fixtures === undefined, skipReason ?? 'no fixtures');
  if (fixtures === undefined) return;
  await useSession(page, memberCookies);
  await page.goto(`/g/${fixtures.groupId}/dues`);
  await expect(page.getByRole('heading', { name: 'No such screen' })).toBeVisible();
  await expect(page.getByTestId('dues-figures')).toHaveCount(0);
});
