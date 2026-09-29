/**
 * The guest's menu and Order button (P98c · TASK-098c · `RST-3`).
 *
 * A restaurant opened through the real API (`openRestaurant`), a menu and two
 * ordering links written by its owner through P98a's routes, then read by a
 * **signed-out** visitor:
 *
 * - the listing draws Order and a Menu tab because it has links — keyed on the
 *   links, not on the `delivery` attribute (PRD §12 q887) — and Order lands on
 *   the Menu tab's Order panel;
 * - prices read in the menu's currency, a dish with no price says so, and the
 *   restaurant's marks show;
 * - a tap stores one referral (the link, its provider and mode, surface
 *   `business_page`) in a table with **no column for a person**, and sends the
 *   browser to the provider's page (answered by `page.route`, so no request
 *   leaves the machine);
 * - a link stopped after the page was drawn is refused in place, the guest
 *   stays, and nothing more is stored; with every link stopped the listing
 *   draws no Order at all.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

import { API_REQUIRED, apiIsUp } from './support/api';
import {
  DATABASE_REQUIRED,
  cleanUpMenusAndOrdering,
  closeRestaurant,
  databaseIsLocal,
  gateApiCall,
  openRestaurant,
  orderReferralColumns,
  orderReferralsOf,
  type OpenRestaurant,
} from './support/fixtures';

const PREFIX = 'p98cmenu';
const PROVIDER_HOST = 'https://order.p98c.example';

let restaurant: OpenRestaurant | undefined;
const links: { takeout: string; catering: string } = { takeout: '', catering: '' };

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  if (!(await apiIsUp()) || !(await databaseIsLocal())) return;

  restaurant = await openRestaurant(PREFIX);
  const token = restaurant.ownerToken;
  const base = `/businesses/${restaurant.businessId}`;

  const menu = await gateApiCall<{ id: string }>(`${base}/menus`, {
    method: 'POST',
    token,
    body: { name: 'Dinner', currency: 'USD' },
  });
  const section = await gateApiCall<{ id: string }>(`${base}/menus/${menu.id}/sections`, {
    method: 'POST',
    token,
    body: { name: 'Bowls' },
  });
  const dish = (body: Record<string, unknown>) =>
    gateApiCall(`${base}/menu-sections/${section.id}/items`, { method: 'POST', token, body });
  await dish({ name: 'Tonkotsu ramen', priceMinor: 1850, popular: true, position: 0 });
  await dish({ name: 'Market fish', priceMinor: null, position: 1 });
  await dish({ name: 'Yuzu sorbet', priceMinor: 650, available: false, position: 2 });

  for (const mode of ['takeout', 'catering'] as const) {
    // oxlint-disable-next-line no-await-in-loop -- two links, one after the other.
    const link = await gateApiCall<{ id: string }>(`${base}/ordering/links`, {
      method: 'POST',
      token,
      body: { provider: 'direct', mode, externalRef: `${PROVIDER_HOST}/${mode}` },
    });
    links[mode] = link.id;
  }
});

test.afterAll(async () => {
  if (restaurant === undefined) return;
  await cleanUpMenusAndOrdering(restaurant.businessId);
  await closeRestaurant(restaurant);
});

test.beforeEach(async ({ page }) => {
  test.skip(!(await apiIsUp()), API_REQUIRED);
  test.skip(restaurant === undefined, DATABASE_REQUIRED);
  // The provider's page, answered here: nothing leaves the machine.
  await page.route(`${PROVIDER_HOST}/**`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>Provider</title><h1>Provider checkout</h1>',
    }),
  );
});

test('a signed-out guest reads the menu from Order and orders takeout', async ({ page }) => {
  const slug = restaurant?.slug ?? '';
  const businessId = restaurant?.businessId ?? '';

  await page.goto(`/biz/${slug}`);
  const actions = page.getByRole('list', { name: 'Things you can do here' });
  // Keyed on the links: no account needed, so a link rather than a sign-in prompt.
  await actions.getByRole('link', { name: 'Order', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/biz/${slug}/menu#order$`, 'u'));
  await expect(page.getByRole('link', { name: 'Menu', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );

  await expect(page.getByRole('heading', { name: 'Dinner', level: 2 })).toBeVisible();
  const ramen = page.getByRole('listitem', { name: 'Tonkotsu ramen' });
  await expect(ramen).toContainText('$18.50');
  await expect(ramen).toContainText('Popular');
  await expect(page.getByRole('listitem', { name: 'Market fish' })).toContainText(
    'Price on request',
  );
  await expect(page.getByRole('listitem', { name: 'Yuzu sorbet' })).toContainText(
    'Unavailable today',
  );

  // `color-contrast` is the palette's defect, tracked by `a11y.spec.ts`'s own
  // expected-failure test, as every other spec here does.
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .disableRules(['color-contrast'])
    .analyze();
  expect(violations.map((violation) => violation.id)).toEqual([]);

  await page.getByRole('button', { name: 'Order takeout' }).click();
  await expect(page).toHaveURL(`${PROVIDER_HOST}/takeout`);
  await expect(page.getByRole('heading', { name: 'Provider checkout' })).toBeVisible();

  // One referral, as stored — and a table with nowhere to put who tapped.
  await expect
    .poll(() => orderReferralsOf(businessId))
    .toEqual([
      { linkId: links.takeout, provider: 'direct', mode: 'takeout', surface: 'business_page' },
    ]);
  expect(await orderReferralColumns()).toEqual([
    'id',
    'business_id',
    'link_id',
    'provider',
    'mode',
    'surface',
    'created_at',
  ]);
});

test('a link stopped after the page was drawn is refused in place, and Order goes', async ({
  page,
}) => {
  const slug = restaurant?.slug ?? '';
  const businessId = restaurant?.businessId ?? '';
  const before = (await orderReferralsOf(businessId)).length;

  await page.goto(`/biz/${slug}/menu`);
  const catering = page.getByRole('button', { name: 'Order catering' });
  await expect(catering).toBeVisible();

  // The owner stops offering catering while the guest is reading.
  await gateApiCall(`/businesses/${businessId}/ordering/links/${links.catering}/archive`, {
    method: 'POST',
    token: restaurant?.ownerToken ?? '',
  });
  await catering.click();
  await expect(page.getByText('That ordering link is not available.')).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/biz/${slug}/menu$`, 'u'));
  expect(await orderReferralsOf(businessId)).toHaveLength(before);

  // With the last link stopped, the listing offers no Order — the menu stays.
  await gateApiCall(`/businesses/${businessId}/ordering/links/${links.takeout}/archive`, {
    method: 'POST',
    token: restaurant?.ownerToken ?? '',
  });
  await page.goto(`/biz/${slug}`);
  await expect(page.getByRole('link', { name: 'Menu', exact: true })).toBeVisible();
  await expect(
    page
      .getByRole('list', { name: 'Things you can do here' })
      .getByRole('link', { name: 'Order', exact: true }),
  ).toHaveCount(0);
  await page.goto(`/biz/${slug}/menu`);
  await expect(page.getByRole('heading', { name: 'Order', level: 2 })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Dinner', level: 2 })).toBeVisible();
});
