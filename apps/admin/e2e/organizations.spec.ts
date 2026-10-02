/* oxlint-disable no-await-in-loop -- each iteration drives the same browser tab, in order. */
/**
 * P101f's acceptance: §40 Enterprise & Networks ▸ Brands/Organizations,
 * ▸ Locations and ▸ Bulk as a Super Admin and the Read-only Auditor use them
 * (TASK-101f · "Playwright; a11y").
 *
 * The list reads every organization by status; an organization's page reads
 * its locations, routing and uploads and suspends and reinstates it with a
 * note — each decision asserted in the stored row and in `admin_audit`; the
 * Locations and Bulk nodes read one organization chosen from the list; the
 * Auditor reads every page and decides nothing. axe on each page
 * (`color-contrast` tracked separately since P28).
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Cookie, type Page } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  apiIsUp,
  cleanUpAccounts,
  cleanUpOrganizations,
  databaseIsLocal,
  organizationDecisionAudits,
  organizationRow,
  relaxInternalMfa,
  restoreInternalMfa,
  seedConsumer,
  seedOrganization,
  seedStaff,
  STACK_REQUIRED,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 'p101forg';
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

let admin: StaffAccount | undefined;
let auditor: StaffAccount | undefined;
let organization: Awaited<ReturnType<typeof seedOrganization>> | undefined;
let adminSession: readonly Cookie[] = [];
let auditorSession: readonly Cookie[] = [];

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
  organization = await seedOrganization({ prefix: PREFIX, ownerId: founder.userId });

  adminSession = await sessionCookies(browser, admin);
  auditorSession = await sessionCookies(browser, auditor);
});

test.afterAll(async () => {
  if (!(await databaseIsLocal())) return;
  await cleanUpOrganizations(PREFIX);
  await cleanUpAccounts(PREFIX);
  await restoreInternalMfa();
});

function organizationPath(): string {
  return `/enterprise-networks/brands-organizations/${organization?.id ?? ''}`;
}

async function axe(page: Page, what: string): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(TAGS)
    .disableRules(['color-contrast'])
    .analyze();
  expect(results.violations, `${what}: ${JSON.stringify(results.violations, null, 2)}`).toEqual([]);
}

async function decide(page: Page, button: string, landed: string, note?: string): Promise<void> {
  const form = page.getByRole('form', { name: 'Decide on this organization' });
  if (note !== undefined) {
    const field = form.getByLabel('Note to the organization’s team', { exact: true });
    await expect(async () => {
      await field.fill(note);
      await expect(field).toHaveValue(note);
    }).toPass();
  }
  await form.getByRole('button', { name: button, exact: true }).click();
  await expect(
    page.getByText(
      `Decided: the organization is now ${landed}. The decision and its note are in the audit log.`,
      { exact: true },
    ),
  ).toBeVisible({ timeout: 30_000 });
}

test('the list reads every organization by status, and its page reads its locations', async ({
  page,
}) => {
  test.skip(admin === undefined || organization === undefined, STACK_REQUIRED);
  await useSession(page, adminSession);

  await page.goto('/enterprise-networks');
  await expect(
    page.getByRole('link', { name: 'Brands/Organizations', exact: true }).first(),
  ).toBeVisible();
  await axe(page, 'the section');

  await page.goto('/enterprise-networks/brands-organizations');
  await expect(page.getByRole('heading', { name: 'Brands/Organizations', level: 1 })).toBeVisible();
  const list = page.getByRole('table', { name: /Organizations — active/u });
  await expect(list.getByRole('row').filter({ hasText: organization?.name ?? '' })).toContainText(
    '1',
  );
  // The switches are explained with their stored state, and the row limits have their editor.
  await expect(page.getByText('enterprise_organizations', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'enterprise.import_max_rows', exact: true }),
  ).toBeVisible();
  await axe(page, 'the list');

  await list.getByRole('link', { name: organization?.name ?? '' }).click();
  await page.waitForURL(`**${organizationPath()}`);
  const locations = page.getByRole('table', { name: 'The organization’s locations' });
  await expect(
    locations.getByRole('row').filter({ hasText: organization?.shops[0]?.name ?? '' }),
  ).toContainText('LDN-01');
  await expect(
    locations.getByRole('row').filter({ hasText: organization?.shops[1]?.name ?? '' }),
  ).toContainText('left');
  await expect(page.getByText(/No rules saved/u)).toBeVisible();
  // Active: suspend only.
  const form = page.getByRole('form', { name: 'Decide on this organization' });
  await expect(form.getByRole('button', { name: 'Suspend', exact: true })).toBeVisible();
  await expect(form.getByRole('button', { name: 'Reinstate', exact: true })).toHaveCount(0);
  await axe(page, 'one organization');
});

test('suspends with a note and reinstates — each stored and audited', async ({ page }) => {
  test.skip(admin === undefined || organization === undefined, STACK_REQUIRED);
  test.setTimeout(120_000);
  const id = organization?.id ?? '';
  await useSession(page, adminSession);
  await page.goto(organizationPath());

  await decide(page, 'Suspend', 'suspended', 'Counterfeit listings — p101f');
  expect(await organizationRow(id)).toEqual({
    status: 'suspended',
    decisionNote: 'Counterfeit listings — p101f',
    decidedBy: admin?.userId,
  });
  await expect(page.getByText('Counterfeit listings — p101f', { exact: true })).toBeVisible();

  await page.goto('/enterprise-networks/brands-organizations?queue=suspended');
  await expect(
    page
      .getByRole('table', { name: /Organizations — suspended/u })
      .getByRole('link', { name: organization?.name ?? '' }),
  ).toBeVisible();

  await page.goto(organizationPath());
  await decide(page, 'Reinstate', 'active');
  expect((await organizationRow(id))?.status).toBe('active');
  expect(await organizationDecisionAudits(id)).toBe(2);
});

test('Locations and Bulk read one organization chosen from the list', async ({ page }) => {
  test.skip(admin === undefined || organization === undefined, STACK_REQUIRED);
  await useSession(page, adminSession);

  await page.goto('/enterprise-networks/locations');
  await expect(page.getByText('Choose an organization to see its locations.')).toBeVisible();
  await page.getByLabel('Organization', { exact: true }).selectOption(organization?.id ?? '');
  await page.getByRole('button', { name: 'Show', exact: true }).click();
  await page.waitForURL(/organizationId=/u);
  await expect(
    page.getByRole('table', { name: 'Locations' }).getByRole('row').filter({ hasText: 'LDN-01' }),
  ).toBeVisible();
  await axe(page, 'locations');

  await page.goto(`/enterprise-networks/bulk?organizationId=${organization?.id ?? ''}`);
  const uploads = page.getByRole('table', { name: 'Uploads' });
  await expect(uploads.getByRole('row')).toHaveCount(2);
  await expect(uploads.getByRole('row').nth(1)).toContainText('validated');
  await expect(page.getByText(/location, description, phone/u)).toBeVisible();
  await axe(page, 'bulk');
});

test('the Read-only Auditor reads every page and decides nothing', async ({ page }) => {
  test.skip(auditor === undefined || organization === undefined, STACK_REQUIRED);
  await useSession(page, auditorSession);

  await page.goto(organizationPath());
  await expect(
    page.getByRole('heading', { name: organization?.name ?? '', level: 1 }),
  ).toBeVisible();
  await expect(
    page.getByText(
      'Suspending or reinstating an organization needs permission.enterprise.manage.',
      {
        exact: true,
      },
    ),
  ).toBeVisible();
  await expect(page.getByRole('form', { name: 'Decide on this organization' })).toHaveCount(0);
  await page.goto(`/enterprise-networks/locations?organizationId=${organization?.id ?? ''}`);
  await expect(page.getByRole('table', { name: 'Locations' })).toBeVisible();
});
