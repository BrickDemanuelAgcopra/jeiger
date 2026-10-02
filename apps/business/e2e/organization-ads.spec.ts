/* oxlint-disable no-await-in-loop -- each iteration drives the same browser tab, in order. */
/**
 * P101i's acceptance, end to end: an organization's advertising as its
 * founder uses it, with `enterprise_ads` and the `enterprise.ads` cell revoked
 * and then granted (TASK-101i · "Vitest + Playwright … granted and revoked;
 * axe").
 *
 * Drafting a campaign is refused at the flag, then at the plan, then because
 * no contract is accepted yet; the offered contract is refused at `no_billing`
 * without a saved card, then accepted (stored `active`, the founder its billing
 * member); a brand Showcase is drafted, submitted and cancelled — each move
 * read back from the API as the founder (P83d); a failed invoice is listed
 * with its Pay control.
 *
 * Planted by SQL only what a fresh database gives nobody — two published
 * listings the founder owns, the `business` audience (q543), the plan cells,
 * the flags, a saved card — and the two rows another surface writes: the
 * offered contract (an administrator's, TASK-101j) and a failed invoice (the
 * net-terms charge's). The organization's ads are ended, cancelled or removed
 * afterwards.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Cookie, type Page } from '@playwright/test';

import { sessionCookies, useSession } from './support/dashboard';
import {
  apiAs,
  apiIsUp,
  cleanUp,
  cleanUpOrganizations,
  databaseIsLocal,
  defaultPlanCell,
  grantBusinessRole,
  plantFailedAdInvoice,
  plantOfferedContract,
  plantSavedCard,
  promoteToBusiness,
  removeSavedCards,
  seedAccount,
  seedCategory,
  seedUnclaimedBusiness,
  setDefaultPlanCell,
  setFlagState,
  STACK_REQUIRED,
  type Account,
} from './support/fixtures';

const PREFIX = 'p101iads';
const UNIQUE = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const ORGANIZATION_NAME = `${PREFIX} Roasters ${UNIQUE}`;
const FLAGS = ['enterprise_organizations', 'enterprise_ads'] as const;
const CELLS = ['enterprise.organizations', 'enterprise.ads'] as const;

interface Fixtures {
  readonly founder: Account;
  readonly organizationId: string;
  readonly contractId: string;
}

let fixtures: Fixtures | undefined;
let founderCookies: readonly Cookie[] = [];
const previousFlags = new Map<string, string>();
const previousCells = new Map<string, unknown>();
let campaignId: string | undefined;

test.describe.configure({ mode: 'serial' });

async function readAs<T>(account: Account, path: string): Promise<T> {
  const response = await apiAs(account, path);
  expect(response.ok, `${path} → ${String(response.status)}`).toBe(true);
  return (await response.json()) as T;
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;
  await cleanUpOrganizations(PREFIX);
  await cleanUp(PREFIX);

  const [founder, category] = await Promise.all([
    seedAccount(`${PREFIX}own`),
    seedCategory(`${PREFIX}-cat-${UNIQUE}`),
  ]);
  const shops: string[] = [];
  for (const label of ['Soho', 'Leeds']) {
    const business = await seedUnclaimedBusiness({
      name: `${PREFIX} ${label} ${UNIQUE}`,
      slug: `${PREFIX}-${label.toLowerCase()}-${UNIQUE}`,
      categoryId: category.id,
    });
    await grantBusinessRole({
      userId: founder.userId,
      businessId: business.id,
      role: 'business.owner',
    });
    shops.push(business.id);
  }
  await promoteToBusiness(founder.userId);
  await removeSavedCards(founder.userId);

  for (const key of FLAGS) previousFlags.set(key, await setFlagState(key, 'disabled'));
  for (const key of CELLS) {
    previousCells.set(key, await defaultPlanCell(key));
    await setDefaultPlanCell(key, null, [founder.userId]);
  }

  await setFlagState('enterprise_organizations', 'enabled');
  await setDefaultPlanCell('enterprise.organizations', true, [founder.userId]);
  const created = await apiAs(founder, '/organizations', {
    method: 'POST',
    body: { name: ORGANIZATION_NAME },
  });
  expect(created.ok).toBe(true);
  const organizationId = ((await created.json()) as { id: string }).id;
  for (const [index, businessId] of shops.entries()) {
    const added = await apiAs(founder, `/organizations/${organizationId}/locations`, {
      method: 'POST',
      body: { businessId, storeCode: `RST-0${String(index + 1)}` },
    });
    expect(added.ok).toBe(true);
  }
  const contract = await plantOfferedContract(organizationId);

  founderCookies = await sessionCookies(browser, founder);
  fixtures = { founder, organizationId, contractId: contract.id };
});

test.afterAll(async () => {
  if (fixtures === undefined) return;
  for (const [key, state] of previousFlags) {
    await setFlagState(key, state === 'enabled' ? 'enabled' : 'disabled');
  }
  for (const [key, value] of previousCells) {
    await setDefaultPlanCell(key, value, [fixtures.founder.userId]);
  }
  await removeSavedCards(fixtures.founder.userId);
  await cleanUpOrganizations(PREFIX);
  await cleanUp(PREFIX);
});

function need(): Fixtures {
  test.skip(fixtures === undefined, STACK_REQUIRED);
  return fixtures as Fixtures;
}

async function asFounder(page: Page): Promise<void> {
  await useSession(page, founderCookies);
}

async function axe(page: Page): Promise<void> {
  // `color-contrast` is the palette's, tracked separately since P28 (`a11y.spec.ts`).
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .disableRules(['color-contrast'])
    .analyze();
  expect(results.violations.map((violation) => `${violation.id}: ${violation.help}`)).toEqual([]);
}

const visible = (page: Page, testId: string) => page.getByTestId(testId).filter({ visible: true });

test('drafting is refused at the flag, then the plan, then for want of an accepted contract', async ({
  page,
}) => {
  const { founder, organizationId } = need();
  await asFounder(page);

  await page.goto(`/o/${organizationId}`);
  await expect(
    page
      .getByRole('navigation', { name: 'Organization' })
      .getByRole('link', { name: 'Advertising', exact: true }),
  ).toBeVisible();

  await page.goto(`/o/${organizationId}/ads`);
  await expect(page.getByText('No campaigns yet.')).toBeVisible();
  await axe(page);

  await page.goto(`/o/${organizationId}/ads/new`);
  await expect(visible(page, 'organization-ads-step')).toHaveAttribute('data-step', 'flag');

  await setFlagState('enterprise_ads', 'enabled');
  await page.reload();
  await expect(visible(page, 'organization-ads-step')).toHaveAttribute('data-step', 'plan');

  await setDefaultPlanCell('enterprise.ads', true, [founder.userId]);
  await page.reload();
  await expect(visible(page, 'campaign-no-contract')).toContainText('no accepted contract');
  await axe(page);
});

test('the offered contract is refused without a saved card, then accepted', async ({ page }) => {
  const { founder, organizationId, contractId } = need();
  await asFounder(page);
  await page.goto(`/o/${organizationId}/ads/contracts`);

  const contract = visible(page, `contract-${contractId}`);
  await expect(contract).toContainText('Per click');
  await expect(contract).toContainText('Flat monthly fee');
  await expect(contract).toContainText('Every active location');
  await expect(visible(page, `contract-status-${contractId}`)).toHaveAttribute(
    'data-status',
    'offered',
  );
  await expect(visible(page, 'contract-card')).toContainText('no saved card');
  await axe(page);

  await visible(page, `contract-accept-${contractId}`).click();
  await expect(page.getByRole('alert').filter({ hasText: /card/u }).first()).toBeVisible();
  const before = await readAs<{ items: { id: string; status: string }[] }>(
    founder,
    `/organizations/${organizationId}/ads/contracts`,
  );
  expect(before.items.find((item) => item.id === contractId)?.status).toBe('offered');

  await plantSavedCard(founder.userId);
  await page.reload();
  await expect(visible(page, 'contract-card')).toContainText('You have a saved card');
  await visible(page, `contract-accept-${contractId}`).click();
  await expect(visible(page, 'ads-done')).toHaveAttribute('data-outcome', 'accepted');
  await expect(visible(page, `contract-status-${contractId}`)).toHaveAttribute(
    'data-status',
    'active',
  );

  const after = await readAs<{
    items: { id: string; status: string; billingUserId: string | null }[];
  }>(founder, `/organizations/${organizationId}/ads/contracts`);
  expect(after.items.find((item) => item.id === contractId)).toMatchObject({
    status: 'active',
    billingUserId: founder.userId,
  });
});

test('a brand Showcase is drafted, submitted and cancelled, each move stored', async ({ page }) => {
  const { founder, organizationId } = need();
  await asFounder(page);
  await page.goto(`/o/${organizationId}/ads/new`);

  const form = visible(page, 'organization-campaign-form');
  await expect(form).toBeVisible();
  // The contract sells a Showcase and a Spotlight; a Showcase promotes the brand or one location.
  await expect(form.getByTestId('campaign-product-spotlight')).toBeVisible();
  await form.getByTestId('campaign-product-showcase').check();
  await form.getByTestId('campaign-subject-organization').check();
  await expect(async () => {
    await form.getByTestId('campaign-name').fill('Autumn brand');
    await expect(form.getByTestId('campaign-name')).toHaveValue('Autumn brand');
    await form.getByTestId('campaign-headline').fill('Roasted this morning');
    await expect(form.getByTestId('campaign-headline')).toHaveValue('Roasted this morning');
  }).toPass();
  await axe(page);
  await form.getByTestId('campaign-save').click();

  await page.waitForURL(new RegExp(`/o/${organizationId}/ads/[0-9a-f-]{36}\\?done=saved$`, 'u'));
  campaignId = new URL(page.url()).pathname.split('/').at(-1);
  await expect(visible(page, 'campaign-status')).toHaveAttribute('data-status', 'draft');
  await expect(visible(page, 'campaign-subject-name')).toContainText('The brand');

  const stored = await readAs<{
    name: string;
    enterpriseProduct: string;
    subject: { type: string; id: string };
  }>(founder, `/organizations/${organizationId}/ads/campaigns/${campaignId ?? ''}`);
  expect(stored).toMatchObject({
    name: 'Autumn brand',
    enterpriseProduct: 'showcase',
    subject: { type: 'organization', id: organizationId },
  });
  await axe(page);

  await visible(page, `campaign-submit-${campaignId ?? ''}`).click();
  await expect(visible(page, 'ads-done')).toHaveAttribute('data-outcome', 'submitted');
  const submitted = await readAs<{ status: string }>(
    founder,
    `/organizations/${organizationId}/ads/campaigns/${campaignId ?? ''}`,
  );
  expect(['in_review', 'active']).toContain(submitted.status);

  await visible(page, `campaign-cancel-${campaignId ?? ''}`).click();
  await expect(visible(page, 'ads-done')).toHaveAttribute('data-outcome', 'cancelled');
  const cancelled = await readAs<{ status: string }>(
    founder,
    `/organizations/${organizationId}/ads/campaigns/${campaignId ?? ''}`,
  );
  expect(cancelled.status).toBe('cancelled');

  await page.goto(`/o/${organizationId}/ads`);
  await expect(visible(page, `campaign-link-${campaignId ?? ''}`)).toHaveText('Autumn brand');
});

test('a failed invoice is listed with its Pay control', async ({ page }) => {
  const { organizationId, contractId } = need();
  const invoice = await plantFailedAdInvoice(organizationId, contractId);
  await asFounder(page);
  await page.goto(`/o/${organizationId}/ads/invoices`);
  await expect(visible(page, `invoice-status-${invoice.id}`)).toHaveAttribute(
    'data-status',
    'failed',
  );
  await expect(visible(page, `invoice-pay-${invoice.id}`)).toBeVisible();
  await axe(page);
});
