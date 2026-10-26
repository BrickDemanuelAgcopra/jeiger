/**
 * TASK-193 · `HOME-3`, `HOME-5` · PRD §12 q1302, q1304 — Gift this on a card
 * whose shop cannot be paid out is drawn disabled, with its reason, instead of
 * failing at the checkout with 409 `business_not_payable`.
 *
 * Two shops: one with a Connect account that can be paid out (written directly,
 * `seedPayableBusiness`), one with none. With `gift_this` and
 * `gift_payable_shops` on and `gift.send` on the Free plan, the first card's
 * Gift this is an ordinary entry and the second's says "This shop isn't set up
 * for gifts yet", stays reachable by keyboard, and goes nowhere when pressed.
 * Both flags and the cell go back to what this spec found.
 */

import { expect, test } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import {
  cleanUp,
  cleanUpPayableBusinesses,
  clearFeedOrderCache,
  DATABASE_REQUIRED,
  databaseIsLocal,
  enableFlagUntargeted,
  flagRowOf,
  grantConsumerCapability,
  restoreFlagRow,
  revokeConsumerCapability,
  seedListing,
  seedPayableBusiness,
  userIdByDisplayName,
  type FlagRow,
  type SeededListing,
} from './support/fixtures';

const PAYABLE = 'p193pay';
const UNPAYABLE = 'p193nopay';
const FLAGS = ['masonry_home_v2', 'gift_this', 'gift_payable_shops'] as const;
const UNAVAILABLE = 'This shop isn’t set up for gifts yet';

let payable: SeededListing;
let unpayable: SeededListing;
const found = new Map<string, FlagRow>();

test.describe('Gift this on a shop that cannot be paid out (q1302)', () => {
  test.beforeAll(async () => {
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);

    await cleanUp(PAYABLE);
    await cleanUp(UNPAYABLE);
    payable = await seedListing({ prefix: PAYABLE, open: true });
    unpayable = await seedListing({ prefix: UNPAYABLE, open: true });
    await cleanUpPayableBusinesses([payable.businessId, unpayable.businessId]);
    await seedPayableBusiness(payable.businessId);
    const rows = await Promise.all(FLAGS.map(async (key) => [key, await flagRowOf(key)] as const));
    for (const [key, row] of rows) found.set(key, row);
    await Promise.all(FLAGS.map((key) => enableFlagUntargeted(key)));
    await clearFeedOrderCache();
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await Promise.all([...found].map(([key, row]) => restoreFlagRow(key, row)));
    await revokeConsumerCapability('gift.send');
    await cleanUpPayableBusinesses([payable.businessId, unpayable.businessId]);
    await cleanUp(PAYABLE);
    await cleanUp(UNPAYABLE);
    await clearFeedOrderCache();
  });

  test('draws it disabled with its reason, and leaves the payable shop’s alone', async ({
    page,
  }) => {
    const account = freshAccount();
    await registerThroughForm(page, account);
    await grantConsumerCapability(
      'gift.send',
      true,
      await userIdByDisplayName(account.displayName),
    );

    await page.goto('/');

    /* --- the shop that can be paid out --------------------------------- */
    const open = page.getByRole('article').filter({ hasText: payable.productName }).first();
    await open.getByRole('button', { name: /more actions for/iu }).click();
    const ordinary = page.getByRole('menuitem', { name: /^Gift this$/u });
    await expect(ordinary).toBeVisible();
    await expect(ordinary).not.toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('Escape');

    /* --- the shop that cannot ------------------------------------------- */
    const closed = page.getByRole('article').filter({ hasText: unpayable.productName }).first();
    await closed.getByRole('button', { name: /more actions for/iu }).click();
    const disabled = page.getByRole('menuitem', { name: /^Gift this/u });
    await expect(disabled).toHaveAttribute('aria-disabled', 'true');
    await expect(disabled).toContainText(UNAVAILABLE);

    // Reachable by keyboard, so the reason is too; pressing it goes nowhere.
    // Playwright counts `aria-disabled` as not actionable, so a plain click()
    // waits out the test: Enter is the keyboard press, `force` the pointer one.
    // An enabled entry pushes /gifts/new; a URL assertion passes the moment it
    // runs, so each press waits 2 s for that navigation and expects none.
    await disabled.focus();
    await expect(disabled).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.waitForURL(/\/gifts\//u, { timeout: 2000 })).rejects.toThrow();
    await disabled.click({ force: true });
    await expect(page.waitForURL(/\/gifts\//u, { timeout: 2000 })).rejects.toThrow();
    await expect(page).toHaveURL(/\/$/u);
  });
});
