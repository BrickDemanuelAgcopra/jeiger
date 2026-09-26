/**
 * The value-driver and finance-analytics consoles in a browser (TASK-092i over
 * TASK-092g's and 092h's routes; `MON-2`, `MON-5`, `PLAN-2`; ADR-126, ADR-127).
 *
 * ## What it proves
 *
 * 1. **The support queue is the API's order**: a priority request filed after a
 *    standard one is answered first and is marked overdue at the server's
 *    `now`; Take and Close move the **stored** row along the transition table;
 *    a closed request offers nothing. The Read-only Auditor sees the queue and
 *    no control.
 * 2. **Finance analytics parse and draw** beneath Analytics ▸ Revenue — every
 *    panel's figure line renders only when its read parsed with the contracts
 *    schema, and a 90-day window, older than the active-account sets are kept,
 *    draws ARPU as a dash with the reason, never a zero.
 * 3. **Boost terms** are written on a new Spotlight pack and stored as typed;
 *    half a set is refused on its field, and terms on a non-Spotlight are
 *    refused with no row written.
 * 4. **Early access is explained** on the flag manager.
 * 5. **Link check**: both pages answer their own heading.
 */

import { expect, test, type Cookie, type Page } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  apiIsUp,
  cleanUpAccounts,
  cleanUpConsumableSkus,
  cleanUpSupportRequests,
  consumableSkuBoost,
  databaseIsLocal,
  relaxInternalMfa,
  restoreInternalMfa,
  seedConsumer,
  seedStaff,
  seedSupportRequest,
  STACK_REQUIRED,
  supportRequestRow,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 'p92ivd';
const RUN = Date.now().toString(36);
const SUBJECT = `${PREFIX} ${RUN}`;
const STANDARD = `${SUBJECT} standard`;
const PRIORITY = `${SUBJECT} priority`;
const SKU = `${PREFIX}-${RUN}`;

let support: StaffAccount | undefined;
let supportSession: readonly Cookie[] = [];
let financeSession: readonly Cookie[] = [];
let auditorSession: readonly Cookie[] = [];
let priorityId = '';
let standardId = '';

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  await relaxInternalMfa();
  await cleanUpSupportRequests(PREFIX);
  await cleanUpConsumableSkus(PREFIX);
  await cleanUpAccounts(PREFIX);

  const member = await seedConsumer(`${PREFIX}mem`);
  standardId = await seedSupportRequest({
    userId: member.userId,
    subject: STANDARD,
    tier: 'standard',
    createdMinutesAgo: 120,
    dueMinutesFromNow: null,
  });
  priorityId = await seedSupportRequest({
    userId: member.userId,
    subject: PRIORITY,
    tier: 'priority',
    createdMinutesAgo: 10,
    dueMinutesFromNow: -30,
  });

  support = await seedStaff({ prefix: `${PREFIX}cs`, role: 'customer_support' });
  const finance = await seedStaff({ prefix: `${PREFIX}fin`, role: 'finance_billing' });
  const auditor = await seedStaff({ prefix: `${PREFIX}ro`, role: 'readonly_auditor' });
  supportSession = await sessionCookies(browser, support);
  financeSession = await sessionCookies(browser, finance);
  auditorSession = await sessionCookies(browser, auditor);
});

test.afterAll(async () => {
  if (!(await databaseIsLocal())) return;
  await cleanUpSupportRequests(PREFIX);
  await cleanUpConsumableSkus(PREFIX);
  await cleanUpAccounts(PREFIX);
  await restoreInternalMfa();
});

/** Fill a field and read it back — WebKit can leave a controlled input empty (P88d). */
async function fillField(page: Page, label: string, value: string): Promise<void> {
  const field = page.getByLabel(label, { exact: true });
  await expect(async () => {
    await field.fill(value);
    await expect(field).toHaveValue(value);
  }).toPass();
}

/** The queue's rows for this run, in the order drawn. */
function queueRows(page: Page) {
  return page
    .getByRole('table', { name: /Support requests in the order/u })
    .filter({ visible: true })
    .getByRole('row')
    .filter({ hasText: SUBJECT });
}

test.describe('value drivers and finance analytics', () => {
  test.describe.configure({ mode: 'serial' });

  test('the support queue puts priority first and moves the stored row', async ({ page }) => {
    test.skip(support === undefined, STACK_REQUIRED);
    await useSession(page, supportSession);

    await page.goto('/system/support-console');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Support Console');

    const rows = queueRows(page);
    await expect(rows).toHaveCount(2);
    // Filed 110 minutes later, and still first: the tier outranks the age.
    await expect(rows.nth(0)).toContainText(PRIORITY);
    await expect(rows.nth(0)).toContainText('overdue');
    await expect(rows.nth(1)).toContainText(STANDARD);
    await expect(rows.nth(1)).toContainText('no SLA for this tier');
    await expect(rows.nth(1)).not.toContainText('overdue');

    await page.getByRole('button', { name: `Take: ${PRIORITY}` }).click();
    await expect(
      page.getByText('Taken. The request is in progress.', { exact: true }),
    ).toBeVisible();
    expect((await supportRequestRow(priorityId))?.status).toBe('in_progress');

    // In progress: returning and closing are offered, taking is not.
    await expect(
      page
        .getByRole('button', { name: `Return to the queue: ${PRIORITY}` })
        .filter({ visible: true }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: `Take: ${PRIORITY}` })).toHaveCount(0);

    await page
      .getByRole('button', { name: `Close: ${PRIORITY}` })
      .filter({ visible: true })
      .click();
    await expect(page.getByText(/^Closed\. The member sees it closed/u)).toBeVisible();
    const closed = await supportRequestRow(priorityId);
    expect(closed?.status).toBe('closed');
    expect(closed?.closedAt).not.toBeNull();

    // The waiting queue no longer lists it; the closed filter does, with no control.
    await expect(queueRows(page)).toHaveCount(1);
    await page.goto('/system/support-console?status=closed');
    await expect(queueRows(page).filter({ hasText: PRIORITY })).toHaveCount(1);
    await expect(page.getByRole('button', { name: new RegExp(PRIORITY, 'u') })).toHaveCount(0);
    expect((await supportRequestRow(standardId))?.status).toBe('open');
  });

  test('the Read-only Auditor reads the queue and is offered no move', async ({ page }) => {
    test.skip(support === undefined, STACK_REQUIRED);
    await useSession(page, auditorSession);

    await page.goto('/system/support-console');
    await expect(queueRows(page).filter({ hasText: STANDARD })).toHaveCount(1);
    await expect(page.getByTestId('support-queue-now')).toContainText(
      'needs permission.support.manage',
    );
    await expect(page.getByRole('button', { name: new RegExp(SUBJECT, 'u') })).toHaveCount(0);
  });

  test('Analytics ▸ Revenue draws the finance panels, and an unmeasured ARPU as a dash', async ({
    page,
  }) => {
    test.skip(support === undefined, STACK_REQUIRED);
    await useSession(page, financeSession);

    await page.goto('/analytics/revenue');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Revenue');
    await Promise.all(
      [
        'Finance analytics',
        'ARPU and ARPPU',
        'Cohort lifetime value',
        'Forecast',
        'Remove-ads conversions',
        'Advertising revenue split',
      ].map(async (title) =>
        expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible(),
      ),
    );
    // Each line renders only when its read parsed with the contracts schema.
    await expect(page.getByTestId('unit-economics-active')).toBeVisible();
    await expect(page.getByTestId('ad-free-totals')).toContainText(
      /^All placements: \d+ upgrades/u,
    );
    await expect(page.getByText('so this section has no data to show')).toHaveCount(0);
    await expect(
      page.getByText('You do not hold the permission this section reads with.'),
    ).toHaveCount(0);

    // Ninety days reaches past the 32 days active accounts are kept.
    await page.goto('/analytics/revenue?days=90');
    await expect(page.getByTestId('unit-economics-active')).toHaveText(/^Active accounts: — ·/u);
  });

  test('a Spotlight pack carries its own boost terms; nothing else can', async ({ page }) => {
    test.skip(support === undefined, STACK_REQUIRED);
    await useSession(page, financeSession);

    await page.goto('/subscriptions/consumables');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Consumables');

    // Half a set of terms is refused on the missing field.
    await fillField(page, 'Code', `${SKU}-half`);
    await page.getByLabel('Kind', { exact: true }).selectOption('spotlight');
    await fillField(page, 'Credits', '3');
    await fillField(page, 'Boost minutes', '90');
    await page.getByRole('button', { name: 'Create pack (off sale)' }).click();
    await expect(page.getByText('Give the multiplier with the minutes.')).toBeVisible();
    expect(await consumableSkuBoost(`${SKU}-half`)).toBeUndefined();

    await page.goto('/subscriptions/consumables');
    await fillField(page, 'Code', `${SKU}-spot`);
    await page.getByLabel('Kind', { exact: true }).selectOption('spotlight');
    await fillField(page, 'Credits', '3');
    await fillField(page, 'Boost minutes', '90');
    await fillField(page, 'Boost multiplier', '2.5');
    await page.getByRole('button', { name: 'Create pack (off sale)' }).click();
    await expect(
      page.getByText('Created. Price it, then put it on sale.', { exact: true }),
    ).toBeVisible();
    expect(await consumableSkuBoost(`${SKU}-spot`)).toEqual({ minutes: 90, multiplier: 2.5 });

    await page.goto('/subscriptions/consumables');
    await expect(
      page
        .getByRole('row')
        .filter({ hasText: `${SKU}-spot` })
        .filter({ visible: true }),
    ).toContainText('90 min × 2.5');

    // A SuperSwipe pack is not a boost: refused, and no row.
    await fillField(page, 'Code', `${SKU}-swipe`);
    await page.getByLabel('Kind', { exact: true }).selectOption('superswipe');
    await fillField(page, 'Credits', '5');
    await fillField(page, 'Boost minutes', '90');
    await fillField(page, 'Boost multiplier', '2');
    await page.getByRole('button', { name: 'Create pack (off sale)' }).click();
    await expect(page.getByText('Only a Spotlight pack carries boost terms.')).toBeVisible();
    expect(await consumableSkuBoost(`${SKU}-swipe`)).toBeUndefined();
  });

  test('the flag manager explains early access', async ({ page }) => {
    test.skip(support === undefined, STACK_REQUIRED);
    await useSession(page, auditorSession);

    await page.goto('/system/feature-flags');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Feature Flags');
    await expect(page.getByRole('heading', { name: 'Early access', exact: true })).toBeVisible();
    await expect(page.getByTestId('early-access-flags')).toHaveText(
      /^(No flag is targeted at early access\.|Targeted at early access: .+\.)$/u,
    );
    await expect(page.getByRole('link', { name: 'entitlement matrix' })).toHaveAttribute(
      'href',
      '/subscriptions/entitlements',
    );
  });
});
