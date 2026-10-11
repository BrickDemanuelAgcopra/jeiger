/**
 * P29 acceptance criterion: **search filter combinations.**
 *
 * The property being tested is not "the filter narrows the list" — `apps/api`'s
 * OpenSearch integration suite proves that against a real index. It is that
 * **the URL and the query stay the same thing**: every chip writes a parameter,
 * every parameter comes back as a chip, and a link somebody sends reproduces
 * the search they were looking at.
 *
 * That is the property a filter panel breaks silently. A chip that sets state
 * without writing the URL looks identical until somebody presses Back.
 */

import { expect, test } from '@playwright/test';

import { API_REQUIRED, apiIsUp } from './support/api';
import {
  cleanUp,
  DATABASE_REQUIRED,
  databaseIsLocal,
  reindexBusinesses,
  seedListing,
  type SeededListing,
} from './support/fixtures';

const PREFIX = 'p29search';

let listing: SeededListing;

test.describe('search', () => {
  test.beforeAll(async () => {
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);

    await cleanUp(PREFIX);
    listing = await seedListing({ prefix: PREFIX, open: true });
    // A row inserted by SQL emits no `business.updated`, so the indexer never
    // sees it; the operator's rebuild puts it in `business_index` (TASK-108h).
    reindexBusinesses();
  });

  test.afterAll(async () => {
    if (await databaseIsLocal()) await cleanUp(PREFIX);
  });

  test('renders the panel and the result count server-side', async ({ page }) => {
    await page.goto('/search');

    await expect(page.getByRole('heading', { level: 1, name: 'Search' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Filters' })).toBeVisible();
    // The count is announced, because a filter change replaces the list beneath
    // somebody who may not be looking at it.
    await expect(page.getByText(/result/iu).first()).toBeVisible();
  });

  test('a chip writes its parameter into the URL', async ({ page }) => {
    await page.goto('/search');

    await page.getByRole('button', { name: 'Open now' }).click();
    await expect(page).toHaveURL(/openNow=true/u);

    // And pressing it again removes it, rather than setting `false`.
    await page.getByRole('button', { name: 'Open now' }).click();
    await expect(page).not.toHaveURL(/openNow/u);
  });

  test('combines filters, and each one is a separate parameter', async ({ page }) => {
    await page.goto('/search');

    /*
     * One `toHaveURL` per chip, because each navigation is a `startTransition`
     * and `page.url()` reads the address bar *now* — a third click issued before
     * the second landed would build its next URL from a stale one, which is
     * also exactly what a fast human does and what this has to keep working for.
     */
    await page.getByRole('button', { name: 'Open now' }).click();
    await expect(page).toHaveURL(/openNow=true/u);

    await page.getByRole('button', { name: 'Places' }).click();
    await expect(page).toHaveURL(/types=business/u);

    await page.getByRole('button', { name: 'Price level 2 of 4' }).click();
    await expect(page).toHaveURL(/priceLevels=2/u);

    const url = new URL(page.url());
    expect(url.searchParams.get('openNow')).toBe('true');
    expect(url.searchParams.getAll('types')).toContain('business');
    expect(url.searchParams.getAll('priceLevels')).toContain('2');
  });

  test('renders a URL’s filters as pressed chips — the round trip, in a browser', async ({
    page,
  }) => {
    await page.goto('/search?openNow=true&types=business&priceLevels=2&sort=rating');

    await expect(page.getByRole('button', { name: 'Open now' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByRole('button', { name: 'Places' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByRole('button', { name: 'Highest rated' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  test('clearing keeps the query text and drops the filters', async ({ page }) => {
    await page.goto('/search?q=izakaya&openNow=true&types=business');

    await page.getByRole('button', { name: /Clear \d+ filters/u }).click();
    await expect(page).not.toHaveURL(/openNow/u);

    const url = new URL(page.url());
    expect(url.searchParams.get('q')).toBe('izakaya');
    expect(url.searchParams.get('openNow')).toBeNull();
    expect(url.searchParams.get('types')).toBeNull();
  });

  test('says so when it ignored a parameter it could not read', async ({ page }) => {
    // A filter that silently did nothing is indistinguishable from one that
    // matched everything.
    await page.goto('/search?minRating=banana');

    await expect(page.getByText(/were ignored/u)).toBeVisible();
  });

  test('finds a seeded listing by name', async ({ page }) => {
    // Until TASK-108h this skipped whenever the page showed no result, and in
    // CI it always did: the fixture was never indexed (see `beforeAll`), so a
    // broken search read as a skip. The rebuilt index can still take a refresh
    // interval to answer, so the page is reloaded until it does.
    const result = page.getByRole('link', { name: listing.name });
    await expect
      .poll(
        async () => {
          await page.goto(`/search?q=${encodeURIComponent(listing.name)}`);
          return result.count();
        },
        { timeout: 30_000 },
      )
      .toBeGreaterThan(0);

    await expect(result.first()).toBeVisible();
  });

  test('a map-bounded search is a link', async ({ page }) => {
    // "Search this area" is the only control that writes a viewport, and the
    // whole point of writing it to the URL is that the result can be sent.
    await page.goto('/search?north=51.6&south=51.4&east=0.1&west=-0.3');

    const url = new URL(page.url());
    expect(url.searchParams.get('north')).toBe('51.6');
    expect(url.searchParams.get('west')).toBe('-0.3');
  });

  test('is not indexed, because every filter combination is the same content', async ({ page }) => {
    await page.goto('/search');

    const robots = page.locator('meta[name="robots"]');
    await expect(robots).toHaveAttribute('content', /noindex/u);
    // `follow` stays on: the listings *are* worth indexing, and a crawler
    // reaches them through the results.
    await expect(robots).toHaveAttribute('content', /(?<!no)follow/u);
  });
});
