/**
 * P93b's acceptance, end to end: the Quotes console as its owner uses it, as a
 * Customer Service member works it, and as a Marketing member is refused it
 * (TASK-093 · "Playwright smoke per module with role checks";
 * `permission.inbox.manage` vs a member without it).
 *
 * ## The lead is a real one
 *
 * The owner switches quote requests on **through the console's own form**; a
 * consumer then writes and sends a project **through the consumer's own
 * routes** (`sendProject`), so the lead the console reads is the one
 * `planLeadDistribution` delivered with its thread — and the delivery itself
 * proves the settings were stored, since a listing that is not accepting
 * refuses it `not_accepting`. Every step is then asserted **in the row the API
 * stores** (`serviceLeadRow`), not only in the text the page shows (P83d).
 *
 * Nothing is planted by SQL except what a fresh database gives nobody — the
 * listing's owner, the `business` audience, the `raq` cell and the `services`
 * flag — and all of it is restored.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Cookie, type Page } from '@playwright/test';

import { sessionCookies, useSession } from './support/dashboard';
import {
  allowQuotes,
  apiAs,
  apiIsUp,
  cleanUp,
  cleanUpQuotes,
  databaseIsLocal,
  grantBusinessRole,
  restoreQuotes,
  seedAccount,
  seedCategory,
  seedUnclaimedBusiness,
  sendProject,
  serviceLeadRow,
  STACK_REQUIRED,
  type Account,
  type QuotesRestore,
} from './support/fixtures';

const PREFIX = 'p93quotes';

interface Fixtures {
  readonly owner: Account;
  readonly service: Account;
  readonly marketing: Account;
  readonly consumer: Account;
  readonly businessId: string;
  readonly categoryId: string;
  readonly restore: QuotesRestore;
}

let fixtures: Fixtures | undefined;
const cookies = new Map<string, readonly Cookie[]>();

test.beforeAll(async ({ browser }) => {
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;
  await cleanUp(PREFIX);

  const unique = Date.now().toString(36);
  const [owner, service, marketing, consumer, category] = await Promise.all([
    seedAccount(`${PREFIX}own`),
    seedAccount(`${PREFIX}cs`),
    seedAccount(`${PREFIX}mkt`),
    seedAccount(`${PREFIX}buyer`),
    seedCategory(`${PREFIX}-cat-${unique}`),
  ]);
  const business = await seedUnclaimedBusiness({
    name: `${PREFIX} Painters ${unique}`,
    slug: `${PREFIX}-painters-${unique}`,
    categoryId: category.id,
  });

  for (const [account, role] of [
    [owner, 'business.owner'],
    [service, 'business.customer_service'],
    [marketing, 'business.marketing'],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- three grants, in order.
    await grantBusinessRole({ userId: account.userId, businessId: business.id, role });
  }

  // Before the first sign-in, so the owner's principal carries the audience.
  const restore = await allowQuotes({ businessId: business.id, ownerUserId: owner.userId });

  for (const account of [owner, service, marketing]) {
    // One sign-in per account: the auth bucket is twenty a minute (P83d).
    // oxlint-disable-next-line no-await-in-loop -- sequential, for the throttle.
    cookies.set(account.email, await sessionCookies(browser, account));
  }

  fixtures = {
    owner,
    service,
    marketing,
    consumer,
    businessId: business.id,
    categoryId: category.id,
    restore,
  };
});

test.afterAll(async () => {
  if (fixtures === undefined) return;
  await restoreQuotes(fixtures.restore, fixtures.owner.userId);
  await cleanUpQuotes(fixtures.businessId, [fixtures.consumer.userId]);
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

/** The lead a project became, found in the list — which marks nothing viewed. */
async function leadIdFor(account: Account, businessId: string, title: string): Promise<string> {
  const response = await apiAs(account, `/businesses/${businessId}/services/leads?limit=100`);
  expect(response.status).toBe(200);
  const { items } = (await response.json()) as {
    items: { id: string; project: { title: string } }[];
  };
  const lead = items.find((item) => item.project.title === title);
  if (lead === undefined) throw new Error(`No lead for ${title}`);
  return lead.id;
}

test('the owner switches quote requests on, then opens and quotes a lead', async ({ page }) => {
  test.setTimeout(180_000);
  const { owner, consumer, businessId, categoryId } = need();
  await as(page, owner);

  // A listing that never saved settings takes nothing, and says so.
  await page.goto(`/b/${businessId}/quotes/settings`);
  await expect(visible(page, 'quotes-never-saved')).toBeVisible();
  const accepting = visible(page, 'quotes-accepting');
  await accepting.click();
  await expect(accepting).toHaveAttribute('aria-checked', 'true');
  await visible(page, 'quotes-settings-save').click();
  await page.waitForURL('**/quotes/settings?done=settings', { timeout: 60_000 });
  await expect(visible(page, 'quotes-never-saved')).toHaveCount(0);

  // The consumer's send is the proof the switch was stored: otherwise `not_accepting`.
  await sendProject(consumer, { categoryId, businessId, title: 'Repaint two rooms' });
  const leadId = await leadIdFor(owner, businessId, 'Repaint two rooms');
  expect((await serviceLeadRow(owner, businessId, leadId)).status).toBe('new');

  await page.goto(`/b/${businessId}/quotes`);
  await expect(visible(page, `lead-status-${leadId}`)).toHaveAttribute('data-status', 'new');
  await visible(page, `lead-link-${leadId}`).click();
  await page.waitForURL(`**/quotes/${leadId}`);
  // Opening it is the API's "viewed".
  await expect(visible(page, 'lead-status')).toHaveAttribute('data-status', 'viewed');
  expect((await serviceLeadRow(owner, businessId, leadId)).status).toBe('viewed');
  await expect(visible(page, 'lead-thread')).toBeVisible();

  // A range whose top is below its bottom is refused on its box, and keeps the words.
  const form = visible(page, 'quote-form');
  await form.getByTestId('quote-price-type').selectOption('range');
  await form.getByTestId('quote-amount').fill('300');
  await form.getByTestId('quote-max-amount').fill('200');
  await form.getByTestId('quote-currency').fill('GBP');
  await form.getByTestId('quote-message').fill('Happy to start next week.');
  await expect(form.getByTestId('quote-message')).toHaveValue('Happy to start next week.');
  await form.getByTestId('quote-send').click();
  await expect(form.getByText('The maximum may not be below the minimum.')).toBeVisible();
  await expect(form.getByTestId('quote-message')).toHaveValue('Happy to start next week.');
  expect((await serviceLeadRow(owner, businessId, leadId)).quote).toBeNull();

  await form.getByTestId('quote-max-amount').fill('450');
  await expect(form.getByTestId('quote-max-amount')).toHaveValue('450');
  await form.getByTestId('quote-send').click();
  await page.waitForURL(`**/quotes/${leadId}?done=quoted`, { timeout: 60_000 });
  const quoted = await serviceLeadRow(owner, businessId, leadId);
  expect(quoted.status).toBe('quoted');
  expect(quoted.quote).toMatchObject({ priceType: 'range', amountMinor: 30_000, currency: 'GBP' });
  await expect(visible(page, 'lead-quote')).toContainText('£300.00');
  await expect(visible(page, 'lead-status')).toHaveAttribute('data-status', 'quoted');

  // `color-contrast` is P28's palette question, tracked separately — `a11y.spec.ts`'s rule.
  const axe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .disableRules(['color-contrast'])
    .analyze();
  expect(axe.violations).toEqual([]);
});

test('a Customer Service member works the leads: declines one with a reason', async ({ page }) => {
  test.setTimeout(120_000);
  const { service, owner, consumer, businessId, categoryId } = need();
  await sendProject(consumer, { categoryId, businessId, title: 'Fix a fence' });
  const leadId = await leadIdFor(owner, businessId, 'Fix a fence');

  await as(page, service);
  await page.goto(`/b/${businessId}`);
  await expect(page.getByRole('link', { name: 'Quotes', exact: true })).toBeVisible();

  await page.goto(`/b/${businessId}/quotes/${leadId}`);
  await visible(page, `lead-decline-reason-${leadId}`).fill('We do not do fencing.');
  await expect(visible(page, `lead-decline-reason-${leadId}`)).toHaveValue('We do not do fencing.');
  await visible(page, `lead-decline-${leadId}`).click();
  await page.waitForURL(`**/quotes/${leadId}?done=declined`, { timeout: 60_000 });
  expect(await serviceLeadRow(owner, businessId, leadId)).toMatchObject({
    status: 'declined',
    declineReason: 'We do not do fencing.',
  });
  // A settled lead offers nothing more.
  await expect(visible(page, `lead-decline-${leadId}`)).toHaveCount(0);
  await expect(visible(page, 'lead-no-quote')).toBeVisible();
});

test('a Marketing member is refused the section, and the API refuses it too', async ({ page }) => {
  const { marketing, businessId } = need();
  await as(page, marketing);

  await page.goto(`/b/${businessId}`);
  await expect(page.getByRole('link', { name: 'Quotes', exact: true })).toHaveCount(0);

  for (const path of ['quotes', 'quotes/settings', 'quotes/nearby']) {
    // oxlint-disable-next-line no-await-in-loop -- three pages, in order.
    await page.goto(`/b/${businessId}/${path}`);
    // oxlint-disable-next-line no-await-in-loop -- the assertion for that page.
    await expect(page.getByRole('heading', { level: 1 })).toContainText('permission.inbox.manage');
  }

  for (const path of ['leads', 'settings', 'metrics', 'appointments']) {
    // oxlint-disable-next-line no-await-in-loop -- four reads, in order.
    const forced = await apiAs(marketing, `/businesses/${businessId}/services/${path}`);
    expect(forced.status, path).toBe(403);
  }
  const pause = await apiAs(marketing, `/businesses/${businessId}/services/settings/pause`, {
    method: 'POST',
    body: {},
  });
  expect(pause.status).toBe(403);
});

test('the figures stay unmeasured, and Pause always stops', async ({ page }) => {
  test.setTimeout(120_000);
  const { owner, businessId } = need();
  await as(page, owner);

  // Two leads is below `minLeads`' default of three counted: a dash, never 0 %.
  await page.goto(`/b/${businessId}/quotes/performance`);
  await expect(visible(page, 'metric-rate')).toHaveText('—');
  await expect(visible(page, 'guarantee')).toHaveAttribute('data-status', 'unconfigured');

  await page.goto(`/b/${businessId}/quotes/settings`);
  await visible(page, 'quotes-pause').click();
  await page.waitForURL('**/quotes/settings?done=paused', { timeout: 60_000 });
  const settings = await apiAs(owner, `/businesses/${businessId}/services/settings`);
  expect(await settings.json()).toMatchObject({ acceptingLeads: false, nearbyJobs: false });
  await expect(visible(page, 'quotes-accepting')).toHaveAttribute('aria-checked', 'false');
  await expect(visible(page, 'quotes-pause')).toHaveCount(0);
});
