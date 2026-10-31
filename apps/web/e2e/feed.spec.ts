/**
 * P29 acceptance criterion: **browse feed → like → wishlist appears in
 * collection.**
 *
 * The chain is the point, and every link in it crosses a boundary:
 *
 * 1. the masonry renders server-side from `GET /feed/masonry`, which means
 *    `masonry_home_v2` is on, the ranking ran, and the card's image resolved;
 * 2. Like posts through a Server Action to `POST /products/:id/actions`, which
 *    writes the Cassandra log and schedules the roll-up;
 * 3. Wishlist does the same, and its *effect* — a `COL-1` collection entry — is
 *    performed by `modules/content` rather than by this app;
 * 4. `/collections/:id` reads that entry back and resolves it to the product.
 *
 * A test that stubbed any of those would prove the button fires. This proves
 * the feature.
 *
 * ## The feed needs a flag and the flag ships off
 *
 * `masonry_home_v2` is `disabled` after `db:seed`, like every flag, and the
 * endpoint answers 403 `reason: 'flag'`. The fixture turns it on and puts it
 * back, because the alternative — driving `/admin/flags` — needs an internal
 * role this suite has no business granting itself.
 */

import { expect, test, type Page } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import {
  cleanUp,
  clearFeedOrderCache,
  DATABASE_REQUIRED,
  databaseIsLocal,
  disableFlag,
  enableFlag,
  seedListing,
  type SeededListing,
} from './support/fixtures';

const PREFIX = 'p29feed';

let listing: SeededListing;

test.describe('the masonry home feed', () => {
  test.beforeAll(async () => {
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);

    await cleanUp(PREFIX);
    listing = await seedListing({ prefix: PREFIX, open: true });
    await enableFlag('masonry_home_v2');
    // After seeding: an order built while the products did not exist is an
    // empty feed that would survive them. See `clearFeedOrderCache`.
    await clearFeedOrderCache();
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await disableFlag('masonry_home_v2');
    await cleanUp(PREFIX);
    // The order holds product ids that are about to stop existing.
    await clearFeedOrderCache();
  });

  test('renders products server-side, with their business and price', async ({ page }) => {
    await page.goto('/');

    const card = page.getByRole('article').filter({ hasText: listing.productName });
    await expect(card).toBeVisible();

    // `HOME-2`: "Card shows product image, business name, price".
    await expect(card).toContainText(listing.name);
    await expect(card).toContainText('£12.50');
  });

  test('every card action carries an accessible name', async ({ page }) => {
    // P29's criterion, and the reason the names include the product: twenty
    // cards would otherwise give twenty identical "Share" buttons.
    await page.goto('/');

    const card = page.getByRole('article').filter({ hasText: listing.productName }).first();

    await expect(card.getByRole('button', { name: `Share ${listing.productName}` })).toBeAttached();
    await expect(card.getByRole('button', { name: `Visit ${listing.name}'s site` })).toBeAttached();
    await expect(
      card.getByRole('button', { name: `More actions for ${listing.productName}` }),
    ).toBeAttached();
  });

  test('offers a signed-out visitor sign-in entries, and sends them to sign in', async ({
    page,
  }) => {
    // `SIGNED_OUT_AVAILABILITY` (TASK-117n): Like, Wishlist, Rate, Gift this
    // (q1301, TASK-191) and — since q1254 (TASK-200) — Create Event are drawn,
    // with no "Sign in" mark (TASK-144, the press says it).
    // `create-event-everyone.spec.ts` walks Create Event's children.
    await page.goto('/');

    const card = page.getByRole('article').filter({ hasText: listing.productName }).first();
    await card.getByRole('button', { name: /more actions for/iu }).click();

    await expect(page.getByRole('menuitemcheckbox', { name: /^Like$/u })).toBeVisible();
    await expect(page.getByRole('menuitemcheckbox', { name: /^Wishlist$/u })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: /^Rate$/u })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: /^Gift this$/u })).toBeVisible();
    // q1254: everyone sees Create Event.
    await expect(page.getByRole('menuitem', { name: /^Create Event/u })).toBeVisible();

    await page.getByRole('menuitemcheckbox', { name: /^Like$/u }).click();
    await expect(page).toHaveURL(/\/login\?next=%2F$/u);

    // q1301: Gift this goes to sign-in too, never to the checkout.
    await page.goto('/');
    await card.getByRole('button', { name: /more actions for/iu }).click();
    await page.getByRole('menuitem', { name: /^Gift this$/u }).click();
    await expect(page).toHaveURL(/\/login\?next=%2F$/u);
  });

  /*
   * q1292's three toggles, one test each (TASK-182): together they spent the
   * whole 30 s budget on WebKit before Rate was reached (CI 41219576767). Each
   * starts signed in as a fresh account, so none depends on another's state.
   */
  const signedIn = async (page: Page) => {
    // Registered through the form, because every mutating BFF route checks
    // CSRF and the form is what carries the hidden field. `auth.spec.ts` covers
    // the registration UI itself; this only needs to end up signed in.
    await registerThroughForm(page, freshAccount());
    const card = () => page.getByRole('article').filter({ hasText: listing.productName }).first();
    const openMenu = async (): Promise<void> => {
      await card()
        .getByRole('button', { name: /more actions for/iu })
        .click();
    };
    const toggle = (name: RegExp) => page.getByRole('menuitemcheckbox', { name });
    return { openMenu, toggle };
  };

  test('like is the viewer’s own state, across reloads (q1292)', async ({ page }) => {
    const { openMenu, toggle } = await signedIn(page);

    /* --- Like → reload → still liked → unlike → reload → not liked ------- */
    await page.goto('/');
    await openMenu();
    await toggle(/^Like$/u).click();
    // The live region, which is also how a screen reader learns it worked.
    await expect(page.getByText('Liked.')).toBeVisible();
    // A toggle keeps the menu open, so the new state shows where it was pressed.
    await expect(toggle(/^Liked$/u)).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Escape');

    await page.reload();
    await openMenu();
    await expect(toggle(/^Liked$/u)).toHaveAttribute('aria-checked', 'true');
    await toggle(/^Liked$/u).click();
    await expect(page.getByText('Like removed.')).toBeVisible();
    await page.keyboard.press('Escape');

    await page.reload();
    await openMenu();
    await expect(toggle(/^Like$/u)).toHaveAttribute('aria-checked', 'false');
  });

  test('wishlist adds to the collection and removes from it (q1292)', async ({ page }) => {
    const { openMenu, toggle } = await signedIn(page);
    await page.goto('/');
    await openMenu();

    /* --- Wishlist add shows in the collection; remove takes it out ------- */
    await toggle(/^Wishlist$/u).click();
    await expect(page.getByText('Added to your Wishlist.')).toBeVisible();
    await page.keyboard.press('Escape');

    const wishlistEntries = async (): Promise<void> => {
      await page.goto('/collections');
      const wishlist = page.getByRole('link', { name: 'Wishlist' });
      await expect(wishlist).toBeVisible();
      await wishlist.click();
      await expect(page.getByRole('heading', { name: 'Wishlist' })).toBeVisible();
    };
    await wishlistEntries();
    // The entry is a *reference* on the wire; the page resolved it back to the
    // product and its shop. That resolution is the last link in the chain.
    await expect(page.getByText(listing.productName)).toBeVisible();
    await expect(page.getByText(listing.name)).toBeVisible();

    await page.goto('/');
    await openMenu();
    await toggle(/^Wishlisted$/u).click();
    await expect(page.getByText('Removed from your Wishlist.')).toBeVisible();
    await page.keyboard.press('Escape');
    await wishlistEntries();
    await expect(page.getByText(listing.productName)).toHaveCount(0);
  });

  test('a rating is the viewer’s own, across reloads (q1292)', async ({ page }) => {
    const { openMenu } = await signedIn(page);

    /* --- Rate 4 → reopen shows 4 ------------------------------------------ */
    await page.goto('/');
    await openMenu();
    await page.getByRole('menuitem', { name: /^Rate$/u }).click();
    const dialog = page.getByRole('dialog', { name: `Rate ${listing.productName}` });
    // The radios are visually hidden behind their star labels, so a person —
    // and this test — presses the star; a forced check() clicks wherever the
    // 1 px radio sits, which another star's label covers.
    await dialog.locator('label').filter({ hasText: '4 stars' }).click();
    await expect(dialog.getByRole('radio', { name: '4 stars' })).toBeChecked();
    await dialog.getByRole('button', { name: 'Save rating' }).click();
    await expect(page.getByText('Thanks — your rating was saved.')).toBeVisible();

    await page.reload();
    await openMenu();
    await page.getByRole('menuitem', { name: /^Rate$/u }).click();
    await expect(
      page.getByRole('dialog', { name: `Rate ${listing.productName}` }).getByRole('radio', {
        name: '4 stars',
      }),
    ).toBeChecked();
  });

  test('the feed pages through the BFF, carrying the session', async ({ page }) => {
    // The reason `/api/feed/masonry` exists at all: `actions` is resolved for
    // *this caller*, and a direct call from the browser would page anonymously
    // and quietly hide Like from a signed-in visitor on every page but the first.
    await page.goto('/');

    const response = await page.request.get('/api/feed/masonry?limit=1');
    expect(response.ok()).toBe(true);

    const payload = (await response.json()) as { items?: unknown[]; columns?: unknown };
    expect(Array.isArray(payload.items)).toBe(true);
    // The column ladder travels with every page — `HOME-7`'s breakpoints, from
    // an administrator rather than from a compiled-in utility class.
    expect(payload.columns).toBeDefined();
  });
});

test.describe('the home page when the feed is switched off', () => {
  test.beforeAll(async () => {
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);
    await disableFlag('masonry_home_v2');
  });

  test('renders the pre-masonry home page rather than an error', async ({ page }) => {
    // The endpoint's own Swagger: "render the v1 home page rather than an
    // error". An error boundary on the landing page because a rollout flag has
    // not been turned on would be the worst possible reading of `FLAG-1`.
    await page.goto('/');

    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByText('The product feed is not switched on yet.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Browse the directory' })).toBeVisible();
  });
});
