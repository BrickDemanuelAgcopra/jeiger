/* oxlint-disable no-await-in-loop -- each iteration drives the same browser tab, in order. */
/**
 * P101j's acceptance: §40 Advertising ▸ Enterprise Ads, ▸ Audiences and
 * ▸ Attribution as a Super Admin and the Read-only Auditor use them
 * (TASK-101j · "Playwright; a11y").
 *
 * The contract manager offers an organization a contract through its line
 * editor, changes the offer, and withdraws it with a note — each asserted in
 * the stored rows; the Audiences page shows an organization's rules by kind and
 * bounds and its creative waiting for review, which is approved and then
 * retired with a note (stored); Attribution reads the organization's tracking
 * number and its campaign's offline figures; the Auditor reads every page and
 * decides nothing. axe on each page (`color-contrast` tracked since P28).
 *
 * Planted by SQL only what another surface writes: the organization (P101e's
 * founding), and — after the offer is withdrawn — its running advertising (an
 * accepted contract, a campaign, a variant in review, an audience, a tracking
 * number), each obeying its CHECKs. `ads_creative_engine` is on for the run and
 * restored.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Cookie, type Page } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  apiIsUp,
  cleanUpAccounts,
  cleanUpOrganizations,
  databaseIsLocal,
  enableFlag,
  flagState,
  latestContractOf,
  plantEnterpriseAds,
  relaxInternalMfa,
  restoreFlagState,
  restoreInternalMfa,
  seedConsumer,
  seedOrganization,
  seedStaff,
  STACK_REQUIRED,
  variantRow,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 'p101jads';
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

let admin: StaffAccount | undefined;
let auditor: StaffAccount | undefined;
let founderId: string | undefined;
let organization: Awaited<ReturnType<typeof seedOrganization>> | undefined;
let planted: Awaited<ReturnType<typeof plantEnterpriseAds>> | undefined;
let adminSession: readonly Cookie[] = [];
let auditorSession: readonly Cookie[] = [];
let previousEngine: string | undefined;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;
  await relaxInternalMfa();
  await cleanUpOrganizations(PREFIX);
  await cleanUpAccounts(PREFIX);

  admin = await seedStaff({ prefix: `${PREFIX}-sa`, role: 'super_admin' });
  auditor = await seedStaff({ prefix: `${PREFIX}-ro`, role: 'readonly_auditor' });
  const founder = await seedConsumer(`${PREFIX}-founder`);
  founderId = founder.userId;
  organization = await seedOrganization({ prefix: PREFIX, ownerId: founder.userId });
  previousEngine = await flagState('ads_creative_engine');
  await enableFlag('ads_creative_engine');

  adminSession = await sessionCookies(browser, admin);
  auditorSession = await sessionCookies(browser, auditor);
});

test.afterAll(async () => {
  if (!(await databaseIsLocal())) return;
  if (previousEngine !== undefined) await restoreFlagState('ads_creative_engine', previousEngine);
  await cleanUpOrganizations(PREFIX);
  await cleanUpAccounts(PREFIX);
  await restoreInternalMfa();
});

async function axe(page: Page, what: string): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(TAGS)
    .disableRules(['color-contrast'])
    .analyze();
  expect(results.violations, `${what}: ${JSON.stringify(results.violations, null, 2)}`).toEqual([]);
}

/** Fill through `toPass`, reading the value back (WebKit can leave a controlled box empty). */
async function fillChecked(page: Page, label: string, value: string): Promise<void> {
  const field = page.getByLabel(label, { exact: true }).filter({ visible: true }).first();
  await expect(async () => {
    await field.fill(value);
    await expect(field).toHaveValue(value);
  }).toPass();
}

function nextMonth(): string {
  const now = new Date();
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return next.toISOString().slice(0, 7);
}

test('the contract manager offers a contract, changes the offer and withdraws it', async ({
  page,
}) => {
  test.skip(admin === undefined || organization === undefined, STACK_REQUIRED);
  await useSession(page, adminSession);

  await page.goto('/advertising');
  for (const node of ['Enterprise Ads', 'Audiences', 'Attribution']) {
    await expect(page.getByRole('link', { name: node, exact: true }).first()).toBeVisible();
  }

  await page.goto('/advertising/enterprise-ads');
  await expect(page.getByRole('heading', { name: 'Enterprise Ads', level: 1 })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Enterprise products' })).toContainText(
    'A placeholder',
  );
  await expect(page.getByTestId('flag-state-enterprise_ads')).toBeVisible();
  await axe(page, 'the contract list');

  await page.getByRole('link', { name: 'Offer a contract', exact: true }).click();
  await page.waitForURL(/\/advertising\/enterprise-ads\/new$/u);
  await page
    .getByLabel('Organization', { exact: true })
    .selectOption({ label: organization?.name ?? '' });
  await page.getByRole('button', { name: 'Choose', exact: true }).click();
  await page.waitForURL(/organizationId=/u);

  const form = page.getByRole('form', { name: 'Offer a contract' });
  await fillChecked(page, 'First month', nextMonth());
  const line = form.getByTestId('contract-line-1');
  await line.getByLabel('Product', { exact: true }).selectOption('showcase');
  await line.getByLabel('Pricing', { exact: true }).selectOption('cpc');
  await expect(async () => {
    await line.getByLabel('Price', { exact: true }).fill('0.45');
    await expect(line.getByLabel('Price', { exact: true })).toHaveValue('0.45');
    await line.getByLabel('Daily cap', { exact: true }).fill('50.00');
    await expect(line.getByLabel('Daily cap', { exact: true })).toHaveValue('50.00');
  }).toPass();
  await axe(page, 'the offer form');
  await form.getByTestId('contract-save').click();

  await expect(page.getByTestId('enterprise-ads-done')).toHaveAttribute('data-outcome', 'offered', {
    timeout: 30_000,
  });
  const offered = await latestContractOf(organization?.id ?? '');
  expect(offered).toMatchObject({
    status: 'offered',
    lines: [{ product: 'showcase', pricing: 'cpc', priceMinor: 45, capMinor: 5000 }],
  });
  await axe(page, 'the contract');

  // Change the offer: a note to the organization.
  const change = page.getByRole('form', { name: 'Change the offer' });
  await expect(async () => {
    await change.getByLabel('Note to the organization', { exact: true }).fill('Autumn launch');
    await expect(change.getByLabel('Note to the organization', { exact: true })).toHaveValue(
      'Autumn launch',
    );
  }).toPass();
  await change.getByTestId('contract-save').click();
  await expect(page.getByTestId('enterprise-ads-done')).toHaveAttribute('data-outcome', 'saved', {
    timeout: 30_000,
  });
  expect((await latestContractOf(organization?.id ?? ''))?.note).toBe('Autumn launch');

  // Withdraw it, with a reason.
  const end = page.getByRole('form', { name: 'End this contract' });
  await expect(async () => {
    await end.getByLabel('Why, for the organization', { exact: true }).fill('Terms revised');
    await expect(end.getByLabel('Why, for the organization', { exact: true })).toHaveValue(
      'Terms revised',
    );
  }).toPass();
  await end.getByTestId('contract-end').click();
  await expect(page.getByTestId('enterprise-ads-done')).toHaveAttribute('data-outcome', 'ended', {
    timeout: 30_000,
  });
  await expect(page.getByTestId('contract-status')).toHaveAttribute('data-status', 'ended');
  expect(await latestContractOf(organization?.id ?? '')).toMatchObject({
    status: 'ended',
    endNote: 'Terms revised',
  });
});

test('the audience rules read by kind and bounds, and a variant is approved then retired', async ({
  page,
}) => {
  test.skip(
    admin === undefined || organization === undefined || founderId === undefined,
    STACK_REQUIRED,
  );
  planted = await plantEnterpriseAds({
    organizationId: organization?.id ?? '',
    businessId: organization?.shops[0]?.id ?? '',
    ownerId: founderId ?? '',
    name: PREFIX,
  });
  await useSession(page, adminSession);
  await page.goto('/advertising/audiences');
  await expect(page.getByRole('heading', { name: 'Audiences', level: 1 })).toBeVisible();
  const rules = page.getByTestId(`audience-rules-${planted.audienceId}`);
  await expect(rules).toContainText('clicked the organization’s ads in the last 7 days');
  await expect(rules).toContainText('Diners at 1 named location in the last 90 days');
  await expect(rules).not.toContainText(organization?.shops[0]?.id ?? '#');
  await expect(page.getByRole('heading', { name: 'ads.audiences', exact: true })).toBeVisible();
  await axe(page, 'the audiences');

  await page.getByTestId(`creative-link-${planted.variantId}`).click();
  await page.waitForURL(new RegExp(`/creatives/${planted.variantId}$`, 'u'));
  await expect(page.getByTestId('creative-status')).toHaveAttribute('data-status', 'in_review');
  await axe(page, 'the variant');
  await page.getByTestId('creative-approve').click();
  await expect(page.getByTestId('enterprise-ads-done')).toHaveAttribute('data-outcome', 'decided', {
    timeout: 30_000,
  });
  expect((await variantRow(planted.variantId))?.status).toBe('approved');

  // Retiring needs a reason.
  await expect(async () => {
    await page.getByLabel('Note to the organization', { exact: true }).fill('Out of season');
    await expect(page.getByLabel('Note to the organization', { exact: true })).toHaveValue(
      'Out of season',
    );
  }).toPass();
  await page.getByTestId('creative-retire').click();
  await expect(page.getByTestId('creative-status')).toHaveAttribute('data-status', 'retired', {
    timeout: 30_000,
  });
  expect(await variantRow(planted.variantId)).toMatchObject({
    status: 'retired',
    reviewNote: 'Out of season',
  });
});

test('Attribution reads the organization’s tracking number and its campaign’s figures', async ({
  page,
}) => {
  test.skip(admin === undefined || planted === undefined, STACK_REQUIRED);
  await useSession(page, adminSession);
  await page.goto('/advertising/attribution');
  await page
    .getByLabel('Organization', { exact: true })
    .selectOption({ label: organization?.name ?? '' });
  await page.getByRole('button', { name: 'Show', exact: true }).click();
  await page.waitForURL(/organizationId=/u);

  const numbers = page.getByRole('table', { name: 'Tracking numbers' });
  await expect(numbers.getByRole('row').filter({ hasText: planted?.number ?? '#' })).toContainText(
    organization?.shops[0]?.name ?? '#',
  );
  await expect(
    page.getByRole('heading', { name: 'ads.offline_attribution', exact: true }),
  ).toBeVisible();
  await axe(page, 'attribution');

  await page.getByTestId(`attribution-link-${planted?.campaignId ?? ''}`).click();
  await page.waitForURL(new RegExp(`/advertising/attribution/${planted?.campaignId ?? ''}`, 'u'));
  await expect(page.getByTestId('attribution-totals')).toContainText('Calls');
  await axe(page, 'a campaign’s attribution');
});

test('the Read-only Auditor reads every page and decides nothing', async ({ page }) => {
  test.skip(auditor === undefined || planted === undefined, STACK_REQUIRED);
  await useSession(page, auditorSession);

  await page.goto('/advertising/enterprise-ads');
  await expect(page.getByRole('heading', { name: 'Enterprise Ads', level: 1 })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Offer a contract', exact: true })).toHaveCount(0);

  await page.goto(`/advertising/enterprise-ads/${planted?.contractId ?? ''}`);
  await expect(page.getByTestId('contract-status')).toHaveAttribute('data-status', 'active');
  await expect(page.getByText('Deciding needs', { exact: false })).toBeVisible();
  await expect(page.getByRole('form', { name: 'End this contract' })).toHaveCount(0);

  await page.goto(`/advertising/audiences/creatives/${planted?.variantId ?? ''}`);
  await expect(page.getByText('Deciding needs', { exact: false })).toBeVisible();
  await page.goto('/advertising/attribution');
  await expect(page.getByRole('heading', { name: 'Attribution', level: 1 })).toBeVisible();
});
