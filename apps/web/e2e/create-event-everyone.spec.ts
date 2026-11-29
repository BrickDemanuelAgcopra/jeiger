/**
 * TASK-200 · "Everyone sees Create Event on every product card" (owner,
 * 2026-10-26, PRD §12 q1254; `HOME-3`, `HOME-8`).
 *
 * Signed out, the home feed's card menu holds Create Event, and it opens onto
 * both children. A child goes to sign-in carrying the product's create flow
 * (`/products/:id?create=meetup`); creating an account from there comes back
 * to that product, which **creates nothing on arrival** — a draft spends a Free
 * plan's `events.per_month`, and a GET must not (prod operator, #171 review) —
 * but puts the person one press away: "Create a Meetup Event for <product>?
 * [Continue]". The press opens the draft. Set Up a Date is offered with Date
 * Mode off: since TASK-250 (q1477) the mode is automatic for a date.
 *
 * Flags: `masonry_home_v2`, `date_events` and `rps_challenge` are put back as
 * found (`allowEventCreation` turns the last two on). Needs api-core and a
 * local database.
 */

import { expect, test } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, hydrated } from './support/api';
import { openCreateEvent } from './support/card-menu';
import {
  allowEventCreation,
  cleanUp,
  cleanUpAccounts,
  cleanUpEvents,
  clearFeedOrderCache,
  DATABASE_REQUIRED,
  databaseIsLocal,
  enableFlag,
  flagStateOf,
  makeVenue,
  restoreDateEventMatchRule,
  restoreFlagState,
  seedListing,
  userIdByDisplayName,
  type SeededListing,
} from './support/fixtures';

const PREFIX = 'p200ce';
const FLAGS = ['masonry_home_v2', 'date_events', 'rps_challenge'] as const;

let listing: SeededListing;
const found = new Map<string, string>();

test.describe('Create Event for everyone', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    test.setTimeout(240_000);
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);

    await cleanUpEvents(PREFIX);
    await cleanUp(PREFIX);
    listing = await seedListing({ prefix: PREFIX, open: true });
    await makeVenue(listing.businessId);
    const states = await Promise.all(FLAGS.map(async (flag) => flagStateOf(flag)));
    FLAGS.forEach((flag, index) => found.set(flag, states[index] ?? 'disabled'));
    await enableFlag('masonry_home_v2');
    // After seeding: an order built before the product existed would survive it.
    await clearFeedOrderCache();
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await Promise.all([...found].map(async ([flag, state]) => restoreFlagState(flag, state)));
    await cleanUpEvents(PREFIX);
    await cleanUp(PREFIX);
    await cleanUpAccounts(PREFIX);
    await restoreDateEventMatchRule();
    await clearFeedOrderCache();
  });

  test('signed out: ⋯ → Create Event → both children → sign in → back → one press → draft', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const path = `/products/${listing.productId}`;
    const resume = `${path}?create=meetup`;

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

    /* --- Create Meetup Event → sign-in, carrying this product's flow ------- */
    await meetup.focus();
    await expect(meetup).toBeFocused();
    await page.keyboard.press('Enter');
    await page.waitForURL(/\/login\?next=/u);
    expect(new URL(page.url()).searchParams.get('next')).toBe(resume);

    /* --- an account from there comes back to the product ------------------ */
    await page.getByRole('link', { name: 'Create an account' }).click();
    await page.waitForURL(/\/register\?next=/u);
    expect(new URL(page.url()).searchParams.get('next')).toBe(resume);

    const account = freshAccount();
    account.displayName = `${PREFIX} ${account.displayName}`;
    await hydrated(page, 'form');
    // `visible`: Next keeps `/login`, the route this left, mounted and hidden.
    const form = page.locator('form').filter({ visible: true }).filter({ hasText: 'Display name' });
    await form.getByLabel('Display name', { exact: true }).fill(account.displayName);
    await form.getByLabel('Email address', { exact: true }).fill(account.email);
    await form.getByLabel('Password', { exact: true }).fill(account.password);
    await form.getByRole('button', { name: 'Create account', exact: true }).click();
    await page.waitForURL(/\/verify-email\?next=/u, { timeout: 60_000 });
    // Meetup on the default plan (and a venue for the product's business);
    // Date Mode stays off, and Set Up a Date is still offered (TASK-250).
    await allowEventCreation(await userIdByDisplayName(account.displayName), { dateMode: false });

    await page
      .getByRole('link', { name: 'Continue where you left off' })
      .filter({ visible: true })
      .click();
    // Arriving drops `?create=` and creates nothing: it asks.
    await page.waitForURL(new RegExp(`${path}$`, 'u'), { timeout: 30_000 });
    const prompt = page.locator('[data-slot="create-resume"]');
    await expect(prompt).toBeVisible();
    await expect(prompt).toContainText(listing.productName);
    await page.screenshot({ path: test.info().outputPath('create-event-resume.png') });

    /* --- signed in, Date Mode off: Set Up a Date is offered (TASK-250) ---- */
    await hydrated(page, '[data-slot="create-resume"] button');
    await page.getByRole('button', { name: /^Create Event/u }).click();
    const dateEntry = page.getByRole('menuitem', { name: /^Set Up a Date/u });
    await expect(dateEntry).toBeVisible();
    await expect(dateEntry).not.toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('Escape');

    /* --- the one press opens the draft ------------------------------------ */
    await prompt.getByRole('button', { name: 'Continue' }).click();
    await page.waitForURL(/\/events\/new\?draft=/u, { timeout: 30_000 });
  });
});
