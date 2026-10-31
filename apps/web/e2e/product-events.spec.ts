/**
 * TASK-132b · "Events with this product" on the product page (`HOME-8`,
 * `HOME-4`; `GET /products/:id/events`).
 *
 * A published Meetup themed on the product is listed, signed out, and its card
 * links to `/events/:id`; a draft themed on the same product is not. Which
 * events a viewer may see (private groups, cancelled, Date Events) is the
 * integration suite's (`product-events.integration.test.ts`); this proves the
 * page draws what the API answers and the link goes where it says.
 *
 * No flag: the section reads public events and ships on. Needs api-core and a
 * local database.
 */

import { expect, test } from '@playwright/test';

import { API_REQUIRED, apiIsUp, hydrated } from './support/api';
import {
  cleanUp,
  cleanUpEvents,
  DATABASE_REQUIRED,
  databaseIsLocal,
  plantThemedEvent,
  seedListing,
  type SeededListing,
} from './support/fixtures';

const PREFIX = 'p132bevt';

let listing: SeededListing;
let published: string;
const PUBLISHED_TITLE = `${PREFIX} Pottery evening`;
const DRAFT_TITLE = `${PREFIX} Glaze night draft`;

test.describe('the product page’s events', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);

    await cleanUpEvents(PREFIX);
    await cleanUp(PREFIX);
    listing = await seedListing({ prefix: PREFIX, open: true });
    published = await plantThemedEvent({
      productId: listing.productId,
      title: PUBLISHED_TITLE,
      status: 'published',
    });
    await plantThemedEvent({ productId: listing.productId, title: DRAFT_TITLE, status: 'draft' });
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await cleanUpEvents(PREFIX);
    await cleanUp(PREFIX);
  });

  test('lists a published Meetup themed on the product and links to its page', async ({ page }) => {
    await page.goto(`/products/${listing.productId}`);
    const section = page.locator('#product-events');
    await expect(
      section.getByRole('heading', { level: 2, name: 'Events with this product' }),
    ).toBeVisible();

    const list = section.getByTestId('product-events');
    const card = list.getByRole('link', { name: new RegExp(PUBLISHED_TITLE, 'u') });
    await expect(card).toHaveAttribute('href', `/events/${published}`);
    await expect(list.getByText(DRAFT_TITLE)).toHaveCount(0);

    await hydrated(page, '#product-events a');
    await card.click();
    await page.waitForURL(new RegExp(`/events/${published}$`, 'u'));
  });
});
