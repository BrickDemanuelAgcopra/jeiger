/**
 * TASK-132 · the product page (`HOME-8`), its comments (`HOME-9`) and the three
 * defects found on jeiger.com on 2026-10-21 that kept anybody from reaching it.
 *
 * 1. **A click anywhere on a masonry card opens the product.** The photo is
 *    most of the card, and it opened nothing: the title's stretched link was
 *    boxed into the text band. The spec presses the photo, not the title.
 * 2. **The product page** shows the product, its shop (linked), its price, its
 *    reviews section, and — signed out — "Sign in" prompts that carry the page;
 *    its action bar's Like/Wishlist/Rate carry no "Sign in" mark (TASK-144a).
 * 3. **A product search result opens the product page**, where it used to be
 *    `/biz/<product slug>`, a listing that does not exist.
 * 4. **Registering from a sign-in prompt comes back**: `/login?next=` offers
 *    "Create an account", `/register` keeps `next`, `/verify-email` offers
 *    "Continue where you left off".
 * 5. **Comments** — post, reply, like and delete — asserted after a reload, so
 *    what is checked is what the API stored, not an optimistic render.
 *
 * Flags: `masonry_home_v2` and `product_comments` ship off; both are turned on
 * for the run and put back as found. Needs api-core (with TASK-132's
 * migration applied) and a local database.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, hydrated } from './support/api';
import {
  cleanUp,
  clearFeedOrderCache,
  DATABASE_REQUIRED,
  databaseIsLocal,
  enableFlag,
  flagStateOf,
  reindexProducts,
  restoreFlagState,
  seedListing,
  type SeededListing,
} from './support/fixtures';

const PREFIX = 'p131prod';
const FLAGS = ['masonry_home_v2', 'product_comments'] as const;

let listing: SeededListing;
const found = new Map<string, string>();

async function axe(page: Page): Promise<void> {
  // The shell's tokens are tracked in `a11y.spec.ts` (the feature-spec rule).
  const results = await new AxeBuilder({ page }).disableRules(['color-contrast']).analyze();
  expect(results.violations).toEqual([]);
}

test.describe('the product page', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);

    await cleanUp(PREFIX);
    listing = await seedListing({ prefix: PREFIX, open: true });
    const states = await Promise.all(FLAGS.map(async (flag) => flagStateOf(flag)));
    FLAGS.forEach((flag, index) => found.set(flag, states[index] ?? 'disabled'));
    await Promise.all(FLAGS.map(async (flag) => enableFlag(flag)));
    await clearFeedOrderCache();
    reindexProducts();
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await Promise.all([...found].map(async ([flag, state]) => restoreFlagState(flag, state)));
    await cleanUp(PREFIX);
    await clearFeedOrderCache();
    reindexProducts();
  });

  test('a press on the photo of a masonry card opens the product page', async ({ page }) => {
    await page.goto('/');
    const card = page
      .locator('[data-slot="product-card"]')
      .filter({ hasText: listing.productName })
      .first();
    await expect(card).toBeVisible({ timeout: 30_000 });
    await hydrated(page, '[data-slot="product-card"] a');

    // Below the category photos (TASK-305), so off screen until scrolled to, and a
    // press at coordinates off screen lands on nothing.
    await card.scrollIntoViewIfNeeded();

    // The upper third of the card: the photo, well away from the title band.
    const box = await card.boundingBox();
    if (box === null) throw new Error('the card has no box');
    await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.3);

    await page.waitForURL(new RegExp(`/products/${listing.productId}\\?via=feed`, 'u'));
    await expect(page.getByRole('heading', { level: 1, name: listing.productName })).toBeVisible();
  });

  test('signed out, it shows the product, its shop, its reviews and the way in', async ({
    page,
  }) => {
    await page.goto(`/products/${listing.productId}`);
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { level: 1, name: listing.productName })).toBeVisible();
    await expect(main.locator('[data-slot="product-shop"]')).toHaveAttribute(
      'href',
      `/biz/${listing.slug}`,
    );
    await expect(main.locator('[data-slot="product-price"]')).not.toBeEmpty();
    await expect(main.getByRole('heading', { name: 'Reviews', exact: true })).toBeVisible();

    const next = encodeURIComponent(`/products/${listing.productId}`);
    await expect(
      main.getByRole('link', { name: 'Sign in to review this product' }),
    ).toHaveAttribute('href', `/login?next=${next}`);
    await expect(main.getByRole('link', { name: 'Sign in to comment' })).toHaveAttribute(
      'href',
      `/login?next=${next}`,
    );
    await axe(page);

    // TASK-144a: the action bar's Like, Wishlist and Rate carry no "Sign in"
    // mark, as the card's menu (TASK-144) — and a press still goes to sign-in.
    await expect(main.getByRole('button', { name: /^Like$/u })).toBeVisible();
    await expect(main.getByRole('button', { name: /^Wishlist$/u })).toBeVisible();
    await expect(main.getByRole('button', { name: /^Rate$/u })).toBeVisible();
    await expect(main.getByRole('button', { name: /Sign in$/u })).toHaveCount(0);
    await hydrated(page, 'main button[aria-pressed]');
    await main.getByRole('button', { name: /^Like$/u }).click();
    await expect(page).toHaveURL(
      (url) => url.pathname === '/login' && url.search === `?next=${next}`,
    );
  });

  test('a product search result opens the product page, not a missing listing', async ({
    page,
  }) => {
    await page.goto(`/search?q=${encodeURIComponent(listing.productName)}&types=product`);
    const result = page.getByRole('main').getByRole('link', { name: listing.productName }).first();
    await expect(result).toBeVisible({ timeout: 30_000 });
    await expect(result).toHaveAttribute('href', `/products/${listing.productId}?via=search`);

    await result.click();
    await page.waitForURL(new RegExp(`/products/${listing.productId}`, 'u'));
    await expect(page.getByRole('heading', { level: 1, name: listing.productName })).toBeVisible();
  });

  test('registering from a sign-in prompt comes back to the product, then comments work', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const path = `/products/${listing.productId}`;

    await page.goto(`/login?next=${encodeURIComponent(path)}`);
    await page.getByRole('link', { name: 'Create an account' }).click();
    await page.waitForURL(/\/register\?next=/u);
    expect(new URL(page.url()).searchParams.get('next')).toBe(path);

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
    await page.waitForURL(new RegExp(`${path}$`, 'u'));

    // ---- comments, each asserted after a reload (what the API stored)
    const words = `${PREFIX} is it gluten free ${Date.now().toString(36)}`;
    const box = page.getByLabel('Add a comment');
    await hydrated(page, '#product-comments-heading');
    await expect(async () => {
      await box.fill(words);
      await expect(box).toHaveValue(words);
    }).toPass();
    await page.getByRole('button', { name: 'Post comment' }).click();
    await expect(box).toHaveValue('', { timeout: 15_000 });

    await page.reload();
    const comment = page
      .locator('[data-slot="product-comment"]')
      .filter({ hasText: words })
      .first();
    await expect(comment).toBeVisible();

    // Reply.
    const reply = `${PREFIX} reply ${Date.now().toString(36)}`;
    await hydrated(page, '[data-slot="product-comment"] button');
    await comment.getByRole('button', { name: 'Reply' }).first().click();
    const replyBox = comment.getByLabel('Your reply');
    await expect(async () => {
      await replyBox.fill(reply);
      await expect(replyBox).toHaveValue(reply);
    }).toPass();
    await comment.getByRole('button', { name: 'Post reply' }).click();
    await expect(replyBox).toBeHidden({ timeout: 15_000 });

    // Like the top-level comment.
    const like = comment.getByRole('button', { name: /like this comment/u }).first();
    await like.click();
    await expect(like).toHaveAttribute('aria-pressed', 'true');

    await page.reload();
    const stored = page.locator('[data-slot="product-comment"]').filter({ hasText: words }).first();
    await expect(stored.getByText(reply)).toBeVisible();
    await expect(
      stored.getByRole('button', { name: /like this comment/u }).first(),
    ).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('heading', { name: /\d+ comments?/u })).toBeVisible();
    await axe(page);

    // Delete the reply: it has no replies, so it goes outright.
    const replyItem = page
      .locator('[data-slot="product-comment"]')
      .filter({ hasText: reply })
      .last();
    await hydrated(page, '[data-slot="product-comment"] button');
    await replyItem.getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByText(reply)).toBeHidden({ timeout: 15_000 });
    await page.reload();
    await expect(page.getByText(words)).toBeVisible();
    await expect(page.getByText(reply)).toBeHidden();

    // ---- the product's own Like (TASK-182, q1292): a toggle, counted in people,
    // and still pressed after a reload. Other specs may like this product too,
    // so the count is read before and compared, not assumed.
    const main = page.getByRole('main');
    const count = main.locator('[data-slot="like-count"]');
    const people = async (): Promise<number> => {
      const text = (await count.textContent()) ?? '';
      return /^No likes yet$/u.test(text) ? 0 : Number(/^(\d+) likes?$/u.exec(text)?.[1]);
    };
    await hydrated(page, 'main button[aria-pressed]');
    await expect(count).toBeVisible();
    const before = await people();
    await main.getByRole('button', { name: /^Like$/u }).click();
    await expect(main.getByRole('button', { name: /^Liked$/u })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect.poll(people).toBe(before + 1);

    await page.reload();
    await expect(main.getByRole('button', { name: /^Liked$/u })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await hydrated(page, 'main button[aria-pressed]');
    await main.getByRole('button', { name: /^Liked$/u }).click();
    await expect(main.getByRole('button', { name: /^Like$/u })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await expect.poll(people).toBe(before);
  });
});
