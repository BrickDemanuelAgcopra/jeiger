/**
 * Monetization ▸ Revenue Streams and ▸ Dynamic Pricing, and Subscriptions ▸
 * Lifetime Plans, in a browser (TASK-092e over TASK-092a–d and 092f's routes;
 * `MON-2`, `MON-3`, `MON-5`; ADR-121–125).
 *
 * ## What it proves
 *
 * 1. **A lifetime plan is made on Lifetime Plans** and lands as a `lifetime`
 *    row; the builder starts a new plan on `monthly` (it said `'month'`, which
 *    is no interval) and **keeps a per-group, first-time-free plan per-group
 *    and first-time-free across a save** — the full-replace reset ADR-125
 *    warned of, checked in the stored row.
 * 2. **The price book resolves through the console**: a quote names the
 *    plan's own fields, a scheduled country price takes over *when it starts*
 *    (a quote at that instant), and ending then withdrawing it leaves no row.
 *    Every book row the spec writes is in the future, because a price that has
 *    taken effect can never be deleted.
 * 3. **A price test moves draft → running → ended**, and a refused test keeps
 *    what was typed.
 * 4. **Revenue Streams** lists the launch streams, writes and deactivates a
 *    fee row, and draws an empty window's coverage as a dash with a sentence —
 *    never a percentage.
 * 5. **The Read-only Auditor** sees the three screens and no form.
 * 6. **Link check**: every Monetization child and Lifetime Plans answers its own
 *    heading, and every child not built here names the task that builds it.
 *
 * ## Who is signed in
 *
 * **Finance/Billing** — `permission.plan.read`/`.edit`, `…finance.manage`,
 * `…analytics.view` — the one internal role the three screens were written
 * for, rather than a Super Admin whose `scope_id NULL` grant would hide a
 * control drawn on the wrong permission.
 */

/* oxlint-disable no-await-in-loop -- the link check visits one page at a time in one
   tab; parallel navigations of one page would race each other. */

import { expect, test, type Cookie, type Page } from '@playwright/test';

import { NAV_SECTIONS } from '../src/lib/nav';
import { sessionCookies, useSession } from './support/console';
import {
  apiIsUp,
  cleanUpAccounts,
  cleanUpMonetization,
  databaseIsLocal,
  feeRowByNote,
  planPriceRowCount,
  planRowBySlug,
  relaxInternalMfa,
  restoreInternalMfa,
  seedStaff,
  STACK_REQUIRED,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 'p92emon';
/** Plan slugs, a test key and a fee note all start with this, and teardown deletes by it. */
const SLUG = 'p92e_';
const RUN = Date.now().toString(36);
const LIFETIME_SLUG = `${SLUG}life_${RUN}`;
const PRO_SLUG = `${SLUG}pro_${RUN}`;
const TEST_KEY = `${SLUG}t_${RUN}`;
const FEE_NOTE = `${SLUG}fee_${RUN}`;

let finance: StaffAccount | undefined;
let session: readonly Cookie[] = [];
let auditorSession: readonly Cookie[] = [];

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  await relaxInternalMfa();
  await cleanUpMonetization(SLUG);
  await cleanUpAccounts(PREFIX);

  finance = await seedStaff({ prefix: `${PREFIX}fin`, role: 'finance_billing' });
  const auditor = await seedStaff({ prefix: `${PREFIX}ro`, role: 'readonly_auditor' });
  session = await sessionCookies(browser, finance);
  auditorSession = await sessionCookies(browser, auditor);
});

test.afterAll(async () => {
  if (!(await databaseIsLocal())) return;
  await cleanUpMonetization(SLUG);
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

test.describe('the Monetization consoles', () => {
  test.describe.configure({ mode: 'serial' });

  test('Lifetime Plans makes a one-payment plan', async ({ page }) => {
    test.skip(finance === undefined, STACK_REQUIRED);
    await useSession(page, session);

    await page.goto('/subscriptions/lifetime-plans');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Lifetime Plans');
    await expect(page.getByRole('heading', { name: 'What a lifetime plan is' })).toBeVisible();

    const interval = page.getByLabel('Interval', { exact: true });
    await expect(interval).toHaveValue('lifetime');

    await fillField(page, 'Slug', LIFETIME_SLUG);
    await fillField(page, 'Name', `Lifetime ${RUN}`);
    await page.getByLabel('Status', { exact: true }).selectOption('active');
    await fillField(page, 'Price (minor units)', '4999');
    await fillField(page, 'Currency', 'GBP');
    await page.getByRole('button', { name: 'Create plan' }).click();
    await expect(page.getByText('Created.', { exact: true })).toBeVisible();

    // The list is refreshed by the action; the row is the proof, not the message.
    await expect(
      page.getByRole('row').filter({ hasText: LIFETIME_SLUG }).filter({ visible: true }),
    ).toBeVisible();
    expect((await planRowBySlug(LIFETIME_SLUG))?.interval).toBe('lifetime');
  });

  test('the plan builder starts on monthly and keeps a per-group, first-time-free plan on save', async ({
    page,
  }) => {
    test.skip(finance === undefined, STACK_REQUIRED);
    await useSession(page, session);

    await page.goto('/subscriptions/plans?audience=organizer');
    await expect(page.getByLabel('Interval', { exact: true })).toHaveValue('monthly');

    await fillField(page, 'Slug', PRO_SLUG);
    // The page is filtered to organizer plans, and the builder starts on that audience.
    await expect(page.getByRole('combobox', { name: 'Audience' })).toHaveValue('organizer');
    await fillField(page, 'Name', `Pro ${RUN}`);
    await fillField(page, 'Price (minor units)', '1500');
    await fillField(page, 'Currency', 'GBP');
    await page.getByLabel('Price model', { exact: true }).selectOption('per_group');
    await fillField(page, 'Minimum groups billed', '2');
    await page.getByRole('checkbox', { name: 'Free for first-time organizers' }).click();
    await page.getByRole('button', { name: 'Create plan' }).click();
    await expect(page.getByText('Created.', { exact: true })).toBeVisible();

    const created = await planRowBySlug(PRO_SLUG);
    expect(created?.quantityRule).toEqual({ model: 'per_group', minimumQuantity: 2 });
    expect(created?.firstTimeFree).toBe(true);
    if (created === undefined) return;

    // A save is a full replace: rename it and nothing else.
    await page.goto(`/subscriptions/plans?audience=organizer&edit=${created.id}`);
    await expect(page.getByRole('heading', { name: `Edit Pro ${RUN}` })).toBeVisible();
    await fillField(page, 'Name', `Pro ${RUN} renamed`);
    await page.getByRole('button', { name: 'Save plan' }).click();
    await expect(
      page.getByText('Saved. The diff is in the audit log.', { exact: true }),
    ).toBeVisible();

    const saved = await planRowBySlug(PRO_SLUG);
    expect(saved?.name).toBe(`Pro ${RUN} renamed`);
    expect(saved?.quantityRule).toEqual({ model: 'per_group', minimumQuantity: 2 });
    expect(saved?.firstTimeFree).toBe(true);
  });

  test('the price book resolves a scheduled price when it starts, and leaves nothing when withdrawn', async ({
    page,
  }) => {
    test.skip(finance === undefined, STACK_REQUIRED);
    test.setTimeout(120_000);
    await useSession(page, session);
    const plan = await planRowBySlug(LIFETIME_SLUG);
    expect(plan).toBeDefined();
    if (plan === undefined) return;

    await page.goto(`/monetization/dynamic-pricing?planId=${plan.id}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Dynamic Pricing');
    await expect(page.getByText('No book row.')).toBeVisible();

    // Today, the plan's own fields price it.
    await fillField(page, 'Buyer country', 'GB');
    await page.getByRole('button', { name: 'Quote', exact: true }).click();
    const quote = page.getByTestId('price-quote').filter({ visible: true });
    await expect(quote).toContainText("the plan's own fields");
    await expect(quote).toContainText('£49.99');

    // A GB price from 2099.
    const schedule = page.getByTestId('price-schedule').filter({ visible: true });
    await fillField(page, 'Country', 'GB');
    await fillField(page, 'Currency', 'GBP');
    await fillField(page, 'List price (minor units)', '3999');
    await fillField(page, 'Starts (UTC)', '2099-01-01T00:00');
    await schedule.getByRole('button', { name: 'Schedule price' }).click();
    await expect(page.getByText('Price scheduled.')).toBeVisible();
    const row = page
      .getByRole('row')
      .filter({ hasText: '2099-01-01T00:00' })
      .filter({ visible: true });
    await expect(row).toContainText('scheduled');

    // The same buyer, in 2099, is charged the book row.
    await fillField(page, 'Buyer country', 'GB');
    await fillField(page, 'At (UTC)', '2099-06-01T00:00');
    await page.getByRole('button', { name: 'Quote', exact: true }).click();
    await expect(quote).toContainText('£39.99');
    await expect(quote).toContainText('book row');

    // End it later that year, then withdraw it before it ever starts.
    const scheduled = page
      .getByRole('row')
      .filter({ hasText: '2099-01-01T00:00' })
      .filter({ visible: true });
    await scheduled.getByLabel('End at (UTC)').fill('2099-12-01T00:00');
    await scheduled.getByRole('button', { name: 'End price' }).click();
    await expect(page.getByText('Price end set.')).toBeVisible();
    await expect(
      page.getByRole('row').filter({ hasText: '2099-12-01T00:00' }).filter({ visible: true }),
    ).toBeVisible();

    await page
      .getByRole('row')
      .filter({ hasText: '2099-01-01T00:00' })
      .filter({ visible: true })
      .getByRole('button', { name: 'Withdraw' })
      .click();
    await expect(page.getByText('Price withdrawn before it took effect.')).toBeVisible();
    expect(await planPriceRowCount(plan.id)).toBe(0);
  });

  test('a price test moves draft → running → ended, and a refused one keeps what was typed', async ({
    page,
  }) => {
    test.skip(finance === undefined, STACK_REQUIRED);
    await useSession(page, session);
    const plan = await planRowBySlug(LIFETIME_SLUG);
    if (plan === undefined) return;

    await page.goto(`/monetization/dynamic-pricing?planId=${plan.id}`);
    const create = page.getByTestId('price-test-create').filter({ visible: true });

    // Shares that do not add up are the schema's refusal, and the key survives it.
    await fillField(page, 'Test key', TEST_KEY);
    await fillField(page, 'Test name', `Test ${RUN}`);
    await create.getByLabel('Variants').fill('control = 5000\ncheap = 4000');
    await create.getByRole('button', { name: 'Create test' }).click();
    await expect(create.getByText(/add up to 100%/u)).toBeVisible();
    await expect(page.getByLabel('Test key', { exact: true })).toHaveValue(TEST_KEY);

    await create.getByLabel('Variants').fill('control = 5000\ncheap = 5000');
    await create.getByRole('button', { name: 'Create test' }).click();
    await expect(page.getByText('Price test created as a draft.')).toBeVisible();

    const testRow = () =>
      page.getByRole('row').filter({ hasText: TEST_KEY }).filter({ visible: true });
    await expect(testRow()).toContainText('draft');
    await testRow()
      .getByRole('button', { name: `Start test ${TEST_KEY}` })
      .click();
    await expect(page.getByText('Price test started.')).toBeVisible();
    await expect(testRow()).toContainText('running');
    await expect(testRow()).toContainText('nothing sold yet');

    await testRow()
      .getByRole('button', { name: `End test ${TEST_KEY}` })
      .click();
    await expect(page.getByText('Price test ended.')).toBeVisible();
    await expect(testRow()).toContainText('ended');
    await expect(testRow().getByRole('button')).toHaveCount(0);
  });

  test('Revenue Streams lists the launch streams, writes and deactivates a fee row, and never scores an empty window', async ({
    page,
  }) => {
    test.skip(finance === undefined, STACK_REQUIRED);
    test.setTimeout(120_000);
    await useSession(page, session);

    await page.goto('/monetization/revenue-streams');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Revenue Streams');
    await expect(page.getByTestId('launch-summary')).toContainText('Launch streams (MON-2):');
    await expect(page.getByTestId('launch-summary')).toContainText('of 13 priced');
    await expect(
      page.getByRole('row').filter({ hasText: 'commission_venue_booking' }).first(),
    ).toBeVisible();

    // A CA ticket fee from 2099 — scheduled, so it prices nothing today.
    const form = page.getByTestId('fee-row-create').filter({ visible: true });
    await form.getByLabel('Stream', { exact: true }).selectOption('ticket_fee');
    await form.getByLabel('Fee type', { exact: true }).selectOption('pct');
    await fillField(page, 'Value (bps or minor units)', '250');
    await fillField(page, 'Region', 'CA');
    await form.getByLabel('Currency', { exact: true }).fill('CAD');
    await form.getByLabel('Effective from (UTC)').fill('2099-01-01T00:00');
    await fillField(page, 'Note', FEE_NOTE);
    await form.getByRole('button', { name: 'Write fee row' }).click();
    await expect(page.getByText('Fee row written.')).toBeVisible();
    expect((await feeRowByNote(FEE_NOTE))?.active).toBe(true);

    const rows = page.getByTestId('fee-rows-ticket_fee').filter({ visible: true });
    await rows.locator('summary').click();
    const feeRow = rows.getByRole('row').filter({ hasText: FEE_NOTE });
    await expect(feeRow).toContainText('scheduled');
    await expect(feeRow).toContainText('2.50%');
    await feeRow.getByRole('button', { name: /^Deactivate ticket_fee row/u }).click();
    await expect(page.getByText('Fee row deactivated.')).toBeVisible();
    expect((await feeRowByNote(FEE_NOTE))?.active).toBe(false);

    // A window with no ledger row: a dash and a sentence, not 0% or 100%.
    await page.goto('/monetization/revenue-streams?from=2001-01-01&to=2001-01-02');
    const coverage = page.getByTestId('attribution-coverage');
    await expect(coverage).toContainText('—');
    await expect(coverage).toContainText('nothing to attribute');
    await expect(page.getByText('No money moved in this window.')).toBeVisible();

    // An unreadable window falls back and says so.
    await page.goto('/monetization/revenue-streams?from=2001-02-31&to=2001-03-01');
    await expect(page.getByText('That window could not be read')).toBeVisible();
    await expect(coverage).toContainText(/(\d+\.\d%|—)/u);
  });

  test('the Read-only Auditor sees all three screens and no form', async ({ page }) => {
    test.skip(finance === undefined, STACK_REQUIRED);
    await useSession(page, auditorSession);
    const plan = await planRowBySlug(LIFETIME_SLUG);

    await page.goto('/monetization/revenue-streams');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Revenue Streams');
    await expect(page.getByTestId('launch-summary')).toBeVisible();
    await expect(page.getByTestId('attribution-coverage')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Write a fee row' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Deactivate/u })).toHaveCount(0);

    await page.goto(`/monetization/dynamic-pricing?planId=${plan?.id ?? ''}`);
    await expect(page.getByRole('heading', { name: /^Price book/u })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Schedule a price' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Create a price test' })).toHaveCount(0);

    await page.goto('/subscriptions/lifetime-plans');
    await expect(page.getByRole('row').filter({ hasText: LIFETIME_SLUG })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Create a lifetime plan' })).toHaveCount(0);
  });

  test('link check: every Monetization child and Lifetime Plans answers its own heading', async ({
    page,
  }) => {
    test.skip(finance === undefined, STACK_REQUIRED);
    test.setTimeout(180_000);
    await useSession(page, session);

    const monetization = NAV_SECTIONS.find((section) => section.label === 'Monetization');
    const lifetime = NAV_SECTIONS.find(
      (section) => section.label === 'Subscriptions',
    )?.children.find((child) => child.label === 'Lifetime Plans');
    expect(monetization).toBeDefined();
    expect(lifetime?.built).toBe(true);
    const nodes = [
      ...(monetization?.children ?? []),
      ...(lifetime === undefined ? [] : [lifetime]),
    ];

    // Sequential on purpose: one page, one navigation at a time.
    for (const node of nodes) {
      await page.goto(node.path);
      await expect(page.getByRole('heading', { level: 1 }), node.path).toHaveText(node.label);
      await expect(page.getByText('This page is missing'), node.path).toHaveCount(0);
      if (!node.built) {
        await expect(page.getByText(`Planned in ${node.task}`), node.path).toBeVisible();
      }
    }
  });
});
