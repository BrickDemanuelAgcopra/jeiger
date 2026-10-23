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

import { API_REQUIRED, apiIsUp, hydrated } from './support/api';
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
  // on a slower runner (TASK-108g).
  await hydrated(page, `[id="${listing.productSlug}"]`);
  await page.goto('about:blank');

  await expect
    .poll(() => recordedEvents('product.view', listing.productId, since), { timeout: 30_000 })
    .toEqual([{ entityId: listing.productId, properties: { platform: 'web', source: 'feed' } }]);
});

test('the product page counts one product view, with the feed as its source (TASK-132)', async ({
  page,
}) => {
  const since = new Date();
  // `recordedEvents` reads whole UTC hours, so the anchored view the test above
  // recorded is in the bucket: count what is there and expect exactly one more.
  const before = (await recordedEvents('product.view', listing.productId, since)).length;
  // What a masonry card now opens (`HOME-8`): the page's own beacon, the
  // phone's product screen's rule — one `product.view` per visit.
  await page.goto(`/products/${listing.productId}?via=feed`);
  await expect(page.getByRole('heading', { level: 1, name: listing.productName })).toBeVisible();
  await hydrated(page, '[data-slot="product-shop"]');
  await page.goto('about:blank');

  await expect
    .poll(async () => (await recordedEvents('product.view', listing.productId, since)).length, {
      timeout: 20_000,
    })
    .toBe(before + 1);
  const rows = await recordedEvents('product.view', listing.productId, since);
  expect(rows.at(-1)).toEqual({
    entityId: listing.productId,
    properties: { platform: 'web', source: 'feed' },
  });
  // And only one: a page that counted twice (React's double mount) would land a second.
  await page.waitForTimeout(3_000);
  expect(await recordedEvents('product.view', listing.productId, since)).toHaveLength(before + 1);
});
