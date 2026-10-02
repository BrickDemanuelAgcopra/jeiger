/**
 * P102c · the RPS shop, inventory, coins and gifting on the web (`RPS-8`;
 * feature map §13 "Buy/earn/equip").
 *
 * What is asserted is what the server stored or served, never only the text:
 *
 * 1. With the `virtual_goods` flag in its shipped state the shop says it is
 *    not open here — never an empty shop.
 * 2. Switched on, for an adult granted `rps.cosmetics` with 500 coins: the
 *    shop draws a planted item at its price, Buy **stores** the inventory row
 *    and spends exactly the price (ledger `spend`, balance 350), and a second
 *    item the balance cannot cover offers no Buy.
 * 3. The inventory equips that skin — `user_cosmetic_equips` names it in the
 *    `skin` slot — and takes it off again; the default arena is never
 *    offered to take off.
 * 4. The coins page draws the ledger in words and a planted pack at its
 *    price; Buy reaches the API — locally Stripe is not configured, so the
 *    answer is the 503 the page words as "nothing was spent" (or, with a key,
 *    the Elements step).
 * 5. A gift goes to a friend: the friend's inventory holds the item with
 *    source `gift`, and the sender's coins paid for it. No coin moved to the
 *    friend.
 * 6. Under the age gate the catalogue still shows, without a Buy.
 * 7. Every page passes axe (WCAG 2.1 AA).
 *
 * The arena drawing each seat's cosmetics needs the game server and two
 * browsers; it is `play-arena.test.tsx` (the projection, the badge, the
 * burst) and `apps/game`'s room integration (the synced seat state).
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';

import { API_REQUIRED, apiIsUp, freshAccount, registerThroughForm } from './support/api';
import {
  befriend,
  cleanUpAccounts,
  cleanUpEconomy,
  DATABASE_REQUIRED,
  databaseIsLocal,
  economyOf,
  enableFlag,
  flagStateOf,
  grantCoins,
  grantConsumerCapability,
  plantCoinPack,
  plantVirtualGood,
  restoreFlagState,
  revokeConsumerCapability,
  setBirthdate,
  userIdByDisplayName,
} from './support/fixtures';

const PREFIX = 'p102c';
const SKU_PREFIX = 'p102c_';
const PACK_PREFIX = 'p102c-';
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

/** WCAG 2.1 A and AA; `color-contrast` is `a11y.spec.ts`'s tracked palette failure. */
async function axe(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(TAGS)
    .disableRules(['color-contrast'])
    .analyze();
  expect(violations, JSON.stringify(violations.map((v) => [v.id, v.nodes.length]))).toEqual([]);
}

function item(page: Page, sku: string) {
  return page
    .getByTestId('shop-item')
    .filter({ visible: true })
    .and(page.locator(`[data-sku="${sku}"]`));
}

test.describe('RPS-8 — the shop, inventory, coins and gifts (P102c)', () => {
  test.describe.configure({ mode: 'serial' });

  let buyer: Page;
  let friendPage: Page;
  let buyerId = '';
  let friendId = '';
  let flagWas = '';
  let friendsWas = '';

  test.beforeAll(async ({ browser }: { browser: Browser }) => {
    test.setTimeout(180_000);
    test.skip(!(await apiIsUp()), API_REQUIRED);
    test.skip(!(await databaseIsLocal()), DATABASE_REQUIRED);

    flagWas = await flagStateOf('virtual_goods');
    friendsWas = await flagStateOf('friends_enabled');
    await cleanUpEconomy([], SKU_PREFIX, PACK_PREFIX);
    await cleanUpAccounts(PREFIX);

    buyer = await (await browser.newContext()).newPage();
    const account = freshAccount();
    account.displayName = `${PREFIX} ${account.displayName}`;
    await registerThroughForm(buyer, account);
    buyerId = await userIdByDisplayName(account.displayName);

    friendPage = await (await browser.newContext()).newPage();
    const friend = freshAccount();
    friend.displayName = `${PREFIX} friend ${friend.displayName}`;
    await registerThroughForm(friendPage, friend);
    friendId = await userIdByDisplayName(friend.displayName);
  });

  test.afterAll(async () => {
    if (!(await databaseIsLocal())) return;
    await buyer?.context().close();
    await friendPage?.context().close();
    if (flagWas !== '') await restoreFlagState('virtual_goods', flagWas);
    if (friendsWas !== '') await restoreFlagState('friends_enabled', friendsWas);
    await cleanUpEconomy([buyerId, friendId].filter(Boolean), SKU_PREFIX, PACK_PREFIX);
    await revokeConsumerCapability('rps.cosmetics', buyerId || undefined);
    await cleanUpAccounts(PREFIX);
  });

  test('says the shop is not open while the flag is off, never an empty shop', async () => {
    await restoreFlagState('virtual_goods', 'disabled');
    await buyer.goto('/games/shop');
    await expect(buyer.getByTestId('economy-closed').filter({ visible: true })).toBeVisible();
    await expect(buyer.getByTestId('shop-item')).toHaveCount(0);
    await axe(buyer);
  });

  test('buys an item with coins: the inventory row is stored and the price spent', async () => {
    await enableFlag('virtual_goods');
    await enableFlag('friends_enabled');
    await grantConsumerCapability('rps.cosmetics', true, buyerId);
    await grantConsumerCapability('rps.cosmetics', true, friendId);
    await setBirthdate(buyerId, '1990-05-01');
    await setBirthdate(friendId, '1992-07-01');
    await plantVirtualGood({
      sku: `${SKU_PREFIX}ember`,
      kind: 'skin',
      name: 'P102c Ember',
      priceCoins: 150,
      assets: { glow: '#ff3d5a' },
    });
    await plantVirtualGood({
      sku: `${SKU_PREFIX}crown`,
      kind: 'badge',
      name: 'P102c Crown',
      priceCoins: 300,
      assets: { glyph: '👑' },
    });
    await plantVirtualGood({
      sku: `${SKU_PREFIX}comet`,
      kind: 'animation',
      name: 'P102c Comet',
      priceCoins: 5000,
      assets: { animation: 'fireworks' },
    });
    await grantCoins(buyerId, 500);

    await buyer.goto('/games/shop');
    await expect(buyer.getByTestId('coin-balance').filter({ visible: true })).toHaveText(
      'Balance: 500 coins',
    );
    await expect(item(buyer, `${SKU_PREFIX}comet`).getByTestId('shop-short')).toBeVisible();
    await expect(item(buyer, `${SKU_PREFIX}comet`).getByTestId('shop-buy')).toHaveCount(0);
    await axe(buyer);

    await item(buyer, `${SKU_PREFIX}ember`)
      .getByRole('button', { name: 'Buy P102c Ember for 150 coins' })
      .click();
    await buyer.waitForURL(/\/games\/shop\?done=bought/u);
    await expect(item(buyer, `${SKU_PREFIX}ember`).getByTestId('shop-item-status')).toHaveText(
      'Owned',
    );

    const stored = await economyOf(buyerId);
    expect(stored.inventory).toMatchObject({ [`${SKU_PREFIX}ember`]: 'purchase' });
    expect(stored.balance).toBe(350);
    expect(stored.ledger).toEqual([
      { reason: 'adjustment', delta: 500 },
      { reason: 'spend', delta: -150 },
    ]);
  });

  test('equips the skin into its slot and takes it off; the default arena stays on', async () => {
    await buyer.goto('/games/inventory');
    const ember = buyer
      .getByTestId('inventory-item')
      .filter({ visible: true })
      .and(buyer.locator(`[data-sku="${SKU_PREFIX}ember"]`));
    await ember.getByRole('button', { name: 'Equip P102c Ember' }).click();
    await buyer.waitForURL(/\/games\/inventory\?done=equipped/u);
    expect((await economyOf(buyerId)).equips).toEqual({ skin: `${SKU_PREFIX}ember` });
    await expect(ember).toHaveAttribute('data-equipped', 'true');

    const night = buyer
      .getByTestId('inventory-item')
      .filter({ visible: true })
      .and(buyer.locator('[data-sku="default"]'));
    await expect(night).toHaveAttribute('data-equipped', 'true');
    await expect(night.getByRole('button')).toHaveCount(0);
    await axe(buyer);

    await ember.getByRole('button', { name: 'Take off P102c Ember' }).click();
    await expect.poll(async () => (await economyOf(buyerId)).equips).toEqual({});
  });

  test('draws the ledger in words, and a pack’s Buy reaches the API', async () => {
    await plantCoinPack({ code: `${PACK_PREFIX}500`, coins: 500, amountMinor: 499 });
    await buyer.goto('/games/coins');
    const ledger = buyer.getByTestId('coins-ledger').filter({ visible: true });
    await expect(ledger.locator('tr[data-reason="spend"]')).toContainText('Spent in the shop');
    await expect(ledger.locator('tr[data-reason="adjustment"]')).toContainText('Added by JEIGER');
    const pack = buyer
      .getByTestId('coins-pack')
      .filter({ visible: true })
      .and(buyer.locator(`[data-pack="${PACK_PREFIX}500"]`));
    await expect(pack).toContainText('500 coins');
    await axe(buyer);

    await pack.getByTestId('coins-buy').click();
    // Locally Stripe is unconfigured (503, "nothing was spent"); with a key, Elements opens.
    await expect(
      buyer
        .getByRole('alert')
        .filter({ hasText: /Nothing was spent|could not be bought/u })
        .or(buyer.getByTestId('coins-no-stripe'))
        .or(buyer.locator('[data-testid="wallet-pay-step"]')),
    ).toBeVisible();
    expect((await economyOf(buyerId)).balance).toBe(350);
  });

  test('gifts an item to a friend: the friend owns it, the sender paid, no coin moved', async () => {
    await befriend(buyerId, friendId);
    await buyer.goto('/games/shop');
    await item(buyer, `${SKU_PREFIX}crown`).getByTestId('shop-gift').click();
    await buyer.waitForURL(/\/games\/shop\/gift\//u);
    await expect(buyer.getByTestId('gift-form')).toBeVisible();
    await axe(buyer);
    await buyer.getByTestId('gift-send').click();
    await buyer.waitForURL(/\/games\/shop\?done=gifted/u);

    const friend = await economyOf(friendId);
    expect(friend.inventory).toEqual({ [`${SKU_PREFIX}crown`]: 'gift' });
    expect(friend.ledger).toEqual([]);
    expect(friend.balance).toBe(0);
    expect((await economyOf(buyerId)).balance).toBe(50);
  });

  test('shows the catalogue without a Buy under the age gate', async () => {
    const seventeen = new Date();
    seventeen.setUTCFullYear(seventeen.getUTCFullYear() - 17);
    await setBirthdate(buyerId, seventeen.toISOString().slice(0, 10));
    await buyer.goto('/games/shop');
    await expect(buyer.getByTestId('economy-age').filter({ visible: true })).toContainText(
      'adults only',
    );
    await expect(item(buyer, `${SKU_PREFIX}comet`)).toBeVisible();
    await expect(buyer.getByTestId('shop-buy')).toHaveCount(0);
    await expect(buyer.getByTestId('shop-gift')).toHaveCount(0);
    await axe(buyer);
  });
});
