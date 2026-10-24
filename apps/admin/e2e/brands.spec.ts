/**
 * Monetization ▸ White-label Brands (TASK-107e · `MON-4`; ADR-011, ADR-170,
 * ADR-171).
 *
 * 1. **A brand's whole life in the console, proved where it lands.** A Super
 *    Admin registers one — a slug the schema refuses is named on its box
 *    first, nothing stored —; its operator partner is pending, so Activate is
 *    not drawn and the page says why; once the partner is active the brand is
 *    activated. A domain is claimed (a scheme-and-path refused on its box),
 *    verified — refused as the API words it, because no TXT record exists for
 *    a `.invalid` name — and removed. A colour the schema refuses is named on
 *    its box; a good one is stored at `brand:<slug>` and put back; a flag is
 *    switched off for the storefront. Suspending without a reason is refused
 *    before any request, with one it is stored; retiring leaves no control.
 *    Each step is asserted in the stored row.
 * 2. **Rev-share, payouts and revenue by brand.** A planted charge on a
 *    brand, its operator's accrued share and a failed payout: the brand page
 *    says the hold and the missing payout account, the payouts list filters to
 *    it, its page names the failure, and Retry stores a second attempt that
 *    fails the same way; the landing page's revenue split names the brand with
 *    the charge's gross.
 * 3. **The Read-only Auditor** reads every page and is offered no control.
 * 4. **axe** on every page of the console.
 *
 * Needs api-core, its stores, `db:migrate` and `db:seed`; skips otherwise.
 * The `white_label` flag is switched on for the run and put back as found.
 * Brands, partners and the planted ledger, rev-share and payout rows are kept
 * like `admin_audit` rows (a retired brand and the ledger are immutable) under
 * the run's `p107ebrands` prefix.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Cookie, type Page } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  API_BASE_URL,
  accessTokenFor,
  apiIsUp,
  brandConfigValue,
  brandDomainRows,
  brandPayoutRow,
  brandRowBySlug,
  cleanUpAccounts,
  databaseIsLocal,
  enableFlag,
  flagState,
  globalConfigValue,
  plantBrandPayout,
  relaxInternalMfa,
  restoreFlagState,
  restoreInternalMfa,
  seedStaff,
  STACK_REQUIRED,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 'p107ebrands';
const RUN = `${PREFIX}-${Date.now().toString(36)}`;
const BASE = '/monetization/white-label-brands';
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

let admin: StaffAccount | undefined;
let auditor: StaffAccount | undefined;
let adminSession: readonly Cookie[] = [];
let auditorSession: readonly Cookie[] = [];
let flagBefore: string | undefined;
/** An active brand of an active operator, made through the API, with a planted payout. */
let fixture:
  | {
      brandId: string;
      brandName: string;
      partnerId: string;
      payoutId: string;
    }
  | undefined;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  await relaxInternalMfa();
  flagBefore = await flagState('white_label');
  await enableFlag('white_label');
  admin = await seedStaff({ prefix: PREFIX, role: 'super_admin' });
  adminSession = await sessionCookies(browser, admin);
  auditor = await seedStaff({ prefix: PREFIX, role: 'readonly_auditor' });
  auditorSession = await sessionCookies(browser, auditor);

  const partnerId = await brandPartner(admin, `Fixture operator ${RUN}`, true);
  const brandName = `Fixture brand ${RUN}`;
  const brand = await call(admin, '/admin/brands', {
    slug: `${RUN}-fixture`,
    name: brandName,
    operatorPartnerId: partnerId,
    defaultCountry: 'GB',
  });
  await call(admin, `/admin/brands/${brand.id}/status`, { action: 'activate', reason: null });
  const { payoutId } = await plantBrandPayout({ brandId: brand.id, partnerId });
  fixture = { brandId: brand.id, brandName, partnerId, payoutId };
});

test.afterAll(async () => {
  if (admin === undefined) return;
  await cleanUpAccounts(PREFIX);
  if (flagBefore !== undefined) await restoreFlagState('white_label', flagBefore);
  await restoreInternalMfa();
});

async function call(account: StaffAccount, path: string, body: unknown): Promise<{ id: string }> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${await accessTokenFor(account)}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return (await response.json()) as { id: string };
}

/** A `brand`-kind partner through the real admin routes, active or left pending. */
async function brandPartner(account: StaffAccount, name: string, active: boolean): Promise<string> {
  const { id } = await call(account, '/admin/partners', {
    kind: 'brand',
    name,
    country: 'GB',
    businessId: null,
    userId: null,
    website: null,
    notes: null,
  });
  if (active)
    await call(account, `/admin/partners/${id}/status`, { action: 'activate', reason: null });
  return id;
}

function outcome(page: Page, text: string | RegExp) {
  return page.locator('output').filter({ hasText: text }).filter({ visible: true });
}

/** Fill a box and read it back (WebKit can empty a controlled box after `fill()`). */
async function type(page: Page, label: string, value: string): Promise<void> {
  const box = page.getByLabel(label, { exact: true }).filter({ visible: true });
  await expect(async () => {
    await box.fill(value);
    await expect(box).toHaveValue(value);
  }).toPass();
}

test('a brand registered, activated, claimed, themed and taken down in the console', async ({
  page,
}) => {
  test.skip(admin === undefined, STACK_REQUIRED);
  test.setTimeout(240_000);
  const suffix = Math.random().toString(36).slice(2, 6);
  const slug = `${RUN}-${suffix}`;
  const name = `${RUN} Northern ${suffix}`;
  const partnerName = `${RUN} Operator ${suffix}`;
  const partnerId = await brandPartner(admin!, partnerName, false);
  await useSession(page, adminSession);

  await page.goto(BASE);
  await expect(page.getByRole('heading', { name: 'White-label Brands', level: 1 })).toBeVisible();

  // A slug the schema refuses lands on its box; nothing is stored.
  const register = page.getByRole('form', { name: 'Register a brand' });
  await type(page, 'Slug', 'Northern Brand');
  await type(page, 'Name', name);
  await type(page, 'Default country', 'gb');
  await register.getByLabel('Operator partner').selectOption(partnerId);
  await register.getByRole('button', { name: 'Register brand' }).click();
  await expect(
    register.getByText(
      'Lower-case letters, digits and hyphens, starting with a letter or digit; at most 64.',
    ),
  ).toBeVisible();
  expect(await brandRowBySlug('northern brand')).toBeUndefined();
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue(name);

  await type(page, 'Slug', slug);
  await register.getByRole('button', { name: 'Register brand' }).click();
  await expect(outcome(page, 'Registered as a draft.')).toBeVisible();
  const stored = await brandRowBySlug(slug);
  expect(stored).toMatchObject({ name, state: 'draft', defaultCountry: 'GB' });
  const brandId = stored!.id;
  await expect(page).toHaveURL(new RegExp(`${BASE}/brands/${brandId}`, 'u'));

  // The operator is pending: Activate is not drawn, and the page says why.
  const standing = page.getByRole('form', { name: 'Brand standing' });
  await expect(page.getByTestId('brand-moves-wait')).toHaveText(
    'The operator partner is pending, so the brand cannot activate until the partner is active.',
  );
  await expect(standing.getByRole('button', { name: 'Activate' })).toHaveCount(0);
  await expect(standing.getByRole('button', { name: 'Retire' })).toBeVisible();

  await call(admin!, `/admin/partners/${partnerId}/status`, { action: 'activate', reason: null });
  await page.reload();
  await expect(page.getByTestId('brand-moves-wait')).toHaveCount(0);
  await standing.getByRole('button', { name: 'Activate' }).click();
  await expect(outcome(page, /^Active\. Its verified domains/u)).toBeVisible();
  expect((await brandRowBySlug(slug))?.state).toBe('active');

  // A domain: refused with a scheme, claimed bare, refused verification, removed.
  const claim = page.getByRole('form', { name: 'Claim a domain' });
  const hostname = `shop.${slug}.invalid`;
  await type(page, 'Hostname', `https://${hostname}/path`);
  await claim.getByRole('button', { name: 'Claim domain' }).click();
  await expect(
    claim.getByText('A hostname such as shop.example.com — no scheme, port or path.'),
  ).toBeVisible();
  expect(await brandDomainRows(brandId)).toEqual([]);

  await type(page, 'Hostname', hostname.toUpperCase());
  await claim.getByRole('button', { name: 'Claim domain' }).click();
  await expect(outcome(page, 'The domain was claimed.')).toBeVisible();
  expect(await brandDomainRows(brandId)).toEqual([{ hostname, state: 'pending' }]);
  await expect(page.getByText(`_jeiger-verify.${hostname}`)).toBeVisible();

  await page
    .getByRole('form', { name: `Verify ${hostname}` })
    .getByRole('button')
    .click();
  await expect(
    page.getByText(
      new RegExp(
        `^No TXT record jeiger-verify=.+ at _jeiger-verify\\.${hostname.replaceAll('.', '\\.')} yet\\.$`,
        'u',
      ),
    ),
  ).toBeVisible();
  expect(await brandDomainRows(brandId)).toEqual([{ hostname, state: 'pending' }]);

  await page
    .getByRole('form', { name: `Remove ${hostname}` })
    .getByRole('button')
    .click();
  await expect(outcome(page, 'The domain was given up')).toBeVisible();
  expect(await brandDomainRows(brandId)).toEqual([]);

  // The theme: a bad colour named on its box, a good one stored and put back.
  const colours = page.getByRole('form', { name: 'Theme: Colours' });
  await type(page, 'Colours', 'brand = red');
  await colours.getByRole('button', { name: 'Save colours' }).click();
  await expect(colours.getByText('Line 1: “red” is not a #rrggbb colour.')).toBeVisible();
  expect(await brandConfigValue(slug, 'site.brand_colors')).toBeUndefined();

  await type(page, 'Colours', 'brand = #FF5A1F');
  await colours.getByRole('button', { name: 'Save colours' }).click();
  await expect(outcome(page, 'The setting was saved for this brand.')).toBeVisible();
  expect(await brandConfigValue(slug, 'site.brand_colors')).toEqual({
    value: { brand: '#ff5a1f' },
  });
  await expect(page.getByLabel('Colours', { exact: true })).toHaveValue('brand = #ff5a1f');

  await page
    .getByRole('form', { name: 'Theme: Colours' })
    .getByRole('button', { name: 'Use JEIGER’s value' })
    .click();
  await expect(outcome(page, 'The setting was put back to JEIGER’s value.')).toBeVisible();
  expect(await brandConfigValue(slug, 'site.brand_colors')).toBeUndefined();

  // The feature set: calls switched off on this storefront alone.
  const features = page.getByRole('form', { name: 'Feature set' });
  await features.getByRole('checkbox', { name: /^calls\b/u }).check();
  await features.getByRole('button', { name: 'Save feature set' }).click();
  await expect(outcome(page, 'The feature set was saved.')).toBeVisible();
  expect(await brandConfigValue(slug, 'brand.disabled_features')).toEqual({ value: ['calls'] });
  await expect(
    page.getByRole('form', { name: 'Feature set' }).getByRole('checkbox', { name: /^calls\b/u }),
  ).toBeChecked();

  // Suspending needs a reason: refused before any request, stored with one.
  await standing.getByRole('button', { name: 'Suspend' }).click();
  await expect(standing.getByText('To suspend a brand, give a reason.')).toBeVisible();
  expect((await brandRowBySlug(slug))?.state).toBe('active');
  await type(page, 'Reason', 'Chargebacks under review');
  await standing.getByRole('button', { name: 'Suspend' }).click();
  await expect(outcome(page, 'Suspended. The storefront stopped at once.')).toBeVisible();
  expect(await brandRowBySlug(slug)).toMatchObject({
    state: 'suspended',
    stateReason: 'Chargebacks under review',
  });

  // Retiring leaves a record and no control.
  await type(page, 'Reason', 'Contract ended');
  await standing.getByRole('button', { name: 'Retire' }).click();
  await expect(
    outcome(page, 'Retired. Nothing about this brand can change any more.'),
  ).toBeVisible();
  expect(await brandRowBySlug(slug)).toMatchObject({
    state: 'retired',
    stateReason: 'Contract ended',
  });
  await expect(page.getByRole('form', { name: 'Brand standing' })).toHaveCount(0);
  await expect(page.getByRole('form', { name: 'Claim a domain' })).toHaveCount(0);
  await expect(page.getByRole('form', { name: 'Feature set' })).toHaveCount(0);
  await expect(page.getByText('A retired brand is a record').first()).toBeVisible();
});

test('rev-share, a failed payout retried, and revenue by brand', async ({ page }) => {
  test.skip(fixture === undefined, STACK_REQUIRED);
  test.setTimeout(120_000);
  const { brandId, brandName, payoutId } = fixture!;
  const hold = await globalConfigValue('brand.rev_share_hold_days');
  await useSession(page, adminSession);

  await page.goto(`${BASE}/brands/${brandId}`);
  await expect(page.getByRole('heading', { name: brandName, level: 1 })).toBeVisible();
  await expect(page.getByTestId('rev-share-hold')).toHaveText(
    hold === undefined || hold.value === null
      ? 'brand.rev_share_hold_days is not written, so nothing is paid out yet.'
      : `Each share is held ${String(hold.value)} days before it can be paid (brand.rev_share_hold_days).`,
  );
  await expect(
    page.getByText(/The operator business has no payable Connect account/u),
  ).toBeVisible();

  // The payouts list, filtered to the brand's failed payouts.
  await page.goto(`${BASE}/payouts?status=failed&brandId=${brandId}`);
  await expect(page.getByTestId(`payout-status-${payoutId}`)).toHaveText('failed');
  await page
    .getByRole('row')
    .filter({ has: page.getByTestId(`payout-status-${payoutId}`) })
    .getByRole('link', { name: 'Open' })
    .click();
  await expect(page.getByRole('heading', { name: 'Payout of £0.45', level: 1 })).toBeVisible();
  await expect(
    page.getByText('no_payout_account — the operator business has no payable Connect account.'),
  ).toBeVisible();
  expect(await brandPayoutRow(payoutId)).toMatchObject({ status: 'failed', attempts: 1 });

  await page.getByRole('button', { name: 'Retry the payout' }).click();
  await expect(outcome(page, 'Tried again with the same transfer key.')).toBeVisible();
  expect(await brandPayoutRow(payoutId)).toEqual({
    status: 'failed',
    attempts: 2,
    lastError: 'no_payout_account',
  });
  await expect(page.getByTestId('payout-status')).toHaveText('failed');

  // The revenue split names the brand with the planted charge's gross.
  await page.goto(BASE);
  const row = page
    .getByRole('table', { name: 'Revenue by brand and currency' })
    .getByRole('row')
    .filter({ hasText: brandName });
  await expect(row).toContainText('£26.50');
  await expect(row).toContainText('£1.50');
  await expect(row.getByRole('link', { name: new RegExp(brandName, 'u') })).toHaveAttribute(
    'href',
    `${BASE}/brands/${brandId}`,
  );
});

test('the Read-only Auditor reads every page and is offered no control', async ({ page }) => {
  test.skip(fixture === undefined, STACK_REQUIRED);
  const { brandId, payoutId } = fixture!;
  await useSession(page, auditorSession);

  await page.goto(BASE);
  await expect(page.getByRole('heading', { name: 'White-label Brands', level: 1 })).toBeVisible();
  await expect(page.getByRole('form', { name: 'Register a brand' })).toHaveCount(0);
  await expect(
    page.getByText('Registering or changing a brand needs permission.finance.manage'),
  ).toBeVisible();

  await page.goto(`${BASE}/brands/${brandId}`);
  await expect(page.getByTestId('brand-state')).toHaveText('active');
  for (const name of ['Brand standing', 'Claim a domain', 'Feature set', 'Theme: Site name']) {
    // oxlint-disable-next-line no-await-in-loop -- one page, asserted in order.
    await expect(page.getByRole('form', { name })).toHaveCount(0);
  }
  await expect(
    page.getByRole('button', { name: /Verify|Remove|Save|Suspend|Retire/u }),
  ).toHaveCount(0);
  await expect(page.getByTestId('feature-set')).toBeVisible();

  await page.goto(`${BASE}/payouts/${payoutId}`);
  await expect(page.getByTestId('payout-status')).toHaveText('failed');
  await expect(page.getByRole('button', { name: 'Retry the payout' })).toHaveCount(0);
  await expect(
    page.getByText('Retrying a payout needs permission.finance.manage, which you do not hold.'),
  ).toBeVisible();
});

/*
 * One test per screen, and WebKit runs axe in the page itself (`setLegacyMode`):
 * TASK-163, as `a11y.spec.ts` since TASK-132, which says why. Each screen has
 * the default budget; the walk of all four had 120 s.
 */
test.describe('every page passes axe', () => {
  const screens: readonly (readonly [string, (f: NonNullable<typeof fixture>) => string])[] = [
    [BASE, () => BASE],
    [`${BASE}/brands/:id`, (f) => `${BASE}/brands/${f.brandId}`],
    [`${BASE}/payouts`, () => `${BASE}/payouts`],
    [`${BASE}/payouts/:id`, (f) => `${BASE}/payouts/${f.payoutId}`],
  ];
  for (const [screen, pathOf] of screens) {
    test(screen, async ({ page, browserName }) => {
      test.skip(fixture === undefined, STACK_REQUIRED);
      const path = pathOf(fixture!);
      await useSession(page, adminSession);
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      const results = await new AxeBuilder({ page })
        .withTags(TAGS)
        // The shell's brand colours are tracked in a11y.spec.ts, as in every console spec.
        .disableRules(['color-contrast'])
        .setLegacyMode(browserName === 'webkit')
        .analyze();
      expect(results.violations, path).toEqual([]);
    });
  }
});
