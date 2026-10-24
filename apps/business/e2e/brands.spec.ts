/**
 * TASK-107f's dashboard acceptance, end to end: a brand operator's console
 * over P107a/b/i's `/businesses/:id/brands/*` (ADR-011, ADR-170, ADR-171).
 *
 * 1. **A brand run from the dashboard, proved where it lands.** The Owner
 *    reaches White-label brands from the sidebar and opens the live brand. A
 *    domain with a scheme and a path is refused on its box, nothing stored;
 *    one in capitals is claimed lower-cased, its verification refused as the
 *    API words it (no TXT record exists for a `.invalid` name), and it is
 *    removed. With `white_label` switched off a claim is refused in words and
 *    the theme still saves. A colour the schema refuses is named on its box,
 *    nothing stored; a good one is stored at `brand:<slug>` and put back; the
 *    site name is stored; `calls` is switched off for the storefront. Each step
 *    is asserted in the stored row.
 * 2. **Reports.** On a planted charge, the operator's accrued share and a
 *    failed payout: the revenue window shows the gift fee's £26.50 and £1.50,
 *    a reversed window is said and not sent, the share says the payout account
 *    is missing and links to Billing, and the payout names its failure.
 * 3. **A retired brand** is a record: JEIGER's reason, and no control.
 * 4. **Isolation and permission.** A brand another business operates is the
 *    same "no such brand" as none; a business that operates none is told who
 *    registers one; a Marketing member has no node and the page refuses.
 * 5. **axe** on every page of the section.
 *
 * **Planted, and why:** the `brand` partners and brands are an administrator's
 * acts (TASK-107e's console) and this dashboard has no staff session; the
 * ledger row, the accrual and the failed payout are the `brand-rev-share`
 * sweep's and payout run's (`api-worker`), and a real charge needs Stripe.
 * Partners, brands and the planted money are kept like `admin_audit` rows (a
 * retired brand and the ledger are immutable) under the run's slug.
 *
 * Needs api-core, its stores, `db:migrate` and `db:seed`; skips otherwise.
 * `white_label` is switched on for the run and put back as found.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Cookie, type Page } from '@playwright/test';

import { sessionCookies, useSession } from './support/dashboard';
import {
  apiIsUp,
  brandConfigValue,
  brandDomainRows,
  cleanUp,
  databaseIsLocal,
  grantBusinessRole,
  plantBrand,
  plantBrandOperator,
  plantBrandPayout,
  seedAccount,
  seedCategory,
  seedUnclaimedBusiness,
  setFlagState,
  STACK_REQUIRED,
  type Account,
} from './support/fixtures';

const PREFIX = 'p107f';
const RUN = `${PREFIX}-${Date.now().toString(36)}`;
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

interface Fixtures {
  readonly owner: Account;
  readonly marketing: Account;
  readonly otherOwner: Account;
  readonly businessId: string;
  readonly otherBusinessId: string;
  readonly liveId: string;
  readonly liveSlug: string;
  readonly liveName: string;
  readonly retiredId: string;
  /** A brand a third business operates: never reachable from this one. */
  readonly foreignId: string;
  readonly payoutId: string;
  readonly flag: string;
}

let fixtures: Fixtures | undefined;
const cookies = new Map<string, readonly Cookie[]>();

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;
  await cleanUp(PREFIX);

  const unique = Date.now().toString(36);
  const [owner, marketing, otherOwner, category] = await Promise.all([
    seedAccount(`${PREFIX}own`),
    seedAccount(`${PREFIX}mkt`),
    seedAccount(`${PREFIX}other`),
    seedCategory(`${PREFIX}-storefronts-${unique}`),
  ]);
  const [business, otherBusiness, foreignBusiness] = await Promise.all(
    ['Operator', 'Plain', 'Foreign'].map((name) =>
      seedUnclaimedBusiness({
        name: `${PREFIX} ${name} ${unique}`,
        slug: `${PREFIX}-${name.toLowerCase()}-${unique}`,
        categoryId: category.id,
      }),
    ),
  );
  for (const [account, businessId, role] of [
    [owner, business!.id, 'business.owner'],
    [marketing, business!.id, 'business.marketing'],
    [otherOwner, otherBusiness!.id, 'business.owner'],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- three grants, in order.
    await grantBusinessRole({ userId: account.userId, businessId, role });
  }

  const { partnerId } = await plantBrandOperator({
    businessId: business!.id,
    name: `${RUN} operator`,
  });
  const foreign = await plantBrandOperator({
    businessId: foreignBusiness!.id,
    name: `${RUN} foreign operator`,
  });
  const liveSlug = `${RUN}-live`;
  const liveName = `${RUN} Storefront`;
  const live = await plantBrand({ partnerId, slug: liveSlug, name: liveName, state: 'active' });
  const retired = await plantBrand({
    partnerId,
    slug: `${RUN}-gone`,
    name: `${RUN} Old storefront`,
    state: 'retired',
  });
  const other = await plantBrand({
    partnerId: foreign.partnerId,
    slug: `${RUN}-foreign`,
    name: `${RUN} Foreign storefront`,
    state: 'active',
  });
  const { payoutId } = await plantBrandPayout({ brandId: live.brandId, partnerId });
  const flag = await setFlagState('white_label', 'enabled');

  fixtures = {
    owner,
    marketing,
    otherOwner,
    businessId: business!.id,
    otherBusinessId: otherBusiness!.id,
    liveId: live.brandId,
    liveSlug,
    liveName,
    retiredId: retired.brandId,
    foreignId: other.brandId,
    payoutId,
    flag,
  };
  for (const account of [owner, marketing, otherOwner]) {
    // oxlint-disable-next-line no-await-in-loop -- one sign-in at a time (the auth throttle).
    cookies.set(account.email, await sessionCookies(browser, account));
  }
});

test.afterAll(async () => {
  if (fixtures === undefined) return;
  await setFlagState('white_label', fixtures.flag === 'enabled' ? 'enabled' : 'disabled');
  await cleanUp(PREFIX);
});

function ready(): Fixtures {
  test.skip(fixtures === undefined, STACK_REQUIRED);
  return fixtures!;
}

async function as(page: Page, account: Account): Promise<void> {
  await useSession(page, cookies.get(account.email) ?? []);
}

/** Fill a box and read it back (WebKit can empty a controlled box after `fill()`). */
async function type(page: Page, testId: string, value: string): Promise<void> {
  const box = page.getByTestId(testId);
  await expect(async () => {
    await box.fill(value);
    await expect(box).toHaveValue(value);
  }).toPass();
}

async function landed(page: Page, outcome: string): Promise<void> {
  await expect(page).toHaveURL(new RegExp(`done=${outcome}`, 'u'));
  await expect(page.getByTestId('brands-done')).toHaveAttribute('data-outcome', outcome);
}

test('a brand run from the dashboard: domains, the switch, the theme and the feature set', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const f = ready();
  await as(page, f.owner);

  await page.goto(`/b/${f.businessId}`);
  await page
    .getByRole('navigation', { name: /dashboard sections/iu })
    .getByRole('link', { name: 'White-label brands' })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: 'White-label brands' })).toBeVisible();
  await expect(page.getByTestId(`brand-state-${f.liveId}`)).toHaveAttribute('data-state', 'active');
  await expect(page.getByTestId(`brand-state-${f.retiredId}`)).toHaveAttribute(
    'data-state',
    'retired',
  );
  await expect(page.getByTestId(`brand-link-${f.foreignId}`)).toHaveCount(0);
  await page.getByTestId(`brand-link-${f.liveId}`).click();
  await expect(page.getByRole('heading', { level: 1, name: f.liveName })).toBeVisible();
  // The operator never moves its brand: no standing control is drawn.
  await expect(
    page.getByRole('button', { name: /^(?:Activate|Suspend|Reinstate|Retire)$/u }),
  ).toHaveCount(0);

  // A domain: refused on its box, claimed lower-cased, verification refused, removed.
  await type(page, 'brand-domain-hostname', 'https://shop.example.com/path');
  await page.getByTestId('brand-domain-claim-submit').click();
  await expect(page.getByRole('alert').filter({ hasText: 'Enter a hostname' })).toBeVisible();
  expect(await brandDomainRows(f.liveId)).toEqual([]);

  const hostname = `shop-${RUN}.example.invalid`;
  await type(page, 'brand-domain-hostname', hostname.toUpperCase());
  await page.getByTestId('brand-domain-claim-submit').click();
  await landed(page, 'domain_claimed');
  expect(await brandDomainRows(f.liveId)).toEqual([{ hostname, state: 'pending' }]);
  const row = page.getByRole('row').filter({ hasText: hostname });
  await expect(row.getByText(/jeiger/u).last()).toBeVisible();

  await row.getByRole('button', { name: 'Verify' }).click();
  await expect(row.getByRole('alert')).toHaveAttribute('data-code', 'not_verified');
  await expect(row.getByRole('alert')).toContainText('The TXT record was not found.');
  expect(await brandDomainRows(f.liveId)).toEqual([{ hostname, state: 'pending' }]);

  await row.getByRole('button', { name: 'Remove' }).click();
  await landed(page, 'domain_removed');
  expect(await brandDomainRows(f.liveId)).toEqual([]);

  // The switch off: a claim is refused in words; the theme still saves.
  await setFlagState('white_label', 'disabled');
  try {
    await type(page, 'brand-domain-hostname', hostname);
    await page.getByTestId('brand-domain-claim-submit').click();
    await expect(page.getByTestId('brand-domain-claim-refusal')).toHaveAttribute(
      'data-code',
      'flag',
    );
    await expect(page.getByTestId('brand-domain-claim-refusal')).toContainText(
      'White-label brands are switched off',
    );
    expect(await brandDomainRows(f.liveId)).toEqual([]);

    await type(page, 'brand-theme-value-name', `${RUN} Shop`);
    await page.getByTestId('brand-theme-save-name').click();
    await landed(page, 'setting_saved');
    expect(await brandConfigValue(f.liveSlug, 'site.name')).toEqual({ value: `${RUN} Shop` });
  } finally {
    await setFlagState('white_label', 'enabled');
  }

  // Colours: a bad line named on the box and nothing stored; a good one stored and put back.
  await type(page, 'brand-theme-value-colours', 'brand = red');
  await page.getByTestId('brand-theme-save-colours').click();
  await expect(page.getByTestId('brand-theme-problem-colours')).toHaveText(
    'Line 1: “red” is not a #rrggbb colour.',
  );
  expect(await brandConfigValue(f.liveSlug, 'site.brand_colors')).toBeUndefined();

  await type(page, 'brand-theme-value-colours', 'brand = #FF5A1F');
  await page.getByTestId('brand-theme-save-colours').click();
  // The URL already says `setting_saved` (the site name), so wait for the row, not the landing.
  await expect
    .poll(async () => brandConfigValue(f.liveSlug, 'site.brand_colors'))
    .toEqual({ value: { brand: '#ff5a1f' } });
  await landed(page, 'setting_saved');
  await expect(page.getByTestId('brand-theme-value-colours')).toHaveValue('brand = #ff5a1f');

  await page.getByTestId('brand-theme-reset-colours').click();
  await landed(page, 'setting_reset');
  expect(await brandConfigValue(f.liveSlug, 'site.brand_colors')).toBeUndefined();
  await expect(page.getByTestId('brand-theme-reset-colours')).toHaveCount(0);

  // The feature set: `calls` off on this storefront.
  await page.getByTestId('brand-feature-calls').check();
  await page.getByTestId('brand-features-save').click();
  await landed(page, 'features_saved');
  expect(await brandConfigValue(f.liveSlug, 'brand.disabled_features')).toEqual({
    value: ['calls'],
  });
  await expect(page.getByTestId('brand-feature-calls')).toBeChecked();
});

test('reports: the brand’s revenue, the operator’s share and a failed payout', async ({ page }) => {
  const f = ready();
  await as(page, f.owner);
  await page.goto(`/b/${f.businessId}/brands/${f.liveId}`);
  await page.getByTestId('brand-reports-link').click();
  await expect(
    page.getByRole('heading', { level: 1, name: `${f.liveName}: revenue and your share` }),
  ).toBeVisible();

  await expect(page.getByTestId('brand-revenue-gross-gift_fee-GBP')).toHaveText('£26.50');
  await expect(page.getByTestId('brand-revenue-net-gift_fee-GBP')).toHaveText('£1.50');

  // A reversed window is said and not sent.
  await page.getByTestId('brand-revenue-from').fill('2026-02-01');
  await page.getByTestId('brand-revenue-to').fill('2026-01-01');
  await page.getByTestId('brand-revenue-show').click();
  await expect(page.getByTestId('brand-revenue-problem')).toHaveText(
    'The first day must be on or before the last.',
  );
  await expect(page.getByTestId('brand-revenue-gross-gift_fee-GBP')).toHaveCount(0);

  await expect(page.getByTestId('brand-share-account')).toHaveAttribute('data-ready', 'false');
  await expect(page.getByTestId('brand-share-account-link')).toHaveAttribute(
    'href',
    `/b/${f.businessId}/billing`,
  );
  await expect(page.getByTestId(`brand-payout-status-${f.payoutId}`)).toHaveAttribute(
    'data-status',
    'failed',
  );
  await expect(page.getByTestId(`brand-payout-error-${f.payoutId}`)).toHaveText(
    'This business has no payout account. JEIGER tries again once one is set up.',
  );
  await expect(page.getByTestId(`brand-payout-lines-${f.payoutId}`)).toHaveText(
    '£0.45 on a fee of £1.50',
  );
});

test('a retired brand is a record: JEIGER’s reason and no control', async ({ page }) => {
  const f = ready();
  await as(page, f.owner);
  await page.goto(`/b/${f.businessId}/brands/${f.retiredId}`);
  await expect(page.getByTestId('brand-state')).toHaveAttribute('data-state', 'retired');
  await expect(page.getByTestId('brand-reason')).toHaveText('Closed after the pilot ended.');
  await expect(page.getByTestId('brand-retired').first()).toBeVisible();
  await expect(page.locator('main form')).toHaveCount(0);
  await expect(page.locator('main button')).toHaveCount(0);
  await expect(page.getByTestId('brand-features-off')).toHaveText(
    'No feature is switched off on this storefront.',
  );
});

test('another business’s brand, a business with none, and a member without the key', async ({
  page,
}) => {
  const f = ready();
  await as(page, f.owner);
  for (const path of [
    `/b/${f.businessId}/brands/${f.foreignId}`,
    `/b/${f.businessId}/brands/${f.foreignId}/reports`,
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one page, visited in turn.
    await page.goto(path);
    // oxlint-disable-next-line no-await-in-loop -- asserted on the page just visited.
    await expect(page.getByTestId('brand-missing')).toHaveText(
      'This business operates no brand with that id.',
    );
  }

  await page.context().clearCookies();
  await as(page, f.otherOwner);
  await page.goto(`/b/${f.otherBusinessId}/brands`);
  await expect(page.getByTestId('brands-none')).toContainText('This business operates no brand.');

  await page.context().clearCookies();
  await as(page, f.marketing);
  await page.goto(`/b/${f.businessId}`);
  await expect(
    page
      .getByRole('navigation', { name: /dashboard sections/iu })
      .getByRole('link', { name: 'White-label brands' }),
  ).toHaveCount(0);
  await page.goto(`/b/${f.businessId}/brands/${f.liveId}`);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('permission.brand.manage');
  await expect(page.locator('main form')).toHaveCount(0);
});

/*
 * One test per screen, and WebKit runs axe in the page itself (`setLegacyMode`):
 * TASK-163, as `a11y.spec.ts`, which says why.
 */
test.describe('every page of the section passes axe', () => {
  const screens: readonly (readonly [string, (f: Fixtures) => string])[] = [
    ['/b/:id/brands', (f) => `/b/${f.businessId}/brands`],
    ['/b/:id/brands/:live', (f) => `/b/${f.businessId}/brands/${f.liveId}`],
    ['/b/:id/brands/:live/reports', (f) => `/b/${f.businessId}/brands/${f.liveId}/reports`],
    ['/b/:id/brands/:retired', (f) => `/b/${f.businessId}/brands/${f.retiredId}`],
  ];
  for (const [screen, pathOf] of screens) {
    test(screen, async ({ page, browserName }) => {
      const f = ready();
      await as(page, f.owner);
      const path = pathOf(f);
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      const results = await new AxeBuilder({ page })
        .withTags(TAGS)
        // The shell's tokens, tracked in `a11y.spec.ts` (every console spec).
        .disableRules(['color-contrast'])
        .setLegacyMode(browserName === 'webkit')
        .analyze();
      expect(results.violations, path).toEqual([]);
    });
  }
});
