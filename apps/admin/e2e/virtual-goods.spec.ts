/**
 * The virtual-goods consoles in a browser (P102d · TASK-102d over P102a's
 * `/admin/virtual-goods/items` and P102b's `/admin/coin-packs`; `RPS-8`,
 * `MON-1`).
 *
 * ## What it proves
 *
 * 1. **The asset and skin manager** (the Games landing's panel, Community
 *    Manager = `permission.games.manage`): an item whose name speaks of money
 *    is refused with the guard's words and **nothing is stored**, and what was
 *    typed survives the refusal; an item whose assets are not a colour is
 *    refused for its assets; a clean one is stored exactly as typed (a drop
 *    rate typed as 2.5% is 0.025, colours lower-cased) and drawn with its
 *    colours; an edit is stored; and a row renamed **behind the API's back** is
 *    named "refused at the till" — where the API refuses it.
 * 2. **Monetization ▸ Virtual Goods** (Super Admin): the flag reads
 *    `disabled`, the legal checklist reads "not signed" with B5 and section E;
 *    unset earn rules read "earns nothing" and a written rule reads as its
 *    sentence (then is put back exactly).
 * 3. **Coin packs** (Finance/Billing = `permission.plan.edit`): a code that
 *    promises chance is refused with nothing stored; a pack is created off
 *    sale, priced, mapped to a store product and put on sale, each checked in
 *    the database; a planted reversed purchase shows **400 unrecovered** from
 *    `GET /admin/coin-packs/sales`. Finance holds neither `config.read` nor
 *    `flag.read`, and the page names the key rather than inventing a state.
 * 4. **The Read-only Auditor** sees both pages and no control.
 * 5. **axe** on both pages with the forms, the refusal and the edit open.
 *
 * Every item and pack carries this run's prefix and is deleted after; the
 * planted charge stays, as a ledger row does. The `virtual_goods` flag and the
 * earn rules are put back as found.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Cookie, type Locator, type Page } from '@playwright/test';

import { sessionCookies, useSession } from './support/console';
import {
  apiIsUp,
  cleanUpAccounts,
  cleanUpCoinPacks,
  cleanUpVirtualGoods,
  coinPackRow,
  databaseIsLocal,
  flagState,
  globalConfigValue,
  plantReversedCoinPurchase,
  relaxInternalMfa,
  renameVirtualGoodBySql,
  restoreFlagState,
  restoreGlobalConfig,
  restoreInternalMfa,
  seedStaff,
  STACK_REQUIRED,
  virtualGoodRow,
  writeConfig,
  type StaffAccount,
} from './support/fixtures';

const PREFIX = 'p102dvg';
const RUN = Date.now().toString(36);
/** SKUs are `[a-z0-9_]`, at most 32. */
const SKU = `p102d_${RUN}`;
const CODE = `p102d-${RUN}`;
const EARN_KEY = 'virtual_goods.earn_rules';

let manager: StaffAccount | undefined;
let managerSession: readonly Cookie[] = [];
let adminSession: readonly Cookie[] = [];
let financeSession: readonly Cookie[] = [];
let auditorSession: readonly Cookie[] = [];
let flagBefore: string | undefined;
let earnBefore: { value: unknown } | undefined;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  if (!(await databaseIsLocal()) || !(await apiIsUp())) return;

  await relaxInternalMfa();
  await cleanUpVirtualGoods('p102d_');
  await cleanUpCoinPacks('p102d-');
  await cleanUpAccounts(PREFIX);
  flagBefore = await flagState('virtual_goods');
  earnBefore = await globalConfigValue(EARN_KEY);

  manager = await seedStaff({ prefix: `${PREFIX}-cm`, role: 'community_manager' });
  const admin = await seedStaff({ prefix: `${PREFIX}-sa`, role: 'super_admin' });
  const finance = await seedStaff({ prefix: `${PREFIX}-fin`, role: 'finance_billing' });
  const auditor = await seedStaff({ prefix: `${PREFIX}-ro`, role: 'readonly_auditor' });
  managerSession = await sessionCookies(browser, manager);
  adminSession = await sessionCookies(browser, admin);
  financeSession = await sessionCookies(browser, finance);
  auditorSession = await sessionCookies(browser, auditor);
});

test.afterAll(async () => {
  if (!(await databaseIsLocal())) return;
  await cleanUpVirtualGoods('p102d_');
  await cleanUpCoinPacks('p102d-');
  await restoreGlobalConfig(EARN_KEY, earnBefore);
  if (flagBefore !== undefined) await restoreFlagState('virtual_goods', flagBefore);
  await cleanUpAccounts(PREFIX);
  await restoreInternalMfa();
});

test.beforeEach(() => {
  test.skip(manager === undefined, STACK_REQUIRED);
});

/** Fill a field and read it back — WebKit can leave a controlled input empty (P88d). */
async function fill(scope: Locator, label: string, value: string): Promise<void> {
  const field = scope.getByLabel(label, { exact: true });
  await expect(async () => {
    await field.fill(value);
    await expect(field).toHaveValue(value);
  }).toPass();
}

async function expectNoAxeViolations(page: Page, name: string): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    // Tracked separately for every console screen (a11y.spec.ts's header).
    .disableRules(['color-contrast'])
    .analyze();
  expect(
    violations.map((violation) => `${violation.id}: ${violation.help}`),
    name,
  ).toEqual([]);
}

function catalogueRow(page: Page, sku: string) {
  return page
    .getByRole('table', { name: /Every catalogue item, its look/u })
    .getByRole('row')
    .filter({ hasText: sku })
    .filter({ visible: true });
}

test('the asset and skin manager refuses what the guard refuses and stores what it passes', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await useSession(page, managerSession);
  await page.goto('/games');
  await expect(page.getByRole('heading', { level: 1, name: 'Games' })).toBeVisible();
  // The seeded free default is listed, drawn, and passes.
  await expect(catalogueRow(page, 'default').first()).toContainText('passes');

  const add = page.getByRole('form', { name: 'Add an item' });
  const jackpot = `${SKU}_jackpot`;
  await fill(add, 'SKU', jackpot);
  await add.getByLabel('Kind', { exact: true }).selectOption('arena_theme');
  await fill(add, 'Name', 'Jackpot Floor');
  await fill(add, 'Price in coins', '400');
  await fill(add, 'Floor colour', '#112233');
  await fill(add, 'Grid colour', '#223344');
  await fill(add, 'Accent colour', '#334455');
  await add.getByRole('button', { name: 'Add item' }).click();

  const refusal = add.getByRole('alert').filter({ hasText: 'The compliance guard refused this:' });
  await expect(refusal).toContainText(
    'A cosmetic may not speak of money, redemption, transfer or wagering — rename it. (jackpot)',
  );
  expect(await virtualGoodRow(jackpot)).toBeUndefined();
  // What was typed survives the refusal (P88e).
  await expect(add.getByLabel('Name', { exact: true })).toHaveValue('Jackpot Floor');
  await expectNoAxeViolations(page, 'the catalogue with a refusal showing');

  // A colour that is not a colour is the guard's too, for the assets.
  const aurora = `${SKU}_aurora`;
  await fill(add, 'SKU', aurora);
  await fill(add, 'Name', 'Aurora');
  await fill(add, 'Grid colour', 'red');
  await add.getByRole('button', { name: 'Add item' }).click();
  await expect(
    add.getByRole('alert').filter({ hasText: 'The assets do not match what this kind draws.' }),
  ).toBeVisible();
  expect(await virtualGoodRow(aurora)).toBeUndefined();

  await fill(add, 'Grid colour', '#AABBCC');
  await fill(add, 'Drop rate (%)', '2.5');
  await add.getByRole('checkbox', { name: 'Active' }).click();
  await add.getByRole('button', { name: 'Add item' }).click();
  await expect(page.getByText('Item added.', { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/games\?done=item_created$/u);
  expect(await virtualGoodRow(aurora)).toMatchObject({
    kind: 'arena_theme',
    name: 'Aurora',
    priceCoins: 400,
    dropRate: 0.025,
    active: true,
    assets: { floor: '#112233', grid: '#aabbcc', accent: '#334455' },
  });
  const row = catalogueRow(page, aurora);
  await expect(row).toContainText('grid #aabbcc');
  await expect(row).toContainText('400 coins');
  await expect(row).toContainText('2.5%');
  await expect(row).toContainText('passes');
  await expect(page.getByTestId('drop-rate-summary')).toContainText('2.5%');

  // An edit, through the item's own form.
  await page.getByText(`${aurora} — Aurora`, { exact: true }).click();
  const edit = page.getByRole('form', { name: `Edit ${aurora}` });
  await fill(edit, 'Price in coins', '450');
  await expectNoAxeViolations(page, 'the catalogue with an edit open');
  await edit.getByRole('button', { name: `Save ${aurora}` }).click();
  await expect(page.getByText('Item saved.', { exact: true })).toBeVisible();
  expect((await virtualGoodRow(aurora))?.priceCoins).toBe(450);

  // A row edited behind the API's back is named before a buyer meets it.
  await renameVirtualGoodBySql(aurora, 'Aurora Cash Prize');
  await page.goto('/games');
  const refused = catalogueRow(page, aurora);
  await expect(refused).toContainText('refused at the till');
  await expect(refused).toContainText('(cash, prize)');
});

test('Virtual Goods explains the flag, the checklist and the earn rule as they stand', async ({
  page,
}) => {
  await useSession(page, adminSession);
  await page.goto('/monetization/virtual-goods');
  await expect(page.getByRole('heading', { level: 1, name: 'Virtual Goods' })).toBeVisible();
  await expect(page.getByTestId('virtual-goods-flag')).toContainText(
    `virtual_goods is ${flagBefore ?? 'not catalogued in this database'}.`,
  );
  if (flagBefore === 'disabled') {
    await expect(page.getByText(/nothing on the checklist is signed/u)).toHaveCount(0);
  }
  await expect(page.getByText('not signed', { exact: true })).toBeVisible();
  await expect(page.getByText(/B5 Refunds of unspent coins, and on erasure/u)).toBeVisible();
  await expect(
    page.getByRole('table', { name: /Section E/u }).getByRole('row', { name: /Canada \(CA\)/u }),
  ).toContainText('no');
  await expect(page.getByTestId('virtual-goods-age')).toContainText('everywhere');

  if (earnBefore === undefined) {
    await expect(page.getByTestId('virtual-goods-earn')).toContainText(
      'Not set, so a game earns nothing.',
    );
  }
  await writeConfig(EARN_KEY, { perGame: 5, dailyCap: 50 });
  try {
    await page.goto('/monetization/virtual-goods');
    await expect(page.getByTestId('virtual-goods-earn')).toContainText(
      'earns 5 coins, winner and loser alike, up to 50 a UTC day.',
    );
  } finally {
    await restoreGlobalConfig(EARN_KEY, earnBefore);
  }
  await expectNoAxeViolations(page, 'Virtual Goods as a Super Admin');
});

test('coin packs: refused for chance, created off sale, priced, mapped, sold, and the unrecovered figure', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await useSession(page, financeSession);
  await page.goto('/monetization/virtual-goods');
  // Finance/Billing holds neither key; the page names them rather than guessing.
  await expect(page.getByTestId('virtual-goods-flag')).toContainText(
    'Not readable without permission.flag.read.',
  );
  await expect(page.getByTestId('virtual-goods-earn')).toContainText(
    'Not readable without permission.config.read.',
  );

  const create = page.getByRole('form', { name: 'Create a coin pack' });
  await fill(create, 'Code', `${CODE}-mystery`);
  await fill(create, 'Coins', '10');
  await create.getByRole('button', { name: 'Create pack (off sale)' }).click();
  await expect(
    create.getByRole('alert').filter({ hasText: 'The compliance guard refused this:' }),
  ).toContainText('its code may not promise chance. (mystery)');
  expect(await coinPackRow(`${CODE}-mystery`)).toBeUndefined();
  await expect(create.getByLabel('Code', { exact: true })).toHaveValue(`${CODE}-mystery`);

  const code = `${CODE}-500`;
  await fill(create, 'Code', code);
  await fill(create, 'Coins', '500');
  await create.getByRole('button', { name: 'Create pack (off sale)' }).click();
  await expect(
    page.getByText('Pack created, off sale. Price it, then put it on sale.', { exact: true }),
  ).toBeVisible();
  expect(await coinPackRow(code)).toMatchObject({ coins: 500, active: false, prices: [] });

  await page.getByLabel(new RegExp(`^Prices for ${code} `, 'u')).fill('* USD 499\nGB GBP 399');
  await page.getByRole('button', { name: `Save prices for ${code}` }).click();
  await expect(page.getByText('Prices saved.', { exact: true })).toBeVisible();
  expect((await coinPackRow(code))?.prices).toEqual(['* USD 499', 'GB GBP 399']);

  const stores = page.getByRole('form', { name: `Store products for ${code}` });
  await fill(stores, 'Play Store product', `${CODE.replaceAll('-', '_')}_500`);
  await stores.getByRole('button', { name: `Save store products for ${code}` }).click();
  await expect(page.getByText('Store products saved.', { exact: true })).toBeVisible();
  expect((await coinPackRow(code))?.storeProducts).toEqual({
    google: `${CODE.replaceAll('-', '_')}_500`,
  });

  await page.getByRole('button', { name: `Put on sale: ${code}` }).click();
  await expect(page.getByText('Sale state changed.', { exact: true })).toBeVisible();
  expect((await coinPackRow(code))?.active).toBe(true);

  const packRow = () =>
    page
      .getByRole('table', { name: /Every coin pack/u })
      .getByRole('row')
      .filter({ hasText: code })
      .filter({ visible: true });
  await expect(packRow()).toContainText('on sale');
  await expect(packRow()).toContainText('0 of 0');

  // A purchase a refund reversed after the coins were spent (q1020).
  await plantReversedCoinPurchase((await coinPackRow(code))?.id ?? '');
  await page.goto('/monetization/virtual-goods');
  const cells = packRow().getByRole('cell');
  await expect(packRow()).toContainText('1 of 1');
  await expect(cells.filter({ hasText: /^400$/u })).toHaveCount(1);
  await expect(cells.filter({ hasText: /^100$/u })).toHaveCount(1);
  await expectNoAxeViolations(page, 'Virtual Goods as Finance/Billing');
});

test('the Read-only Auditor sees both consoles and no control', async ({ page }) => {
  await useSession(page, auditorSession);

  await page.goto('/games');
  await expect(page.getByRole('table', { name: /Every catalogue item, its look/u })).toBeVisible();
  await expect(page.getByRole('form', { name: 'Add an item' })).toHaveCount(0);
  await expect(page.getByText(/and not permission\.games\.manage/u)).toBeVisible();

  await page.goto('/monetization/virtual-goods');
  await expect(page.getByRole('table', { name: /Every coin pack/u })).toBeVisible();
  await expect(page.getByRole('form', { name: 'Create a coin pack' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Put on sale|Take off sale/u })).toHaveCount(0);
  await expect(page.getByText(/and not permission\.plan\.edit/u)).toBeVisible();
});
