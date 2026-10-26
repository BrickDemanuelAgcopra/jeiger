/**
 * TASK-200 · "Everyone sees Create Event on every product card" (owner,
 * 2026-10-26, PRD §12 q1254; `HOME-3`, `HOME-8`).
 *
 * Signed out, the home feed's card menu holds Create Event, and it opens onto
 * both children. Set Up a Date goes to sign-in carrying the product's create
 * flow (`/products/:id?create=date`); creating an account from there comes
 * back to that product, which runs the flow once and drops the parameter. A
 * new account has Date Mode off (and `date_events` may be off too), so `can()`
 * refuses the date outright: the child is then drawn disabled with its reason,
 * never hidden and never a press that does nothing.
 *
 * Flags: `masonry_home_v2` ships off; it is turned on for the run and put back
 * as found. Needs api-core and a local database.
 */

import { expect, test } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, hydrated } from './support/api';
import { openCreateEvent } from './support/card-menu';
import {
  cleanUp,
  clearFeedOrderCache,
  DATABASE_REQUIRED,
  databaseIsLocal,
  enableFlag,
  flagStateOf,
  restoreFlagState,
  seedListing,
  type SeededListing,
} from './support/fixtures';

const PREFIX = 'p200ce';
const FLAG = 'masonry_home_v2';

let listing: SeededListing;
let found = 'disabled';

test.describe('Create Event for everyone', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);

    await cleanUp(PREFIX);
    listing = await seedListing({ prefix: PREFIX, open: true });
    found = await flagStateOf(FLAG);
    await enableFlag(FLAG);
    // After seeding: an order built before the product existed would survive it.
    await clearFeedOrderCache();
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await restoreFlagState(FLAG, found);
    await cleanUp(PREFIX);
    await clearFeedOrderCache();
  });

  test('signed out: ⋯ → Create Event → both children → Set Up a Date → sign in → back', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const path = `/products/${listing.productId}`;
    const resume = `${path}?create=date`;

    /* --- the signed-out home feed: Create Event and both its children ------ */
    await page.goto('/');
    await hydrated(page, '[data-slot="product-card"] button');
    const card = page.getByRole('article').filter({ hasText: listing.productName }).first();
    await card.getByRole('button', { name: `More actions for ${listing.productName}` }).click();
    await openCreateEvent(page);

    const meetup = page.getByRole('menuitem', { name: /^Create Meetup Event$/u });
    const date = page.getByRole('menuitem', { name: /^Set Up a Date$/u });
    // Unmarked and pressable: the press is what says "sign in".
    await expect(meetup).toBeVisible();
    await expect(meetup).not.toHaveAttribute('aria-disabled', 'true');
    await expect(date).toBeVisible();
    await expect(date).not.toHaveAttribute('aria-disabled', 'true');
    await page.screenshot({ path: test.info().outputPath('create-event-signed-out.png') });

    /* --- Set Up a Date → sign-in, carrying this product's date flow ------- */
    await date.focus();
    await expect(date).toBeFocused();
    await page.keyboard.press('Enter');
    await page.waitForURL(/\/login\?next=/u);
    expect(new URL(page.url()).searchParams.get('next')).toBe(resume);

    /* --- an account from there comes back to the product ------------------ */
    await page.getByRole('link', { name: 'Create an account' }).click();
    await page.waitForURL(/\/register\?next=/u);
    expect(new URL(page.url()).searchParams.get('next')).toBe(resume);

    const account = freshAccount();
    await hydrated(page, 'form');
    // `visible`: Next keeps `/login`, the route this left, mounted and hidden.
    const form = page.locator('form').filter({ visible: true }).filter({ hasText: 'Display name' });
    await form.getByLabel('Display name', { exact: true }).fill(account.displayName);
    await form.getByLabel('Email address', { exact: true }).fill(account.email);
    await form.getByLabel('Password', { exact: true }).fill(account.password);
    await form.getByRole('button', { name: 'Create account', exact: true }).click();
    await page.waitForURL(/\/verify-email\?next=/u, { timeout: 60_000 });

    await page
      .getByRole('link', { name: 'Continue where you left off' })
      .filter({ visible: true })
      .click();
    // The product ran the date flow once and dropped `?create=`.
    await page.waitForURL(new RegExp(`${path}$`, 'u'), { timeout: 30_000 });

    /* --- signed in and refused: drawn disabled, with its reason ----------- */
    await hydrated(page, '[data-slot="button"]');
    await page.getByRole('button', { name: /^Create Event/u }).click();
    const refused = page.getByRole('menuitem', { name: /^Set Up a Date/u });
    await expect(refused).toBeVisible();
    await expect(refused).toHaveAttribute('aria-disabled', 'true');
    await page.screenshot({ path: test.info().outputPath('create-event-refused.png') });
  });
});
