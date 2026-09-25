/**
 * Analytics in the dashboard (P89 · TASK-089b · `HOME-6`, `ANA-1`; feature
 * map §34 Business dashboard, Organizer / Pro dashboard).
 *
 * - The **owner** reads the business's figures: the planted page views total
 *   and chart, the traffic-source slice, the UTC hour chart, a ratio nothing
 *   can divide drawn as a dash with its sentence, the sources that have not
 *   answered named in words — and, with no plan pricing `analytics.pro`
 *   (q714), a sentence where the export would be rather than a link that 403s.
 * - An **Analyst** on a plan that does price it downloads the CSV.
 * - A **Restaurant Host**, who does not hold `permission.business.analytics`,
 *   gets the sentence naming it.
 * - An **organizer** reads the group's figures over time under Statistics.
 *
 * The rollups are the API integration suite's subject; the figures here are
 * planted as the rollups would have written them (`plantBusinessPageViews`),
 * so the screen is asserted against numbers the spec knows.
 */

import { readFileSync } from 'node:fs';

import { expect, test, type Page } from '@playwright/test';

import { signIn } from './support/dashboard';
import {
  apiAs,
  apiIsUp,
  claimAndApprove,
  cleanUpGroups,
  databaseIsLocal,
  grantBusinessRole,
  analyticsExportCell,
  plantBusinessPageViews,
  promoteToBusiness,
  removePlantedAnalytics,
  setAnalyticsExportCell,
  seedAccount,
  seedCategory,
  seedOrganizer,
  seedStaff,
  seedUnclaimedBusiness,
  STACK_REQUIRED,
  type Account,
  type PlantedAnalytics,
} from './support/fixtures';

const PREFIX = 'p89analytics';

interface Fixtures {
  readonly owner: Account;
  readonly analyst: Account;
  readonly host: Account;
  readonly organizer: Account;
  readonly businessId: string;
  readonly groupId: string;
  readonly planted: PlantedAnalytics;
}

let fixtures: Fixtures | undefined;
/** The `analytics.pro` cell as this spec found it, put back in `afterAll`. */
let exportCell: unknown = null;

/** `n` UTC days before today, `YYYY-MM-DD`. */
function daysAgo(n: number): string {
  return new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
}

function shown(page: Page, testId: string) {
  return page.getByTestId(testId).filter({ visible: true });
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(240_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  const unique = Date.now().toString(36);
  const [owner, analyst, host, operator, reviewer, organizer, category] = await Promise.all([
    seedAccount(PREFIX),
    seedAccount(PREFIX),
    seedAccount(PREFIX),
    seedStaff(PREFIX, 'business_verification'),
    seedStaff(`${PREFIX}rev`, 'super_admin'),
    seedOrganizer(`${PREFIX}org`),
    seedCategory(`${PREFIX}-cat-${unique}`),
  ]);
  const { id: businessId } = await seedUnclaimedBusiness({
    name: `${PREFIX} Noodle Bar ${unique}`,
    slug: `${PREFIX}-noodles-${unique}`,
    categoryId: category.id,
  });
  await claimAndApprove({ claimant: owner, operator, businessId });
  await Promise.all([
    grantBusinessRole({ userId: analyst.userId, businessId, role: 'business.analyst' }),
    grantBusinessRole({ userId: host.userId, businessId, role: 'business.restaurant_host' }),
  ]);

  exportCell = await analyticsExportCell();
  const planted = await plantBusinessPageViews(businessId, [
    { day: daysAgo(2), views: 7, hour: 9 },
    { day: daysAgo(1), views: 5, hour: 14 },
  ]);
  // Before the analyst's first sign-in: the promotion rides the principal.
  await promoteToBusiness(analyst.userId);

  const created = await apiAs(organizer, '/groups', {
    method: 'POST',
    body: {
      name: `${PREFIX} Night Runners ${unique}`,
      slug: `${PREFIX}-runners-${unique}`,
      membershipPolicy: 'open',
      photoRequired: false,
    },
  });
  expect(created.status, await created.clone().text()).toBe(201);
  const { id: groupId } = (await created.json()) as { id: string };
  const decision = await apiAs(reviewer, `/admin/groups/${groupId}/decision`, {
    method: 'POST',
    body: { decision: 'approve', note: 'P89 analytics run' },
  });
  expect(decision.status, await decision.clone().text()).toBeLessThan(300);

  fixtures = { owner, analyst, host, organizer, businessId, groupId, planted };
});

test.afterAll(async () => {
  if (fixtures === undefined) return;
  await removePlantedAnalytics(fixtures.planted);
  await setAnalyticsExportCell(exportCell, [fixtures.owner.userId, fixtures.analyst.userId]);
  await cleanUpGroups(PREFIX);
});

test('the owner reads the figures, a dash where nothing was measured, and no export link', async ({
  page,
}) => {
  test.skip(fixtures === undefined, STACK_REQUIRED);
  const { owner, businessId } = fixtures!;
  // How a fresh database ships: no plan prices the export (q714).
  await setAnalyticsExportCell(null, [owner.userId]);

  await signIn(page, owner);
  await page.goto(`/b/${businessId}/analytics?days=7`);

  await expect(page.getByRole('heading', { level: 1, name: 'Analytics' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Last 7 days' })).toHaveAttribute(
    'aria-current',
    'page',
  );

  // The planted page views: 7 + 5, drawn as a total and a chart of seven days.
  const views = page.locator('[data-metric="business.page_view"]').filter({ visible: true });
  await expect(views.getByTestId('analytics-total')).toHaveText('12');
  await expect(views.getByRole('figure', { name: 'Page views' })).toBeVisible();

  // Nothing can be divided for the ad click-through rate: a dash and why, never 0%.
  const ctr = page.locator('[data-ratio="ads.ctr"]').filter({ visible: true });
  await expect(ctr).toContainText('—');
  await expect(ctr).toContainText('Nothing to divide yet');
  await expect(ctr).not.toContainText('0%');

  // The traffic-source slice and the UTC hour chart.
  await expect(page.getByRole('figure', { name: 'Page views by source' })).toContainText('Search');
  await expect(page.getByRole('figure', { name: 'Page views by source' })).toContainText('12');
  await expect(page.getByRole('figure', { name: 'Page views by hour (UTC)' })).toBeVisible();

  // Sources that have not answered for the whole range are named in words.
  await expect(shown(page, 'analytics-coverage')).toContainText('not measured yet');

  // No plan prices the export here: the sentence, worded by the step, and no link.
  await expect(shown(page, 'analytics-export-upgrade')).toContainText(
    'not part of your current plan',
  );
  await expect(page.getByTestId('analytics-export')).toHaveCount(0);
});

test('an Analyst on a plan that prices it downloads the CSV', async ({ page }) => {
  test.skip(fixtures === undefined, STACK_REQUIRED);
  const { analyst, businessId } = fixtures!;
  // A cell on the shared default plan, set for this test and put back after.
  await setAnalyticsExportCell(true, [analyst.userId]);

  await signIn(page, analyst);
  await page.goto(`/b/${businessId}/analytics?days=7`);

  const link = shown(page, 'analytics-export');
  await expect(link).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
  expect(download.suggestedFilename()).toMatch(/^business-.+-analytics-.+\.csv$/u);
  const path = await download.path();
  const csv = readFileSync(path, 'utf8');
  expect(csv).toContain('business.page_view');
});

test('a Restaurant Host is told which permission the section needs', async ({ page }) => {
  test.skip(fixtures === undefined, STACK_REQUIRED);
  const { host, businessId } = fixtures!;

  await signIn(page, host);
  await page.goto(`/b/${businessId}/analytics`);
  await expect(page.getByText('permission.business.analytics').first()).toBeVisible();
  await expect(page.locator('[data-metric]')).toHaveCount(0);
});

test('an organizer reads the group over time under Statistics', async ({ page }) => {
  test.skip(fixtures === undefined, STACK_REQUIRED);
  const { organizer, groupId } = fixtures!;

  await signIn(page, organizer);
  await page.goto(`/g/${groupId}/statistics?days=30`);

  await expect(page.getByRole('heading', { name: 'Analytics over time' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Last 30 days' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(
    page.locator('[data-metric="group.members"]').filter({ visible: true }),
  ).toBeVisible();
  await expect(
    page.locator('[data-ratio="rsvp.no_show_rate"]').filter({ visible: true }),
  ).toContainText('—');
});
