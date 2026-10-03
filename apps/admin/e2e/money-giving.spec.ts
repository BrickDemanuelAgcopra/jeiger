/**
 * TASK-103d · Money ▸ Tickets/Dues/Donations (`RSVP-5`; feature map §14 rows
 * 6–7, §40 Money; ADR-150, ADR-151).
 *
 * 1. A Super Admin sees the three lists — ticket payments, dues periods and
 *    donations — where the `PlannedPanel` naming TASK-103 used to be; a dues
 *    period planted in a group and a gift planted on a campaign are found by
 *    their group and event filters, by id and figures (never a name), the
 *    anonymous gift marked as anonymous **to the public** only; narrowing one
 *    list keeps the other's filter in the URL.
 * 2. Finance & Billing holds the section (`permission.finance.manage`) and not
 *    the rsvp module's read (`permission.community.read`): the ticket ledger is
 *    drawn and the other two lists say which permission they need (q1049).
 * 3. The page offers no verb over a payment, and passes axe.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Cookie } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  apiIsUp,
  cleanUpAccounts,
  cleanUpEvents,
  cleanUpGroups,
  databaseIsLocal,
  plantGivingRows,
  relaxInternalMfa,
  restoreInternalMfa,
  seedConsumer,
  seedStaff,
} from './support/fixtures';

const PREFIX = 'p103dmoney';
const PATH = '/money/tickets-dues-donations';
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

let planted: Awaited<ReturnType<typeof plantGivingRows>> | undefined;
let payerId = '';
let adminSession: readonly Cookie[] = [];
let financeSession: readonly Cookie[] = [];

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;
  await relaxInternalMfa();
  await cleanUpEvents(PREFIX);
  await cleanUpGroups(PREFIX);
  await cleanUpAccounts(PREFIX);
  const admin = await seedStaff({ prefix: `${PREFIX}sa`, role: 'super_admin' });
  const finance = await seedStaff({ prefix: `${PREFIX}fin`, role: 'finance_billing' });
  const organizer = await seedConsumer(`${PREFIX}org`);
  const payer = await seedConsumer(`${PREFIX}pay`);
  payerId = payer.userId;
  planted = await plantGivingRows({ prefix: PREFIX, organizerId: organizer.userId, payerId });
  adminSession = await sessionCookies(browser, admin);
  financeSession = await sessionCookies(browser, finance);
});

test.afterAll(async () => {
  if (!(await databaseIsLocal())) return;
  await cleanUpEvents(PREFIX);
  await cleanUpGroups(PREFIX);
  await restoreInternalMfa();
});

test('the three lists, each found by its own filter, ids and figures only', async ({ page }) => {
  test.skip(planted === undefined, 'needs the local API and database');
  if (planted === undefined) return;
  await useSession(page, adminSession);

  await page.goto(`${PATH}?giftEvent=${planted.eventId}`);
  await expect(page.getByRole('heading', { name: 'Ticket payments' })).toBeVisible();
  await expect(page.getByText('TASK-103', { exact: false })).toHaveCount(0);

  const gifts = page.getByRole('table', { name: /Donations, newest first/u });
  await expect(gifts.getByRole('row')).toHaveCount(2); // the header and the one gift
  await expect(gifts).toContainText(payerId);
  await expect(gifts).toContainText('anonymous to the public');
  await expect(gifts).toContainText('£25.00');
  await expect(gifts).toContainText('£1.00');

  // Narrowing the dues list keeps the donations filter.
  const duesFilter = page.getByTestId('dues-filter');
  await expect(async () => {
    await duesFilter.getByLabel('Group', { exact: true }).fill(planted!.groupId);
    await expect(duesFilter.getByLabel('Group', { exact: true })).toHaveValue(planted!.groupId);
  }).toPass({ timeout: 30_000 });
  await duesFilter.getByRole('button', { name: 'Show' }).click();
  await expect(page).toHaveURL(new RegExp(`duesGroup=${planted.groupId}`, 'u'));
  await expect(page).toHaveURL(new RegExp(`giftEvent=${planted.eventId}`, 'u'));

  const dues = page.getByRole('table', { name: /Membership dues periods/u });
  await expect(dues.getByRole('row')).toHaveCount(2);
  await expect(dues).toContainText(planted.groupId);
  await expect(dues).toContainText(payerId);
  await expect(dues).toContainText('£7.50');
  await expect(dues).toContainText('not yet');
  await expect(gifts.getByRole('row')).toHaveCount(2);

  // Read-only: no verb over a payment anywhere on the page.
  await expect(page.getByRole('button', { name: /refund|waive|retry/iu })).toHaveCount(0);
  const results = await new AxeBuilder({ page })
    .withTags(TAGS)
    .disableRules(['color-contrast'])
    .analyze();
  expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([]);
});

test('Finance & Billing reads the ledger here, and is told which permission the other two need', async ({
  page,
}) => {
  test.skip(planted === undefined, 'needs the local API and database');
  await useSession(page, financeSession);
  await page.goto(PATH);
  await expect(page.getByRole('heading', { name: 'Ticket payments' })).toBeVisible();
  await expect(
    page.getByText('You do not hold the permission this section reads with.'),
  ).toHaveCount(2);
});
