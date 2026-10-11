/**
 * The web's analytics beacon, end to end (P89 · TASK-089b · `ANA-1`,
 * `HOME-6`; feature map §34 "page views … website clicks … traffic source").
 *
 * A signed-out visitor — a page view is counted whoever reads it — opens a
 * listing from a search link, follows its website link, and leaves; then opens
 * the products tab from a feed link anchored at one product, and leaves. Each
 * departure is the page-hide flush, and the assertion is the **stored row**:
 * the event, the subject, the closed traffic source and `platform: web`, with
 * nothing about the visitor (P83d's rule: assert what the server stored).
 */

import { expect, test } from '@playwright/test';

import { API_REQUIRED, apiIsUp } from './support/api';
import { CASSANDRA_REQUIRED, cassandraIsLocal, recordedEvents } from './support/analytics';
import {
  cleanUp,
  DATABASE_REQUIRED,
  databaseIsLocal,
  seedListing,
  type SeededListing,
} from './support/fixtures';

const PREFIX = 'p89beacon';

let listing: SeededListing;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.skip(!(await apiIsUp()), API_REQUIRED);
  test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);
  test.skip(!cassandraIsLocal(), CASSANDRA_REQUIRED);
  await cleanUp(PREFIX);
  listing = await seedListing({ prefix: PREFIX, open: true });
});

test.afterAll(async () => {
  if (!(await databaseIsLocal())) return;
  await cleanUp(PREFIX);
});

test('a listing opened from search counts a page view and a website click when the page hides', async ({
  page,
}) => {
  const since = new Date();
  await page.goto(`/biz/${listing.slug}?via=search`);
  await expect(page.getByRole('heading', { level: 1, name: listing.name })).toBeVisible();

  // The header's website link opens a new tab; the click is what is counted.
  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    page.getByRole('link', { name: 'example.test' }).first().click(),
  ]);
  await popup.close();

  // Leaving is the page hide that sends the queue.
  await page.goto('about:blank');

  await expect
    .poll(() => recordedEvents('business.page_view', listing.businessId, since), {
      timeout: 30_000,
    })
    .toEqual([{ entityId: listing.businessId, properties: { platform: 'web', source: 'search' } }]);
  await expect
    .poll(() => recordedEvents('business.website_click', listing.businessId, since), {
      timeout: 30_000,
    })
    .toHaveLength(1);
});

test('a product a feed link anchored counts a product view with the feed as its source', async ({
  page,
}) => {
  const since = new Date();
  await page.goto(`/biz/${listing.slug}/products?via=feed#${listing.productSlug}`);
  await expect(page.getByText(listing.productName).first()).toBeVisible();
  // The name is server-rendered, so it is visible before React hydrates and
  // the beacon's effect queues the view; leaving at once left nothing to send
  // on a slower runner (TASK-108g). Idle network is hydration done.
  await page.waitForLoadState('networkidle');
  await page.goto('about:blank');

  await expect
    .poll(() => recordedEvents('product.view', listing.productId, since), { timeout: 30_000 })
    .toEqual([{ entityId: listing.productId, properties: { platform: 'web', source: 'feed' } }]);
});
