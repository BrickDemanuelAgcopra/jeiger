/* oxlint-disable no-await-in-loop -- each iteration drives the same browser tab, in order. */
/**
 * P101e's acceptance, end to end: the organization console as its founder
 * uses it, with the capability and the flag revoked and then granted
 * (TASK-101e · "Vitest + Playwright with the capability and the flag granted
 * and revoked; axe").
 *
 * Founding is refused at the flag (`enterprise_organizations` off), then at the
 * plan (on, no `enterprise.organizations` cell), then succeeds; a bulk upload is
 * refused at the plan until `enterprise.bulk` is granted. Every write is
 * asserted in what the API stores, read back as the founder (P83d), and every
 * console page is checked with axe.
 *
 * Planted by SQL only what a fresh database gives nobody: two published
 * listings the founder owns, the `business` audience (q543), the plan cells and
 * the flag — all restored or removed afterwards.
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
  organizationRow,
  promoteToBusiness,
  seedAccount,
  seedCategory,
  seedUnclaimedBusiness,
  setDefaultPlanCell,
  setFlagState,
  STACK_REQUIRED,
  type Account,
} from './support/fixtures';

const PREFIX = 'p101eorg';
const UNIQUE = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const ORGANIZATION_NAME = `${PREFIX} Coffee ${UNIQUE}`;
const FLAG = 'enterprise_organizations';
const FOUND = 'enterprise.organizations';
const BULK = 'enterprise.bulk';

interface Fixtures {
  readonly founder: Account;
  readonly teammate: Account;
  readonly shopA: { readonly id: string; readonly name: string };
  readonly shopB: { readonly id: string; readonly name: string };
}

let fixtures: Fixtures | undefined;
let founderCookies: readonly Cookie[] = [];
let previousFlag = 'disabled';
let previousFound: unknown = null;
let previousBulk: unknown = null;
let organizationId: string | undefined;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;
  await cleanUpOrganizations(PREFIX);
  await cleanUp(PREFIX);

  const [founder, teammate, category] = await Promise.all([
    seedAccount(`${PREFIX}own`),
    seedAccount(`${PREFIX}mate`),
    seedCategory(`${PREFIX}-cat-${UNIQUE}`),
  ]);
  const shops: { id: string; name: string }[] = [];
  for (const label of ['Soho', 'Leeds']) {
    const name = `${PREFIX} ${label} ${UNIQUE}`;
    // oxlint-disable-next-line no-await-in-loop -- two listings, in order.
    const business = await seedUnclaimedBusiness({
      name,
      slug: `${PREFIX}-${label.toLowerCase()}-${UNIQUE}`,
      categoryId: category.id,
    });
    // oxlint-disable-next-line no-await-in-loop -- the owner of each.
    await grantBusinessRole({
      userId: founder.userId,
      businessId: business.id,
      role: 'business.owner',
    });
    shops.push({ id: business.id, name });
  }
  // q543: a business-audience plan cell answers only a `business` account, before its first sign-in.
  await promoteToBusiness(founder.userId);

  previousFound = await defaultPlanCell(FOUND);
  previousBulk = await defaultPlanCell(BULK);
  await setDefaultPlanCell(FOUND, null, [founder.userId]);
  await setDefaultPlanCell(BULK, null, [founder.userId]);
  previousFlag = await setFlagState(FLAG, 'disabled');

  founderCookies = await sessionCookies(browser, founder);
  const [shopA, shopB] = shops;
  if (shopA === undefined || shopB === undefined) throw new Error('two listings expected');
  fixtures = { founder, teammate, shopA, shopB };
});

test.afterAll(async () => {
  if (fixtures === undefined) return;
  await setFlagState(FLAG, previousFlag === 'enabled' ? 'enabled' : 'disabled');
  await setDefaultPlanCell(FOUND, previousFound, [fixtures.founder.userId]);
  await setDefaultPlanCell(BULK, previousBulk, [fixtures.founder.userId]);
  await cleanUpOrganizations(PREFIX);
  await cleanUp(PREFIX);
});

function need(): Fixtures {
  test.skip(fixtures === undefined, STACK_REQUIRED);
  return fixtures as Fixtures;
}

function orgId(): string {
  test.skip(organizationId === undefined, 'The organization was not founded by an earlier test.');
  return organizationId as string;
}

async function asFounder(page: Page): Promise<void> {
  await useSession(page, founderCookies);
}

async function readAs<T>(account: Account, path: string): Promise<T> {
  const response = await apiAs(account, path);
  expect(response.ok, `${path} → ${String(response.status)}`).toBe(true);
  return (await response.json()) as T;
}

async function axe(page: Page): Promise<void> {
  // `color-contrast` is the palette's, tracked separately since P28 (`a11y.spec.ts`).
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .disableRules(['color-contrast'])
    .analyze();
  expect(results.violations.map((violation) => `${violation.id}: ${violation.help}`)).toEqual([]);
}

/** Fill a field through `toPass`, reading it back first (WebKit can leave a controlled input empty). */
async function fillChecked(page: Page, label: string, value: string): Promise<void> {
  const field = page.getByLabel(label, { exact: true }).filter({ visible: true }).first();
  await expect(async () => {
    await field.fill(value);
    await expect(field).toHaveValue(value);
  }).toPass();
}

test('founding is refused at the flag, then at the plan, then lands in the console', async ({
  page,
}) => {
  const { founder } = need();
  await asFounder(page);
  await page.goto('/organizations/new');
  await axe(page);

  const submit = async (): Promise<void> => {
    await fillChecked(page, 'Name', ORGANIZATION_NAME);
    await page.getByRole('button', { name: 'Found it' }).click();
  };

  await submit();
  await expect(page.getByText('Enterprise organizations are not available yet.')).toBeVisible();

  await setFlagState(FLAG, 'enabled');
  await submit();
  await expect(page.getByText(/plan that grants it/u)).toBeVisible();
  expect(await organizationRow(ORGANIZATION_NAME)).toBeUndefined();

  await setDefaultPlanCell(FOUND, true, [founder.userId]);
  await submit();
  await page.waitForURL(/\/o\/[0-9a-f-]{36}$/u);
  const row = await organizationRow(ORGANIZATION_NAME);
  expect(row?.status).toBe('active');
  organizationId = row?.id;

  await expect(page.getByRole('navigation', { name: 'Organization' })).toBeVisible();
  for (const section of [
    'Overview',
    'Profile',
    'Locations',
    'Location groups',
    'Team',
    'Bulk updates',
    'Manage',
  ]) {
    await expect(
      page
        .getByRole('navigation', { name: 'Organization' })
        .getByRole('link', { name: section, exact: true }),
    ).toBeVisible();
  }
  await axe(page);

  // The picker lists it beside the listings (q962).
  await page.goto('/');
  await expect(page.getByRole('link', { name: ORGANIZATION_NAME })).toBeVisible();
  const mine = await readAs<{ items: { organization: { id: string }; permissions: string[] }[] }>(
    founder,
    '/me/organizations',
  );
  expect(mine.items.find((item) => item.organization.id === organizationId)?.permissions).toEqual(
    expect.arrayContaining(['permission.team.manage', 'permission.business.edit']),
  );
});

test('adds two listings it manages as locations, with store codes', async ({ page }) => {
  const { founder, shopA, shopB } = need();
  const id = orgId();
  await asFounder(page);
  await page.goto(`/o/${id}/locations`);

  for (const [shop, code] of [
    [shopA, 'LDN-01'],
    [shopB, ''],
  ] as const) {
    await page.getByLabel('Listing', { exact: true }).selectOption(shop.id);
    if (code !== '') await fillChecked(page, 'Store code', code);
    await page.getByRole('button', { name: 'Add location' }).click();
    await expect(
      page
        .getByTestId('organization-location')
        .filter({ hasText: shop.name })
        .filter({ visible: true }),
    ).toBeVisible();
  }

  // A store code for the second, through the row's own form.
  const rowB = page
    .getByTestId('organization-location')
    .filter({ hasText: shopB.name })
    .filter({ visible: true });
  await expect(async () => {
    await rowB.getByLabel('Store code', { exact: true }).fill('LDS-07');
    await expect(rowB.getByLabel('Store code', { exact: true })).toHaveValue('LDS-07');
  }).toPass();
  await rowB.getByRole('button', { name: 'Save code' }).click();
  await expect(page.getByText('Store code saved.').filter({ visible: true })).toBeVisible();

  const locations = await readAs<{
    items: { businessId: string; storeCode: string | null; status: string }[];
  }>(founder, `/organizations/${id}/locations`);
  expect(
    locations.items.map((row) => [row.businessId, row.storeCode, row.status]).toSorted(),
  ).toEqual(
    [
      [shopA.id, 'LDN-01', 'active'],
      [shopB.id, 'LDS-07', 'active'],
    ].toSorted(),
  );
  await axe(page);
});

test('groups some locations, and grants and revokes a role at the group', async ({ page }) => {
  const { founder, teammate, shopA } = need();
  const id = orgId();
  await asFounder(page);
  await page.goto(`/o/${id}/groups`);
  await fillChecked(page, 'Name', 'North');
  await page.getByRole('button', { name: 'Create group' }).click();
  const card = page
    .getByTestId('location-group')
    .filter({ hasText: 'North' })
    .filter({ visible: true });
  await expect(card).toBeVisible();
  await card.getByLabel(shopA.name, { exact: true }).check();
  await card.getByRole('button', { name: 'Save locations' }).click();
  await expect(async () => {
    const groups = await readAs<{ items: { id: string; name: string; businessIds: string[] }[] }>(
      founder,
      `/organizations/${id}/location-groups`,
    );
    expect(groups.items.map((group) => [group.name, group.businessIds])).toEqual([
      ['North', [shopA.id]],
    ]);
  }).toPass();
  await axe(page);

  await page.goto(`/o/${id}/team`);
  // The founder is the last Owner at the organization: no revoke button, a sentence instead.
  await expect(page.getByText(/keeps at least one Owner/u)).toBeVisible();
  await fillChecked(page, 'Account id', teammate.userId);
  await page.getByLabel('Role', { exact: true }).selectOption('business.analyst');
  await page.getByLabel('Where', { exact: true }).selectOption({ label: 'Group: North' });
  await page.getByRole('button', { name: 'Grant', exact: true }).click();
  const grant = page
    .getByTestId('organization-grant')
    .filter({ hasText: teammate.userId })
    .filter({ visible: true });
  await expect(grant).toBeVisible();
  const team = await readAs<{
    items: { userId: string; role: string; locationGroupId: string | null }[];
  }>(founder, `/organizations/${id}/team`);
  expect(team.items.find((row) => row.userId === teammate.userId)).toMatchObject({
    role: 'business.analyst',
    locationGroupId: expect.any(String),
  });
  await axe(page);

  await grant.getByRole('button', { name: /^Revoke/u }).click();
  await expect(grant).toHaveCount(0);
  const after = await readAs<{ items: { userId: string }[] }>(founder, `/organizations/${id}/team`);
  expect(after.items.some((row) => row.userId === teammate.userId)).toBe(false);
});

test('a bulk upload is refused at the plan, then dry-runs, shows its problems by record and column, and applies', async ({
  page,
}) => {
  const { founder, shopA } = need();
  const id = orgId();
  await asFounder(page);
  await page.goto(`/o/${id}/bulk`);
  const csv = 'location,website\nLDN-01,https://soho.example\nNOPE-99,https://nowhere.example\n';

  await page.getByLabel('Or paste the CSV', { exact: true }).fill(csv);
  await page.getByRole('button', { name: 'Check the file' }).click();
  await expect(page.getByText(/plan that grants it/u)).toBeVisible();

  await setDefaultPlanCell(BULK, true, [founder.userId]);
  await expect(async () => {
    await page.getByLabel('Or paste the CSV', { exact: true }).fill(csv);
    await expect(page.getByLabel('Or paste the CSV', { exact: true })).toHaveValue(csv);
  }).toPass();
  await page.getByRole('button', { name: 'Check the file' }).click();
  await page.waitForURL(new RegExp(`/o/${id}/bulk/[0-9a-f-]{36}$`, 'u'));
  await axe(page);

  // Record 3 (the header is record 1) names a location the organization does not have.
  const problems = page.getByRole('table', { name: 'Problems' });
  await expect(problems.getByRole('row').filter({ hasText: 'location' })).toContainText('3');
  await expect(page.getByRole('table', { name: 'Rows ready to apply' })).toContainText('LDN-01');

  await page.getByRole('button', { name: 'Apply 1 row' }).click();
  await expect(page.getByTestId('import-result').filter({ visible: true })).toContainText(
    'Applied',
  );
  const importId = page.url().split('/').at(-1) ?? '';
  const stored = await readAs<{
    status: string;
    results: { businessId: string; outcome: string }[];
  }>(founder, `/organizations/${id}/imports/${importId}`);
  expect(stored.status).toBe('applied');
  expect(stored.results).toEqual([
    expect.objectContaining({ businessId: shopA.id, outcome: 'applied' }),
  ]);
  // An applied upload offers nothing more.
  await expect(page.getByRole('button', { name: /^Apply/u })).toHaveCount(0);
});

test('a listing leaves on its own, from its team page', async ({ page }) => {
  const { founder, shopB } = need();
  const id = orgId();
  await asFounder(page);
  await page.goto(`/b/${shopB.id}/team`);
  await expect(page.getByTestId('listing-organization')).toContainText(ORGANIZATION_NAME);
  await page.getByLabel('Take this listing out of the organization', { exact: true }).check();
  await page.getByRole('button', { name: 'Leave the organization' }).click();
  // The form is gone with the membership; the panel's new sentence is the answer.
  await expect(
    page.getByText(/This listing is in no organization/u).filter({ visible: true }),
  ).toBeVisible();
  const locations = await readAs<{ items: { businessId: string; status: string }[] }>(
    founder,
    `/organizations/${id}/locations`,
  );
  expect(locations.items.find((row) => row.businessId === shopB.id)?.status).toBe('left');
});

test('closing takes a confirmation, then the organization is gone from the picker', async ({
  page,
}) => {
  need();
  const id = orgId();
  await asFounder(page);
  await page.goto(`/o/${id}/manage`);
  await axe(page);
  await page.getByRole('button', { name: 'Close organization' }).click();
  await expect(page.getByText(/Tick the box to confirm/u)).toBeVisible();
  expect((await organizationRow(ORGANIZATION_NAME))?.status).toBe('active');

  await page.getByLabel('I understand that closing cannot be undone', { exact: true }).check();
  await page.getByRole('button', { name: 'Close organization' }).click();
  await page.waitForURL(/\/$/u);
  expect((await organizationRow(ORGANIZATION_NAME))?.status).toBe('closed');
  await expect(page.getByRole('link', { name: ORGANIZATION_NAME })).toHaveCount(0);
});
