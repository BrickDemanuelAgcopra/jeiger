/**
 * "Gift this" on the consumer site (P76 · TASK-076b · `HOME-5`, `COL-2`).
 *
 * - **The recipient** finds the gift under Gifts sent to you, opens it, and
 *   "Show code" issues a code in the 12-character Crockford shape; issuing
 *   another replaces it. The list never shows a code.
 * - **The checkout** words `can()`'s refusal by its step: `flag` while
 *   `gift_this` is off (its shipped state); with the flag on, `plan` where no
 *   plan grants `gift.send`, or — granted, and with no Stripe publishable key
 *   in this build — the sentence that payments are not available here.
 * - **Paying** is not driven here: it needs Stripe test keys this repository
 *   does not have (`NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` for this app,
 *   `STRIPE_SECRET_KEY` + `STRIPE_WEBHOOK_SECRET` for the API). The purchase
 *   is proved by `apps/api/test/integration/gifts.integration.test.ts` against
 *   a real webhook signature; the card step is recorded as untested.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import {
  API_REQUIRED,
  apiIsUp,
  freshAccount,
  registerThroughForm,
  sharedWishlistThroughApi,
} from './support/api';
import {
  cleanUp,
  databaseIsLocal,
  DATABASE_REQUIRED,
  disableFlag,
  enableFlag,
  plantGift,
  seedListing,
  userIdByDisplayName,
  type SeededListing,
} from './support/fixtures';

const PREFIX = 'p76gift';

/**
 * The signed-in gift pages have no place in `a11y.spec.ts`, which walks
 * signed-out routes; they are checked here, with its tags and its one tracked
 * rule, where a session already exists.
 */
async function expectNoAxeViolations(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .disableRules(['color-contrast'])
    .analyze();
  expect(violations.map((violation) => `${violation.id}: ${violation.help}`)).toEqual([]);
}

let listing: SeededListing | undefined;

test.beforeAll(async () => {
  test.skip(!(await apiIsUp()), API_REQUIRED);
  test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);
  await cleanUp(PREFIX);
  listing = await seedListing({ prefix: PREFIX, open: true });
});

test.afterAll(async () => {
  await disableFlag('gift_this').catch(() => undefined);
  if (listing !== undefined) await cleanUp(PREFIX);
});

test('the recipient opens a gift and is issued a code, never shown one in the list', async ({
  page,
}) => {
  test.skip(listing === undefined, DATABASE_REQUIRED);
  if (listing === undefined) return;

  const account = freshAccount();
  await registerThroughForm(page, account);
  const recipientId = await userIdByDisplayName(account.displayName);
  await plantGift({
    recipientUserId: recipientId,
    businessId: listing.businessId,
    productId: listing.productId,
    productName: listing.productName,
    businessName: listing.name,
  });

  await page.goto('/gifts/received');
  const list = page.getByTestId('received-gifts');
  await expect(list).toContainText(listing.productName);
  await expect(list).toContainText('Ready to redeem');
  await expect(list).not.toContainText(/[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}/u);
  await expectNoAxeViolations(page);

  await list.getByRole('link', { name: new RegExp(listing.productName) }).click();
  await expect(page.getByRole('heading', { level: 1, name: listing.productName })).toBeVisible();
  await expect(page.getByText('the code in your email or text will stop working')).toBeVisible();
  await expectNoAxeViolations(page);

  await page.getByRole('button', { name: 'Show code' }).click();
  const code = page.getByTestId('gift-code').filter({ visible: true });
  await expect(code).toHaveText(
    /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/u,
  );
  // What a business scans at its counter (TASK-312).
  await expect(page.getByRole('img', { name: 'Your redeem code' })).toBeVisible();
  const first = await code.textContent();

  await page.getByRole('button', { name: 'Issue another code' }).click();
  await expect(code).not.toHaveText(first ?? '');
});

test('the checkout words the capability refusal by its step', async ({ page }) => {
  test.skip(listing === undefined, DATABASE_REQUIRED);
  if (listing === undefined) return;

  await registerThroughForm(page, freshAccount());

  await disableFlag('gift_this');
  await page.goto(`/gifts/new?productId=${listing.productId}`);
  await expect(page.getByTestId('gift-refused')).toHaveText("Gifting isn't available yet.");
  await expectNoAxeViolations(page);

  // On: the next step is the plan. `entitlements` ships empty, so a fresh
  // database refuses at `plan`; a database where an operator has granted
  // `gift.send` passes, and a build with no Stripe publishable key then says
  // it cannot take payments rather than drawing a card form. Either is the
  // pipeline's own answer — never the flag's sentence again.
  await enableFlag('gift_this');
  await page.goto(`/gifts/new?productId=${listing.productId}`);
  await expect(
    page.getByText(
      /^(Sending gifts isn't included in your plan\.|Gifts can't be paid for on this site yet\.)$/u,
    ),
  ).toBeVisible();
  await expect(page.getByText("Gifting isn't available yet.")).toHaveCount(0);
});

test('a shared Wishlist shows its product and offers Gift this addressed to the list (P94d)', async ({
  page,
}) => {
  test.skip(listing === undefined, DATABASE_REQUIRED);
  if (listing === undefined) return;

  // Sharing makes the list `unlisted`: before P94d its contents were read by id
  // and refused, so this page drew an empty Wishlist to everybody with the link.
  const shared = await sharedWishlistThroughApi(listing.productId);
  await registerThroughForm(page, freshAccount());
  await page.goto(`/c/${shared.shareSlug}`);

  await expect(page.getByRole('link', { name: listing.productName, exact: true })).toBeVisible();
  const gift = page.getByTestId('wishlist-gift');
  await expect(gift).toHaveCount(1);
  const href = new URL((await gift.getAttribute('href')) ?? '', 'https://jeiger.com');
  expect(href.pathname).toBe('/gifts/new');
  expect(Object.fromEntries(href.searchParams)).toEqual({
    productId: listing.productId,
    collectionId: shared.collectionId,
    itemId: shared.itemId,
  });
});
