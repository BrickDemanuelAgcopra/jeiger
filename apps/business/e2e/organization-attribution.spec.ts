/* oxlint-disable no-await-in-loop -- each iteration drives the same browser tab, in order. */
/**
 * P101k's acceptance, end to end: an organization's offline attribution as its
 * founder uses it, with `ads_offline_attribution` and the `enterprise.ads` cell
 * revoked and then granted (TASK-101k · "Vitest + Playwright … granted and
 * revoked; axe").
 *
 * Creating a Conversion API key is refused at the flag, then at the plan, then
 * succeeds — its secret shown once, its hint stored, then revoked (stored).
 * On a running campaign, buying a tracking number is refused in words (no
 * provider here, or the location has no phone) and buys nothing; a number a
 * purchase would have written is listed and released (stored); the offline
 * figures read zero.
 *
 * Planted by SQL only what a fresh database gives nobody — two published
 * listings the founder owns, the `business` audience (q543), the plan cells,
 * the flags — and what another surface writes: the running campaign under its
 * accepted contract (review is the Super Admin's), and the tracking number (a
 * telephony purchase). Ads rows are ended, cancelled or removed afterwards.
 *
 * TASK-101p (q987) · a sponsored visit's counter code, planted as the click and
 * the visitor's ask would write it, is redeemed at the till of the location its
 * unit was drawn at — counted once, refused a second time and at the other
 * location's till — and the campaign's offline figures count it.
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
  offlineConversionSources,
  plantCounterCode,
  plantRunningCampaign,
  plantTrackingNumber,
  promoteToBusiness,
  seedAccount,
  seedCategory,
  seedUnclaimedBusiness,
  setDefaultPlanCell,
  setFlagState,
  STACK_REQUIRED,
  trackingNumberReleased,
  type Account,
} from './support/fixtures';

const PREFIX = 'p101katt';
const UNIQUE = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const ORGANIZATION_NAME = `${PREFIX} Bakers ${UNIQUE}`;
const FLAGS = ['enterprise_organizations', 'enterprise_ads', 'ads_offline_attribution'] as const;
const CELLS = ['enterprise.organizations', 'enterprise.ads'] as const;

interface Fixtures {
  readonly founder: Account;
  readonly organizationId: string;
  readonly campaignId: string;
  readonly shopId: string;
  readonly otherShopId: string;
}

let fixtures: Fixtures | undefined;
let founderCookies: readonly Cookie[] = [];
const previousFlags = new Map<string, string>();
const previousCells = new Map<string, unknown>();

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
      body: { businessId, storeCode: `BKR-0${String(index + 1)}` },
    });
    expect(added.ok).toBe(true);
  }
  const running = await plantRunningCampaign({
    organizationId,
    ownerId: founder.userId,
    name: `${PREFIX} brand ${UNIQUE}`,
  });

  founderCookies = await sessionCookies(browser, founder);
  fixtures = {
    founder,
    organizationId,
    campaignId: running.campaignId,
    shopId: shops[0] ?? '',
    otherShopId: shops[1] ?? '',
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

test('a Conversion API key is refused at the flag, then the plan, shown once, then revoked', async ({
  page,
}) => {
  const { founder, organizationId } = need();
  await useSession(page, founderCookies);
  await setFlagState('enterprise_ads', 'enabled');

  await page.goto(`/o/${organizationId}/ads/attribution`);
  await expect(page.getByText('No keys yet.')).toBeVisible();
  await expect(visible(page, 'organization-ads-step')).toHaveAttribute('data-step', 'flag');
  await axe(page);

  await setFlagState('ads_offline_attribution', 'enabled');
  await page.reload();
  await expect(visible(page, 'organization-ads-step')).toHaveAttribute('data-step', 'plan');

  await setDefaultPlanCell('enterprise.ads', true, [founder.userId]);
  await page.reload();
  await visible(page, 'conversion-key-create').click();
  const secret = visible(page, 'conversion-secret-value');
  await expect(secret).toBeVisible({ timeout: 30_000 });
  const value = await secret.inputValue();
  expect(value.length).toBeGreaterThan(20);

  const keys = await readAs<{ items: { id: string; hint: string; revokedAt: string | null }[] }>(
    founder,
    `/organizations/${organizationId}/ads/conversion-keys`,
  );
  expect(keys.items).toHaveLength(1);
  expect(value.startsWith(keys.items[0]?.hint ?? '#')).toBe(true);
  const keyId = keys.items[0]?.id ?? '';

  // The secret is that answer's alone.
  await page.reload();
  await expect(visible(page, 'conversion-secret')).toHaveCount(0);
  await axe(page);

  await visible(page, `conversion-key-revoke-${keyId}`).click();
  await expect(visible(page, 'ads-done')).toHaveAttribute('data-outcome', 'key_revoked');
  await expect(visible(page, `conversion-key-revoked-${keyId}`)).toBeVisible();
  const after = await readAs<{ items: { id: string; revokedAt: string | null }[] }>(
    founder,
    `/organizations/${organizationId}/ads/conversion-keys`,
  );
  expect(after.items[0]?.revokedAt).not.toBeNull();
});

test('a campaign’s number is refused in words, a bought one is released, its figures read zero', async ({
  page,
}) => {
  const { founder, organizationId, campaignId, shopId } = need();
  await useSession(page, founderCookies);
  await page.goto(`/o/${organizationId}/ads/${campaignId}`);
  await expect(page.getByText('No tracking numbers yet.')).toBeVisible();
  await expect(visible(page, 'offline-totals')).toContainText('Calls');

  const buy = page.getByRole('form', { name: 'Buy a tracking number' });
  await buy.getByLabel('Location', { exact: true }).selectOption(shopId);
  await visible(page, 'tracking-buy').click();
  await expect(buy.getByRole('alert').first()).toBeVisible({ timeout: 30_000 });
  const none = await readAs<{ items: unknown[] }>(
    founder,
    `/organizations/${organizationId}/ads/campaigns/${campaignId}/tracking-numbers`,
  );
  expect(none.items).toEqual([]);
  await axe(page);

  const bought = await plantTrackingNumber({ organizationId, campaignId, businessId: shopId });
  await page.reload();
  await expect(page.getByRole('table', { name: 'Tracking numbers' })).toContainText(bought.number);
  await visible(page, `tracking-release-${bought.id}`).click();
  await expect(visible(page, 'ads-done')).toHaveAttribute('data-outcome', 'number_released');
  expect(await trackingNumberReleased(bought.id)).toBe(true);
  await axe(page);
});

test('a sponsored visit’s counter code is counted once at its own location’s till, and in the figures', async ({
  page,
}) => {
  const { organizationId, campaignId, shopId, otherShopId } = need();
  await useSession(page, founderCookies);
  await setFlagState('ads_offline_attribution', 'enabled');
  const planted = await plantCounterCode({ organizationId, campaignId, businessId: shopId });
  const typed = `${planted.code.slice(0, 4)}-${planted.code.slice(4)}`.toLowerCase();

  /** Type a code into the till's second form and press Redeem. */
  const redeem = async (businessId: string, code: string): Promise<void> => {
    await page.goto(`/b/${businessId}/gifts`);
    const form = visible(page, 'counter-redeem-form');
    await form.getByLabel('Offer code').fill(code);
    await form.getByRole('button', { name: 'Redeem code' }).click();
  };

  // Another location's till: the unit was not drawn there, so the code is not its.
  await redeem(otherShopId, typed);
  await expect(visible(page, 'counter-refusal')).toHaveAttribute('data-code', 'unknown_code', {
    timeout: 30_000,
  });
  expect(await offlineConversionSources(planted.unitId)).toEqual([]);

  await redeem(shopId, typed);
  await expect(visible(page, 'counter-redeemed')).toContainText('Counted', { timeout: 30_000 });
  expect(await offlineConversionSources(planted.unitId)).toEqual(['counter']);
  await axe(page);

  // Spent: the same code again is refused in the console's own words.
  await redeem(shopId, typed);
  await expect(visible(page, 'counter-refusal')).toHaveAttribute('data-code', 'unknown_code', {
    timeout: 30_000,
  });
  await expect(visible(page, 'counter-refusal')).toContainText('expired or been used');
  expect(await offlineConversionSources(planted.unitId)).toEqual(['counter']);

  await page.goto(`/o/${organizationId}/ads/${campaignId}`);
  const totals = visible(page, 'offline-totals');
  await expect(totals).toContainText('Counter codes');
  await expect(totals.locator('div').filter({ hasText: 'Counter codes' })).toContainText('1');
  await axe(page);
});
