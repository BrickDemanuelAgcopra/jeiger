/* oxlint-disable no-await-in-loop -- each iteration drives the same browser tab, in order. */
/**
 * P101l's acceptance, end to end: an organization's audiences and creative
 * variants as its founder uses them, and the co-brand partner's queue as the
 * partner listing's owner uses it, with `ads_audiences`, `ads_creative_engine`
 * and the `enterprise.ads` cell revoked and then granted (TASK-101l · "Vitest +
 * Playwright … granted and revoked; axe").
 *
 * The builder is refused at the flag, then the plan, then saves an audience
 * (stored), changes it and deletes it; on a running campaign a standard variant
 * is drafted and submitted to review, a co-branded one names a partner by its
 * address and goes to the partner, and a dynamic one fills for each location;
 * the partner approves it (stored `in_review`) and then withdraws consent
 * (stored `retired`). Each write read back from the API (P83d).
 *
 * Planted by SQL only what a fresh database gives nobody — the listings, the
 * `business` audience (q543), the plan cells, the flags — and the running
 * campaign under its accepted contract (review is the Super Admin's).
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
  plantRunningCampaign,
  promoteToBusiness,
  seedAccount,
  seedCategory,
  seedUnclaimedBusiness,
  setDefaultPlanCell,
  setFlagState,
  STACK_REQUIRED,
  type Account,
} from './support/fixtures';

const PREFIX = 'p101laud';
const UNIQUE = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const ORGANIZATION_NAME = `${PREFIX} Grocers ${UNIQUE}`;
const FLAGS = [
  'enterprise_organizations',
  'enterprise_ads',
  'ads_audiences',
  'ads_creative_engine',
] as const;
const CELLS = ['enterprise.organizations', 'enterprise.ads'] as const;

interface Fixtures {
  readonly founder: Account;
  readonly partner: Account;
  readonly organizationId: string;
  readonly campaignId: string;
  readonly shop: { readonly id: string; readonly name: string };
  readonly partnerListing: { readonly id: string; readonly slug: string; readonly name: string };
}

let fixtures: Fixtures | undefined;
let founderCookies: readonly Cookie[] = [];
let partnerCookies: readonly Cookie[] = [];
const previousFlags = new Map<string, string>();
const previousCells = new Map<string, unknown>();
let coBrandedId: string | undefined;

test.describe.configure({ mode: 'serial' });

interface VariantRow {
  readonly id: string;
  readonly kind: string;
  readonly status: string;
  readonly headline: string;
  readonly previews: readonly { readonly businessId: string; readonly headline: string | null }[];
}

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

  const [founder, partner, category] = await Promise.all([
    seedAccount(`${PREFIX}own`),
    seedAccount(`${PREFIX}ptn`),
    seedCategory(`${PREFIX}-cat-${UNIQUE}`),
  ]);
  const shopName = `${PREFIX} Soho ${UNIQUE}`;
  const shop = await seedUnclaimedBusiness({
    name: shopName,
    slug: `${PREFIX}-soho-${UNIQUE}`,
    categoryId: category.id,
  });
  await grantBusinessRole({ userId: founder.userId, businessId: shop.id, role: 'business.owner' });
  const partnerSlug = `${PREFIX}-corner-${UNIQUE}`;
  const partnerName = `${PREFIX} Corner Café ${UNIQUE}`;
  const listing = await seedUnclaimedBusiness({
    name: partnerName,
    slug: partnerSlug,
    categoryId: category.id,
  });
  await grantBusinessRole({
    userId: partner.userId,
    businessId: listing.id,
    role: 'business.owner',
  });
  await promoteToBusiness(founder.userId);
  await promoteToBusiness(partner.userId);

  for (const key of FLAGS) previousFlags.set(key, await setFlagState(key, 'disabled'));
  for (const key of CELLS) {
    previousCells.set(key, await defaultPlanCell(key));
    await setDefaultPlanCell(key, null, [founder.userId]);
  }
  await setFlagState('enterprise_organizations', 'enabled');
  await setFlagState('enterprise_ads', 'enabled');
  await setDefaultPlanCell('enterprise.organizations', true, [founder.userId]);
  const created = await apiAs(founder, '/organizations', {
    method: 'POST',
    body: { name: ORGANIZATION_NAME },
  });
  expect(created.ok).toBe(true);
  const organizationId = ((await created.json()) as { id: string }).id;
  const added = await apiAs(founder, `/organizations/${organizationId}/locations`, {
    method: 'POST',
    body: { businessId: shop.id, storeCode: 'GRC-01' },
  });
  expect(added.ok).toBe(true);
  const running = await plantRunningCampaign({
    organizationId,
    ownerId: founder.userId,
    name: `${PREFIX} brand ${UNIQUE}`,
  });

  founderCookies = await sessionCookies(browser, founder);
  partnerCookies = await sessionCookies(browser, partner);
  fixtures = {
    founder,
    partner,
    organizationId,
    campaignId: running.campaignId,
    shop: { id: shop.id, name: shopName },
    partnerListing: { id: listing.id, slug: partnerSlug, name: partnerName },
  };
});

test.afterAll(async () => {
  if (fixtures === undefined) return;
  for (const [key, state] of previousFlags) {
    await setFlagState(key, state === 'enabled' ? 'enabled' : 'disabled');
  }
  for (const [key, value] of previousCells) {
    await setDefaultPlanCell(key, value, [fixtures.founder.userId]);
  }
  await cleanUpOrganizations(PREFIX);
  await cleanUp(PREFIX);
});

function need(): Fixtures {
  test.skip(fixtures === undefined, STACK_REQUIRED);
  return fixtures as Fixtures;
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

/**
 * Type into a box key by key. The builders' boxes are controlled, and WebKit can
 * set a controlled input's value through `fill()` without React's onChange
 * seeing it — the next re-render then empties the box (it did, at P101l).
 */
async function fill(page: Page, testId: string, value: string): Promise<void> {
  const field = visible(page, testId);
  await expect(async () => {
    await field.fill('');
    await field.pressSequentially(value);
    await expect(field).toHaveValue(value);
  }).toPass();
}

test('an audience is refused at the flag, then the plan, then saved, changed and deleted', async ({
  page,
}) => {
  const { founder, organizationId, shop } = need();
  await useSession(page, founderCookies);
  await page.goto(`/o/${organizationId}/ads/audiences`);
  await expect(page.getByText('No audiences yet.')).toBeVisible();
  await expect(visible(page, 'organization-ads-step')).toHaveAttribute('data-step', 'flag');
  await axe(page);

  await setFlagState('ads_audiences', 'enabled');
  await page.reload();
  await expect(visible(page, 'organization-ads-step')).toHaveAttribute('data-step', 'plan');

  await setDefaultPlanCell('enterprise.ads', true, [founder.userId]);
  await page.reload();
  await visible(page, 'audience-rule-diners-on').check();
  await fill(page, 'audience-rule-diners-days', '90');
  await visible(page, 'audience-rule-diners')
    .getByLabel(/GRC-01/u)
    .check();
  // The name last: a later re-render can no longer reset what WebKit typed.
  await fill(page, 'audience-name', 'Regulars');
  await axe(page);
  await visible(page, 'audience-save').click();
  await expect(visible(page, 'ads-done')).toHaveAttribute('data-outcome', 'audience_saved');

  const saved = await readAs<{ items: { id: string; name: string; rules: unknown[] }[] }>(
    founder,
    `/organizations/${organizationId}/ads/audiences`,
  );
  expect(saved.items).toHaveLength(1);
  expect(saved.items[0]).toMatchObject({
    name: 'Regulars',
    rules: [{ kind: 'diners', withinDays: 90, locationIds: [shop.id] }],
  });
  const audienceId = saved.items[0]?.id ?? '';
  await expect(visible(page, `audience-summary-${audienceId}`)).toContainText(
    'in the last 90 days',
  );

  await visible(page, `audience-link-${audienceId}`).click();
  await page.waitForURL(new RegExp(`/ads/audiences/${audienceId}$`, 'u'));
  await fill(page, 'audience-name', 'Regular diners');
  await visible(page, 'audience-save').click();
  await expect(visible(page, 'ads-done')).toHaveAttribute('data-outcome', 'audience_saved');
  expect(
    (
      await readAs<{ name: string }>(
        founder,
        `/organizations/${organizationId}/ads/audiences/${audienceId}`,
      )
    ).name,
  ).toBe('Regular diners');

  await page.goto(`/o/${organizationId}/ads/audiences/${audienceId}`);
  await visible(page, 'audience-delete').click();
  await expect(visible(page, 'ads-done')).toHaveAttribute('data-outcome', 'audience_deleted');
  expect(
    (await readAs<{ items: unknown[] }>(founder, `/organizations/${organizationId}/ads/audiences`))
      .items,
  ).toEqual([]);
});

test('standard, co-branded and dynamic variants are drafted, and go where the table says', async ({
  page,
}) => {
  const { founder, organizationId, campaignId, shop, partnerListing } = need();
  await useSession(page, founderCookies);
  await page.goto(`/o/${organizationId}/ads/${campaignId}`);
  await expect(page.getByText('No variants yet.')).toBeVisible();
  await expect(visible(page, 'organization-ads-step').first()).toHaveAttribute('data-step', 'flag');

  await setFlagState('ads_creative_engine', 'enabled');
  await page.reload();
  const creatives = `/organizations/${organizationId}/ads/campaigns/${campaignId}/creatives`;

  // Standard: drafted, then submitted straight to review.
  await visible(page, 'variant-kind-standard').check();
  await fill(page, 'variant-headline', 'Fresh every morning');
  await axe(page);
  await visible(page, 'variant-save').click();
  await page.waitForURL(/\/creatives\/[0-9a-f-]{36}\?done=variant_saved$/u);
  await expect(visible(page, 'variant-status')).toHaveAttribute('data-status', 'draft');
  await axe(page);
  await visible(page, 'variant-submit').click();
  await expect(visible(page, 'ads-done')).toHaveAttribute('data-outcome', 'variant_submitted');
  let rows = await readAs<{ items: VariantRow[] }>(founder, creatives);
  expect(rows.items.find((row) => row.headline === 'Fresh every morning')?.status).toBe(
    'in_review',
  );

  // Co-branded: names its partner by address, then waits for the partner.
  await page.goto(`/o/${organizationId}/ads/${campaignId}`);
  await visible(page, 'variant-kind-co_branded').check();
  await fill(page, 'variant-partner', `/b/${partnerListing.slug}`);
  await fill(page, 'variant-headline', 'Better together');
  await visible(page, 'variant-save').click();
  await page.waitForURL(/\/creatives\/[0-9a-f-]{36}\?done=variant_saved$/u);
  await expect(visible(page, 'variant-partner-name')).toContainText(partnerListing.name);
  await visible(page, 'variant-submit').click();
  await expect(visible(page, 'variant-status')).toHaveAttribute('data-status', 'awaiting_partner');
  rows = await readAs<{ items: VariantRow[] }>(founder, creatives);
  coBrandedId = rows.items.find((row) => row.kind === 'co_branded')?.id;
  expect(rows.items.find((row) => row.kind === 'co_branded')?.status).toBe('awaiting_partner');

  // Dynamic: a template filled for each location.
  await page.goto(`/o/${organizationId}/ads/${campaignId}`);
  await visible(page, 'variant-kind-dynamic').check();
  await expect(visible(page, 'variant-tokens')).toContainText('{{location.name}}');
  await fill(page, 'variant-headline', 'Fresh at {{location.name}}');
  await visible(page, 'variant-save').click();
  await page.waitForURL(/\/creatives\/[0-9a-f-]{36}\?done=variant_saved$/u);
  await expect(page.getByRole('table', { name: 'How it fills' })).toContainText(
    `Fresh at ${shop.name}`,
  );
  await axe(page);
});

test('the partner approves the co-branded variant, then withdraws consent', async ({ page }) => {
  const { founder, organizationId, campaignId, partnerListing } = need();
  test.skip(
    coBrandedId === undefined,
    'The co-branded variant was not drafted by the test before.',
  );
  await useSession(page, partnerCookies);
  await page.goto(`/b/${partnerListing.id}/ads/co-branding`);
  await expect(visible(page, `co-brand-${coBrandedId ?? ''}`)).toContainText('Better together');
  // q1012: the partner is told which brand is asking.
  await expect(visible(page, `co-brand-asker-${coBrandedId ?? ''}`)).toHaveText(
    `Asked by ${ORGANIZATION_NAME}`,
  );
  await axe(page);

  await visible(page, `co-brand-approve-${coBrandedId ?? ''}`).click();
  await expect(visible(page, 'ads-done')).toHaveAttribute('data-outcome', 'co_brand_approved');
  const creatives = `/organizations/${organizationId}/ads/campaigns/${campaignId}/creatives`;
  let rows = await readAs<{ items: VariantRow[] }>(founder, creatives);
  expect(rows.items.find((row) => row.id === coBrandedId)?.status).toBe('in_review');

  await visible(page, `co-brand-withdraw-${coBrandedId ?? ''}`).click();
  await expect(visible(page, 'ads-done')).toHaveAttribute('data-outcome', 'co_brand_withdrawn');
  rows = await readAs<{ items: VariantRow[] }>(founder, creatives);
  expect(rows.items.find((row) => row.id === coBrandedId)?.status).toBe('retired');
});
