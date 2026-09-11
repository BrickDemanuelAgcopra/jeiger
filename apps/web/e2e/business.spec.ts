/**
 * P29 acceptance criterion: **business page SSR with correct open/closed.**
 *
 * "SSR" is the substance of it. The state has to be in the **first byte** —
 * correct for a crawler, correct with scripting off, and correct before any
 * hydration — so these assertions are made against the HTML the server sent
 * rather than against the page after React has run.
 *
 * Two listings are seeded, one open all week and one closed all week, for the
 * reason `seedListing` records: a listing whose hours happened to straddle the
 * moment the suite runs would assert nothing.
 */

/* oxlint-disable no-await-in-loop -- each assertion runs against the same page
   object, so the awaits are sequential by necessity: `Promise.all` would race
   several queries against one browser tab. The same reason `a11y.spec.ts`
   records. */

import { expect, test } from '@playwright/test';

import { API_REQUIRED, apiIsUp } from './support/api';
import {
  cleanUp,
  DATABASE_REQUIRED,
  databaseIsLocal,
  seedListing,
  type SeededListing,
} from './support/fixtures';

const OPEN_PREFIX = 'p29open';
const CLOSED_PREFIX = 'p29shut';

let open: SeededListing;
let closed: SeededListing;

test.describe('a business listing', () => {
  test.beforeAll(async () => {
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);

    await cleanUp(OPEN_PREFIX);
    await cleanUp(CLOSED_PREFIX);
    open = await seedListing({ prefix: OPEN_PREFIX, open: true });
    closed = await seedListing({ prefix: CLOSED_PREFIX, open: false });
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await cleanUp(OPEN_PREFIX);
    await cleanUp(CLOSED_PREFIX);
  });

  test('says "Open" in the server-rendered HTML', async ({ page, request }) => {
    // Fetched rather than rendered: this asserts what the *server sent*, which
    // is what a crawler and a scripting-disabled browser get.
    const response = await request.get(`/biz/${open.slug}`);
    const html = await response.text();

    expect(response.status()).toBe(200);
    expect(html).toContain('data-state="open"');

    // And the same state after hydration, so the two agree.
    await page.goto(`/biz/${open.slug}`);
    await expect(
      page.locator('[data-slot="open-state"], [data-state="open"]').first(),
    ).toBeVisible();
  });

  test('says "Closed" for a listing with no hours', async ({ request }) => {
    const html = await (await request.get(`/biz/${closed.slug}`)).text();

    expect(html).toContain('data-state="closed"');
    expect(html).not.toContain('data-state="open"');
  });

  test('carries LocalBusiness JSON-LD with a nonce', async ({ page, request }) => {
    await page.goto(`/biz/${open.slug}`);

    const block = page.locator('script[type="application/ld+json"]');
    await expect(block).toHaveCount(1);

    const payload = JSON.parse((await block.textContent()) ?? '{}') as Record<string, unknown>;
    expect(payload['@type']).toBe('LocalBusiness');
    expect(payload['name']).toBe(open.name);
    expect(payload['telephone']).toBe('+442079460000');
    // The weekly hours, which is what a rich result actually renders.
    expect(payload['openingHoursSpecification']).toBeDefined();

    /*
     * The nonce is asserted against the **server's HTML**, not the live DOM.
     *
     * HTML's nonce-hiding rule clears the `nonce` content attribute once a
     * browser has captured it into the element's internal slot, so
     * `getAttribute('nonce')` answers `""` on a page that is perfectly nonced —
     * which is a test that fails on correct behaviour. What the app controls is
     * what it sent, and that reads the same in every browser.
     */
    const html = await (await request.get(`/biz/${open.slug}`)).text();
    const tag = /<script(?<attributes>[^>]*application\/ld\+json[^>]*)>/u.exec(html);

    expect(tag?.groups?.['attributes'], 'no JSON-LD script tag in the server HTML').toBeDefined();
    // Matched on the attribute list rather than on a fixed order: React emits
    // `type` before `nonce`, and a regex that assumed either order would be
    // asserting React's serialiser rather than this app's markup.
    expect(tag?.groups?.['attributes']).toMatch(/nonce="[^"]+"/u);
  });

  test('withholds the rating from JSON-LD while the page withholds it too', async ({ page }) => {
    // `REV-1` hides an aggregate below `review.min_reviews_for_display`.
    // Publishing a number the page declines to show would be structured data
    // that contradicts the visible content.
    await page.goto(`/biz/${open.slug}`);

    const payload = JSON.parse(
      (await page.locator('script[type="application/ld+json"]').textContent()) ?? '{}',
    ) as Record<string, unknown>;

    expect(payload['aggregateRating']).toBeUndefined();
    await expect(page.getByText('No rating yet')).toBeVisible();
  });

  test('has a canonical URL from the configured site, not the Host header', async ({ page }) => {
    // A canonical tag built from `Host` is how a listing ends up declaring
    // itself canonical at somebody else's domain.
    await page.goto(`/biz/${open.slug}`);

    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      'href',
      new RegExp(`/biz/${open.slug}$`, 'u'),
    );
  });

  test('renders only the BIZ-5 actions this listing supports', async ({ page }) => {
    await page.goto(`/biz/${open.slug}`);

    const actions = page.getByRole('list', { name: 'Things you can do here' });

    // The listing carries a phone, a website and a pin.
    await expect(actions.getByRole('link', { name: 'Call' })).toBeVisible();
    await expect(actions.getByRole('link', { name: 'Website' })).toBeVisible();
    await expect(actions.getByRole('link', { name: 'Directions' })).toBeVisible();
    await expect(actions.getByRole('link', { name: 'View products' })).toBeVisible();

    /*
     * And none of the five the taxonomy answers for: `TAX-3` seeds no
     * attributes, so nothing on the wire says this listing takes reservations.
     * A button that opened a flow the platform cannot complete would be worse
     * than its absence.
     */
    for (const name of ['Reserve', 'Order', 'Request a quote', 'Book', 'Join waitlist']) {
      await expect(actions.getByRole('button', { name })).toHaveCount(0);
      await expect(actions.getByRole('link', { name })).toHaveCount(0);
    }
  });

  test('sends a signed-out visitor to sign in for Save, rather than hiding it', async ({
    page,
  }) => {
    // `signin` is not a denial: the capability exists and there is no account
    // yet. Hiding it would teach somebody the feature does not exist.
    await page.goto(`/biz/${open.slug}`);

    const save = page.getByRole('link', { name: 'Save' });
    await expect(save).toBeVisible();
    await expect(save).toHaveAttribute('href', new RegExp(`/login\\?next=.*${open.slug}`, 'u'));
  });

  test('shows the products tab, with the product anchored by its slug', async ({ page }) => {
    // The masonry card links here with the product's slug as the fragment,
    // because `HOME-*` and `BIZ-*` name no product detail page.
    await page.goto(`/biz/${open.slug}/products`);

    await expect(page.getByRole('heading', { name: /product/iu })).toBeVisible();
    await expect(page.locator(`#${open.productSlug}`)).toBeVisible();
    await expect(page.getByText(open.productName)).toBeVisible();
  });

  test('shows the photos tab', async ({ page }) => {
    await page.goto(`/biz/${open.slug}/photos`);

    await expect(page.getByRole('button', { name: 'A photograph' })).toBeVisible();
  });

  test('shows the reviews tab with an honest empty aggregate', async ({ page }) => {
    await page.goto(`/biz/${open.slug}/reviews`);

    await expect(page.getByRole('heading', { name: /review/iu }).first()).toBeVisible();
    await expect(page.getByText('Not enough reviews to show a rating yet')).toBeVisible();
  });

  test('marks the current tab and only the current tab', async ({ page }) => {
    // The overview's path is a prefix of all three others, so a `startsWith`
    // test would mark it current on every tab — and `aria-current` on two links
    // at once tells a screen-reader user nothing.
    await page.goto(`/biz/${open.slug}/photos`);

    const current = page.locator(
      'nav[aria-label="Sections of this listing"] [aria-current="page"]',
    );
    await expect(current).toHaveCount(1);
    await expect(current).toHaveText('Photos');
  });

  test('a slug that is not a published listing is not indexed', async ({ request }) => {
    /*
     * The body is the not-found page and the head says `noindex` — twice, from
     * the page's own `generateMetadata` and from `app/not-found.tsx`.
     *
     * The **status** is 200, and that is a Next behaviour rather than a choice:
     * under `cacheComponents` the response is committed before the dynamic part
     * runs, so a `notFound()` from the layout, the page or `generateMetadata`
     * all arrive too late to set it. `dynamic = 'force-dynamic'` is rejected by
     * `cacheComponents` outright and `connection()` changes nothing; all five
     * were measured. Recorded in PRD §12.
     *
     * `noindex` is what a crawler acts on, so the thing this criterion is
     * actually for — a directory not keeping dead listings — holds. The status
     * is asserted as it *is*, so the day Next fixes it this test says so.
     */
    const response = await request.get('/biz/not-a-real-listing');
    const html = await response.text();

    expect(html).toContain('Page not found');
    expect(html).toMatch(/<meta name="robots" content="noindex/u);
    expect(response.status(), 'Next now sets the status; update PRD §12').toBe(200);
  });
});
