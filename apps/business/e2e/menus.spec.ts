/**
 * P98b's acceptance, end to end:
 *
 * > Vitest + Playwright over the flows; a11y.
 *
 * ## Serial, one owner, one listing
 *
 * 1. **The menu manager.** A menu in USD, a section, a dish with a price, a
 *    catalogued dietary mark, popular and a gallery photo — each asserted in
 *    what the **API stored** (P83d). A price nobody can read is refused on the
 *    Price box with the words kept (P88e); an empty one is stored as no price;
 *    a dish marked unavailable, taken off, a section renamed, the menu
 *    archived. With the Restaurant Suite switched off the dish form answers
 *    with the API's refusal and keeps what was typed.
 * 2. **Menu Vision.** Reading a photograph with no provider running answers
 *    the 503 worded by its status, and nothing is stored. A planted draft is
 *    listed, reviewed — the unmatched word shown, a price corrected, a dish
 *    removed, one added and marked — and applied as a menu; a second is
 *    discarded. Stored rows asserted each time.
 * 3. **Ordering.** A takeout link to the restaurant's own page (the one
 *    provider that ships) — a non-https address refused with the words kept,
 *    then linked, offered to guests on the public read, and stopped.
 * 4. **A Restaurant Host** (menus but not the listing) sees the section, may
 *    not upload, and is told why.
 *
 * axe on every page the flows reach.
 *
 * ## What is planted, and put back
 *
 * P81b's plantings (`openRestaurant`: the plan cells, the `restaurant` flag
 * and the plan holder; the owner stays `consumer`, ADR-176), one dietary attribute in the taxonomy's `dietary` group, the
 * `menu_vision` flag and cell — each read first and restored — and the menu
 * rows, which reference no business and so are removed by id.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { signIn } from './support/dashboard';
import {
  openRestaurant,
  restoreRestaurant,
  type RestaurantFlags,
  apiAs,
  apiIsUp,
  apiPublic,
  claimAndApprove,
  cleanUp,
  cleanUpMenus,
  databaseIsLocal,
  defaultPlanCell,
  grantBusinessRole,
  menuImportRows,
  ONE_PIXEL_PNG,
  photoIdsOf,
  plantDietaryMark,
  plantMenuDraft,
  removeDietaryMark,
  seedAccount,
  seedCategory,
  seedStaff,
  seedUnclaimedBusiness,
  setDefaultPlanCell,
  setFlagState,
  STACK_REQUIRED,
  type Account,
} from './support/fixtures';

const PREFIX = 'p98bmenu';
const MARK = 'p98b_vegan';
const MARK_LABEL = 'Plant based (p98b)';

interface Fixtures {
  readonly owner: Account;
  readonly host: Account;
  readonly businessId: string;
  readonly previousRestaurant: RestaurantFlags;
  readonly previousVisionFlag: string;
  readonly previousVisionCell: unknown;
}

interface StoredItem {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly priceMinor: number | null;
  readonly dietary: readonly string[];
  readonly popular: boolean;
  readonly photoIds: readonly string[];
  readonly available: boolean;
}
interface StoredMenu {
  readonly id: string;
  readonly name: string;
  readonly currency: string;
  readonly sections: readonly {
    readonly id: string;
    readonly name: string;
    readonly items: readonly StoredItem[];
  }[];
}

let fixtures: Fixtures | undefined;
let skipReason: string | undefined;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  if (!(await databaseIsLocal()) || !(await apiIsUp())) {
    skipReason = STACK_REQUIRED;
    return;
  }
  await cleanUp(PREFIX);

  const unique = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const owner = await seedAccount(`${PREFIX}own`);
  const host = await seedAccount(`${PREFIX}host`);
  const operator = await seedStaff(`${PREFIX}ops`, 'super_admin');
  const category = await seedCategory(`${PREFIX}-restaurants-${unique}`);
  const listing = await seedUnclaimedBusiness({
    name: `${PREFIX} The Menu House ${unique}`,
    slug: `${PREFIX}-menu-house-${unique}`,
    categoryId: category.id,
  });
  await claimAndApprove({ claimant: owner, operator, businessId: listing.id });
  await grantBusinessRole({
    userId: host.userId,
    businessId: listing.id,
    role: 'business.restaurant_host',
  });

  const previousRestaurant = await openRestaurant(owner.userId);
  await plantDietaryMark(MARK, MARK_LABEL);
  const previousVisionCell = await defaultPlanCell('menu_vision');
  await setDefaultPlanCell('menu_vision', true, [owner.userId]);
  const previousVisionFlag = await setFlagState('menu_vision', 'enabled');

  fixtures = {
    owner,
    host,
    businessId: listing.id,
    previousRestaurant,
    previousVisionFlag,
    previousVisionCell,
  };
});

test.afterAll(async () => {
  if (fixtures === undefined) return;
  await cleanUpMenus(fixtures.businessId);
  await removeDietaryMark(MARK);
  await setDefaultPlanCell('menu_vision', fixtures.previousVisionCell, [fixtures.owner.userId]);
  await setFlagState(
    'menu_vision',
    fixtures.previousVisionFlag === 'enabled' ? 'enabled' : 'disabled',
  );
  await restoreRestaurant(fixtures.previousRestaurant);
  await cleanUp(PREFIX);
});

/** WCAG 2.1 AA on the page as it stands; `color-contrast` is P28's palette question. */
async function expectAccessible(page: Page): Promise<void> {
  const axe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .disableRules(['color-contrast'])
    .analyze();
  expect(axe.violations).toEqual([]);
}

/** A test id on the screen now — Next keeps the previous route mounted and hidden (P52). */
function shown(page: Page, testId: string) {
  return page.getByTestId(testId).filter({ visible: true });
}

/** Fill and read back: WebKit may empty a field after `fill()` (P88d). */
async function fillIn(page: Page, testId: string, value: string): Promise<void> {
  const field = shown(page, testId);
  await expect(async () => {
    await field.fill(value);
    await expect(field).toHaveValue(value);
  }).toPass();
}

async function storedMenus(owner: Account, businessId: string): Promise<readonly StoredMenu[]> {
  const response = await apiAs(owner, `/businesses/${businessId}/menus`);
  expect(response.status).toBe(200);
  return ((await response.json()) as { menus: StoredMenu[] }).menus;
}

async function storedItem(
  owner: Account,
  businessId: string,
  name: string,
): Promise<StoredItem | undefined> {
  const menus = await storedMenus(owner, businessId);
  return menus
    .flatMap((menu) => menu.sections.flatMap((section) => section.items))
    .find((item) => item.name === name);
}

test('builds a menu by hand: sections, dishes, prices, marks, photos, and every refusal keeps the words', async ({
  page,
}) => {
  test.skip(fixtures === undefined, skipReason ?? STACK_REQUIRED);
  const seeded = fixtures;
  if (seeded === undefined) return;
  test.setTimeout(300_000);
  const { owner, businessId } = seeded;

  await signIn(page, owner);

  // A gallery photo for the dish, through the Photos page's own uploader.
  await page.goto(`/b/${businessId}/media`);
  await page.locator('input[type="file"]').setInputFiles({
    name: 'pixel.png',
    mimeType: 'image/png',
    buffer: ONE_PIXEL_PNG,
  });
  await expect
    .poll(async () => (await photoIdsOf(businessId)).length, { timeout: 60_000 })
    .toBeGreaterThan(0);
  const [photoId] = await photoIdsOf(businessId);

  // The section is in the sidebar, and the list says there is nothing yet.
  await page.goto(`/b/${businessId}`);
  await page.getByRole('link', { name: 'Menus', exact: true }).first().click();
  await expect(page).toHaveURL(new RegExp(`/b/${businessId}/menus$`, 'u'));
  await expect(page.getByText(/No menus yet/u)).toBeVisible();
  await expectAccessible(page);

  // A menu in USD.
  await fillIn(page, 'menu-name', 'Dinner');
  await fillIn(page, 'menu-currency', 'usd');
  await shown(page, 'menu-create').click();
  await expect(page).toHaveURL(/\/menus\/[0-9a-f-]{36}$/u, { timeout: 30_000 });
  let menus = await storedMenus(owner, businessId);
  expect(menus.map((menu) => [menu.name, menu.currency])).toEqual([['Dinner', 'USD']]);
  const menuId = menus[0]?.id ?? '';

  // A section.
  await fillIn(page, 'section-name', 'Mains');
  await shown(page, 'section-create').click();
  await expect(page.getByText('The section was added.')).toBeVisible({ timeout: 30_000 });
  await page.reload();
  menus = await storedMenus(owner, businessId);
  const sectionId = menus[0]?.sections[0]?.id ?? '';
  expect(menus[0]?.sections.map((section) => section.name)).toEqual(['Mains']);
  await expectAccessible(page);

  // A dish: an unreadable price first — refused on the box, the words kept.
  await shown(page, `dish-add-${sectionId}`).click();
  await expect(page).toHaveURL(/\/dishes\/new\?section=/u);
  await fillIn(page, 'dish-name', 'Mushroom risotto');
  await fillIn(page, 'dish-description', 'Arborio, porcini, parmesan');
  await fillIn(page, 'dish-price', 'market');
  await shown(page, 'dish-save').click();
  await expect(page.getByText(/Type the price as a number/u).first()).toBeVisible({
    timeout: 30_000,
  });
  await expect(shown(page, 'dish-name')).toHaveValue('Mushroom risotto');
  expect(await storedItem(owner, businessId, 'Mushroom risotto')).toBeUndefined();
  await expectAccessible(page);

  // Then a real one, with a mark, popular and the photo.
  await fillIn(page, 'dish-price', '18.50');
  await shown(page, `dish-dietary-${MARK}`).check();
  await shown(page, 'dish-popular').check();
  await page.getByLabel('#1').check();
  await shown(page, 'dish-save').click();
  await expect(page).toHaveURL(new RegExp(`/menus/${menuId}\\?done=dish`, 'u'), {
    timeout: 30_000,
  });
  await expect(page.getByText('The dish was added.')).toBeVisible();
  let item = await storedItem(owner, businessId, 'Mushroom risotto');
  expect(item).toMatchObject({
    description: 'Arborio, porcini, parmesan',
    priceMinor: 1_850,
    dietary: [MARK],
    popular: true,
    photoIds: [photoId],
    available: true,
  });
  await expect(shown(page, `dish-${item?.id ?? ''}`)).toContainText('$18.50');
  await expect(shown(page, `dish-${item?.id ?? ''}`)).toContainText(MARK_LABEL);

  // Edit: no printed price, off today.
  await page.getByRole('link', { name: 'Edit Mushroom risotto' }).click();
  await expect(page).toHaveURL(/\/dishes\/[0-9a-f-]{36}$/u, { timeout: 30_000 });
  await expect(shown(page, 'dish-price')).toHaveValue('18.50');
  await fillIn(page, 'dish-price', '');
  await shown(page, 'dish-available').uncheck();
  await shown(page, 'dish-save').click();
  await expect(page.getByText('Saved.')).toBeVisible({ timeout: 30_000 });
  item = await storedItem(owner, businessId, 'Mushroom risotto');
  expect(item).toMatchObject({ priceMinor: null, available: false, dietary: [MARK] });
  await expectAccessible(page);

  // With the Restaurant Suite off here, the write answers — and the words stay.
  await setFlagState('restaurant', 'disabled');
  try {
    await fillIn(page, 'dish-name', 'Wild mushroom risotto');
    await shown(page, 'dish-save').click();
    await expect(page.getByRole('alert').filter({ hasText: /not available/iu })).toBeVisible({
      timeout: 30_000,
    });
    await expect(shown(page, 'dish-name')).toHaveValue('Wild mushroom risotto');
    expect((await storedItem(owner, businessId, 'Mushroom risotto'))?.name).toBe(
      'Mushroom risotto',
    );
  } finally {
    await setFlagState('restaurant', 'enabled');
  }

  // Taken off the menu — never gated, nothing deleted.
  await shown(page, 'dish-archive').click();
  await expect(page).toHaveURL(new RegExp(`/menus/${menuId}\\?done=dish-archived`, 'u'), {
    timeout: 30_000,
  });
  expect(await storedItem(owner, businessId, 'Mushroom risotto')).toBeUndefined();

  // A section renamed, then the menu archived with it.
  await page.getByText('Section settings').click();
  await fillIn(page, `section-name-${sectionId}`, 'Mains & grills');
  await shown(page, `section-save-${sectionId}`).click();
  await expect(page.getByText('Saved.').filter({ visible: true }).first()).toBeVisible({
    timeout: 30_000,
  });
  expect((await storedMenus(owner, businessId))[0]?.sections[0]?.name).toBe('Mains & grills');

  await shown(page, 'menu-archive').click();
  await expect(page).toHaveURL(new RegExp(`/b/${businessId}/menus\\?done=archived`, 'u'), {
    timeout: 30_000,
  });
  await expect(shown(page, 'menus-done')).toBeVisible();
  expect(await storedMenus(owner, businessId)).toEqual([]);
});

test('Menu Vision: an unavailable reading stores nothing; a draft is reviewed, applied or discarded', async ({
  page,
}) => {
  test.skip(fixtures === undefined, skipReason ?? STACK_REQUIRED);
  const seeded = fixtures;
  if (seeded === undefined) return;
  test.setTimeout(240_000);
  const { owner, businessId } = seeded;
  const [photoId] = await photoIdsOf(businessId);
  expect(photoId).toBeDefined();

  await signIn(page, owner);
  await page.goto(`/b/${businessId}/menus/vision`);
  await expect(page.getByText('No drafts are waiting.')).toBeVisible();
  await expectAccessible(page);

  // No provider runs here (the prompt ships unregistered): the 503 worded by its status.
  await page.getByLabel('Menu photo', { exact: true }).selectOption({ index: 1 });
  await fillIn(page, 'vision-currency', 'USD');
  await shown(page, 'vision-read').click();
  await expect(page.getByText(/Menu Vision could not read menus just now/u)).toBeVisible({
    timeout: 60_000,
  });
  await expect(shown(page, 'vision-currency')).toHaveValue('USD');
  expect(await menuImportRows(businessId)).toEqual([]);

  // A draft as the model would have left it.
  const draftId = await plantMenuDraft({
    businessId,
    mediaId: photoId ?? '',
    currency: 'USD',
    draft: {
      name: 'Menu',
      description: null,
      sections: [
        {
          name: 'Starters',
          description: null,
          items: [
            { name: 'Tomato soup', description: null, priceMinor: 750, dietary: [] },
            { name: 'Daily specials', description: null, priceMinor: null, dietary: [] },
          ],
        },
      ],
    },
    unmatchedDietary: ['organic'],
  });
  const discardId = await plantMenuDraft({
    businessId,
    mediaId: photoId ?? '',
    currency: 'EUR',
    draft: {
      name: 'Brunch',
      description: null,
      sections: [{ name: 'Eggs', description: null, items: [] }],
    },
    unmatchedDietary: [],
  });

  await page.reload();
  await expect(shown(page, `vision-draft-${draftId}`)).toBeVisible();
  await expect(shown(page, `vision-draft-${discardId}`)).toBeVisible();
  await page.getByRole('link', { name: 'Review the draft Menu' }).click();
  await expect(page).toHaveURL(new RegExp(`/menus/vision/${draftId}$`, 'u'));
  await expect(shown(page, 'draft-unmatched')).toContainText('organic');
  await expectAccessible(page);

  await fillIn(page, 'draft-name', 'Lunch');
  await fillIn(page, 'draft-price-0-0', '8');
  await page.getByRole('button', { name: 'Remove the dish Daily specials' }).click();
  await shown(page, 'draft-add-dish-0').click();
  const added = shown(page, 'draft-item-0-1');
  await added.getByLabel('Dish 2', { exact: true }).fill('Garden salad');
  await added.getByLabel(/^Price/u).fill('9.25');
  await added.getByLabel(MARK_LABEL).check();
  await shown(page, 'draft-apply').click();
  await expect(page).toHaveURL(/\/menus\/[0-9a-f-]{36}$/u, { timeout: 30_000 });

  const menus = await storedMenus(owner, businessId);
  expect(menus.map((menu) => [menu.name, menu.currency])).toEqual([['Lunch', 'USD']]);
  expect(
    menus[0]?.sections.flatMap((section) =>
      section.items.map((dish) => [dish.name, dish.priceMinor, dish.dietary]),
    ),
  ).toEqual([
    ['Tomato soup', 800, []],
    ['Garden salad', 925, [MARK]],
  ]);
  const rows = await menuImportRows(businessId);
  expect(rows.find((row) => row.id === draftId)).toMatchObject({
    status: 'applied',
    applied_menu_id: menus[0]?.id,
  });

  // The applied draft is a sentence now, not an editor.
  await page.goto(`/b/${businessId}/menus/vision/${draftId}`);
  await expect(shown(page, 'draft-closed')).toBeVisible();
  await expect(shown(page, 'draft-apply')).toHaveCount(0);

  // The other is discarded.
  await page.goto(`/b/${businessId}/menus/vision/${discardId}`);
  await shown(page, 'draft-discard').click();
  await expect(page).toHaveURL(/\/menus\/vision\?done=discarded$/u, { timeout: 30_000 });
  await expect(page.getByText('No drafts are waiting.')).toBeVisible();
  expect((await menuImportRows(businessId)).find((row) => row.id === discardId)?.status).toBe(
    'discarded',
  );
});

test('links the restaurant’s own ordering page, offers it to guests, and stops', async ({
  page,
}) => {
  test.skip(fixtures === undefined, skipReason ?? STACK_REQUIRED);
  const seeded = fixtures;
  if (seeded === undefined) return;
  test.setTimeout(180_000);
  const { owner, businessId } = seeded;

  await signIn(page, owner);
  await page.goto(`/b/${businessId}/menus/ordering`);
  await expect(page.getByText(/No ordering links yet/u)).toBeVisible();
  await expectAccessible(page);

  await shown(page, 'ordering-choice').selectOption('direct:takeout');
  await fillIn(page, 'ordering-ref', 'http://order.example.com/p98b');
  await shown(page, 'ordering-link').click();
  await expect(page.getByRole('alert').filter({ hasText: /https/iu }).first()).toBeVisible({
    timeout: 30_000,
  });
  await expect(shown(page, 'ordering-ref')).toHaveValue('http://order.example.com/p98b');

  await fillIn(page, 'ordering-ref', 'https://order.example.com/p98b');
  await shown(page, 'ordering-link').click();
  // The link arriving in the list is the answer; the form remounts with what is still offered.
  await expect(shown(page, 'ordering-links')).toBeVisible({ timeout: 30_000 });
  await expect(shown(page, 'ordering-links')).toContainText('Your own ordering page · Takeout');
  await expect(shown(page, 'ordering-links')).toContainText('Offered to guests');
  // Takeout is linked, so it is no longer offered; delivery still is.
  await expect(page.locator('option[value="direct:takeout"]')).toHaveCount(0);
  await expect(page.locator('option[value="direct:delivery"]')).toHaveCount(1);
  await expectAccessible(page);

  const linked = (await (
    await apiAs(owner, `/businesses/${businessId}/ordering/links`)
  ).json()) as { links: { id: string; provider: string; mode: string; externalRef: string }[] };
  expect(linked.links.map((link) => [link.provider, link.mode, link.externalRef])).toEqual([
    ['direct', 'takeout', 'https://order.example.com/p98b'],
  ]);
  const publicRead = (await (await apiPublic(`/restaurants/${businessId}/ordering`)).json()) as {
    options: { provider: string; mode: string }[];
  };
  expect(publicRead.options.map((option) => [option.provider, option.mode])).toEqual([
    ['direct', 'takeout'],
  ]);

  const linkId = linked.links[0]?.id ?? '';
  await shown(page, `ordering-unlink-${linkId}`).click();
  await expect(page.getByText(/No ordering links yet/u)).toBeVisible({ timeout: 30_000 });
  const after = (await (await apiPublic(`/restaurants/${businessId}/ordering`)).json()) as {
    options: unknown[];
  };
  expect(after.options).toEqual([]);
});

test('a Restaurant Host works the menus, and is told why they cannot upload a photograph', async ({
  page,
}) => {
  test.skip(fixtures === undefined, skipReason ?? STACK_REQUIRED);
  const seeded = fixtures;
  if (seeded === undefined) return;
  test.setTimeout(120_000);

  await signIn(page, seeded.host);
  await page.goto(`/b/${seeded.businessId}/menus`);
  await expect(page.getByRole('heading', { level: 1, name: 'Menus' })).toBeVisible();
  await expect(shown(page, 'menu-list')).toContainText('Lunch');
  await page.goto(`/b/${seeded.businessId}/menus/vision`);
  await expect(shown(page, 'vision-no-upload')).toContainText('permission.business.edit');
  await expect(page.locator('input[type="file"]')).toHaveCount(0);
  await expectAccessible(page);
});
