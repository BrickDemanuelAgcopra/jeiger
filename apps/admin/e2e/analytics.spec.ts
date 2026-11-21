/**
 * §40 ▸ Analytics (P89 · TASK-089c · `ANA-1`, `CS-9`, `MON-5`, `HOME-6`).
 *
 * - **Link check**: the section landing, every console the nav names and
 *   Home Feed ▸ Card Actions render for the **Analytics** role — a heading,
 *   the range links, figures or the coverage notice, and no error boundary.
 * - A business's page views, **planted** as the rollups would write them under
 *   a subject no listing has: the Business console, narrowed to it, totals
 *   them; its "who led" list names it by id and says the owner does not
 *   publish it; the row narrows the console; the CSV carries the metric.
 * - The Dashboard's usage and revenue tiles read the same read models.
 * - A **Trust & Safety** operator, who does not hold
 *   `permission.analytics.view`, is told so rather than shown zeros.
 */

/* oxlint-disable no-await-in-loop -- one tab visits one page at a time; parallel
   navigations would race each other on the same page object. */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { expect, test, type Cookie, type Page } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  apiIsUp,
  cleanUpAccounts,
  databaseIsLocal,
  plantPageViews,
  relaxInternalMfa,
  removePlantedFacts,
  restoreInternalMfa,
  seedStaff,
  STACK_REQUIRED,
  type PlantedFacts,
} from './support/fixtures';

const PREFIX = 'p89analytics';

const CONSOLES = [
  ['/analytics/platform', 'Platform'],
  ['/analytics/consumer', 'Consumer'],
  ['/analytics/business', 'Business'],
  ['/analytics/organizer', 'Organizer'],
  ['/analytics/dating', 'Dating'],
  ['/analytics/events-rps', 'Events & RPS'],
  ['/analytics/revenue', 'Revenue'],
  ['/analytics/geographic', 'Geographic'],
] as const;

let analyst: readonly Cookie[] = [];
let outsider: readonly Cookie[] = [];
let planted: PlantedFacts | undefined;
let ready = false;

function daysAgo(n: number): string {
  return new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
}

async function expectNoErrorBoundary(page: Page): Promise<void> {
  await expect(page.getByText(/something went wrong/iu)).toHaveCount(0);
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  await relaxInternalMfa();
  analyst = await sessionCookies(browser, await seedStaff({ prefix: PREFIX, role: 'analytics' }));
  outsider = await sessionCookies(
    browser,
    await seedStaff({ prefix: PREFIX, role: 'trust_safety' }),
  );
  planted = await plantPageViews(randomUUID(), [
    { day: daysAgo(2), views: 900_000 },
    { day: daysAgo(1), views: 99_999 },
  ]);
  ready = true;
});

test.afterAll(async () => {
  if (!ready) return;
  await removePlantedFacts(planted);
  await restoreInternalMfa();
  await cleanUpAccounts(PREFIX);
});

test.beforeEach(() => {
  test.skip(!ready, STACK_REQUIRED);
});

test('every Analytics console renders for the Analytics role', async ({ page }) => {
  // Ten page loads in one test: 30 s for all of them ran out on a loaded CI box
  // (run 44830676609), so it gets 6 s per page instead.
  test.setTimeout((CONSOLES.length + 2) * 6_000);
  await useSession(page, analyst);

  await page.goto('/analytics');
  await expect(page.getByRole('heading', { level: 1, name: 'Analytics' })).toBeVisible();
  for (const [, label] of CONSOLES) {
    await expect(page.getByRole('link', { name: label, exact: true }).first()).toBeVisible();
  }

  for (const [path, label] of CONSOLES) {
    await page.goto(`${path}?days=7`);
    await expect(page.getByRole('heading', { level: 1, name: label })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Last 7 days' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(page.locator('[data-metric]').first()).toBeVisible();
    await expectNoErrorBoundary(page);
  }

  await page.goto('/home-feed/card-actions-likes-wishlists-ratings-gifts');
  await expect(page.getByRole('heading', { level: 2, name: 'Over time' })).toBeVisible();
  await expect(page.locator('[data-metric="product.view"]')).toBeVisible();
  await expectNoErrorBoundary(page);
});

test('a planted business is totalled, named honestly, narrowed to and exported', async ({
  page,
}) => {
  const subjectId = planted!.subjectId;
  await useSession(page, analyst);

  await page.goto('/analytics/business?days=7');
  const leaders = page
    .getByRole('table', { name: 'Most-viewed businesses' })
    .filter({ visible: true });
  const row = leaders.getByRole('row').filter({ hasText: subjectId });
  await expect(row).toContainText('(not published)');
  await expect(row).toContainText('999,999');

  // The row narrows the console to that business.
  await row.getByRole('link').click();
  await expect(page).toHaveURL(new RegExp(`subjectId=${subjectId}`, 'u'));
  await expect(page.getByText(`Narrowed to ${subjectId}.`)).toBeVisible();
  const views = page.locator('[data-metric="business.page_view"]').filter({ visible: true });
  await expect(views.getByTestId('analytics-total')).toHaveText('999,999');
  // Nothing else was measured for it: a dash for a rate, never 0%.
  await expect(page.locator('[data-ratio="ads.ctr"]').filter({ visible: true })).toContainText('—');

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('analytics-export').filter({ visible: true }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(
    new RegExp(`^analytics-admin-business-${subjectId}-.+\\.csv$`, 'u'),
  );
  expect(readFileSync(await download.path(), 'utf8')).toContain('business.page_view');
});

test('the Dashboard shows usage and revenue from the read models', async ({ page }) => {
  await useSession(page, analyst);
  await page.goto('/');
  const tiles = page.getByTestId('usage-and-revenue');
  await expect(tiles).toBeVisible();
  await expect(tiles.locator('[data-metric="users.mau"]')).toBeVisible();
  await expect(tiles.locator('[data-metric="rps.games_decided"]')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open Analytics' })).toBeVisible();
});

test('an operator without permission.analytics.view is told so, not shown zeros', async ({
  page,
}) => {
  await useSession(page, outsider);
  await page.goto('/analytics/platform');
  await expect(
    page.getByText('You do not hold the permission this section reads with.').first(),
  ).toBeVisible();
  await expect(page.locator('[data-metric]')).toHaveCount(0);
});
