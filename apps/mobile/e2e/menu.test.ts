/**
 * The guest's menu and Order button on the phone (P98c · TASK-098c · `RST-3`).
 *
 * What a device proves: a restaurant whose owner published a menu and linked
 * a takeout page draws **Order** on its listing (keyed on the link, q887), the
 * Order button opens the Menu screen with the dish priced in the menu's
 * currency, and a tap on **Order takeout** stores one referral with surface
 * `business_page` before the OS is handed the provider's page.
 *
 * What it cannot: the provider's page itself (the emulator has nowhere to
 * resolve it — the hand-off is the point) and the absent `Authorization`
 * header, which `test/p94e-restaurant-api.test.ts` proves against `fetch`.
 * Synchronization is off around the tap: the app backgrounds as the browser
 * opens, and Detox would otherwise wait for a backgrounded app to go idle.
 */

import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { by, device, element, waitFor } from 'detox';

import {
  cleanUpMenusAndOrdering,
  closeRestaurant,
  freshOrganizer,
  openRestaurant,
  orderReferralRows,
  plantMenuAndOrdering,
  stackIsReady,
  STACK_REQUIRED,
  type OpenRestaurant,
  type Organizer,
} from './support/fixtures';

const TIMEOUT = 30_000;
const ORDER_URL = 'https://order.p98c.example/takeout';

/** One `adb` call against the device under test. */
function adb(...args: string[]): string {
  return execFileSync('adb', ['-s', device.id, ...args], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
}

describe('TASK-098c on the phone — the menu and Order (P98c)', () => {
  let guest: Organizer;
  let restaurant: OpenRestaurant | undefined;
  let linkId = '';
  let ready = false;

  beforeAll(async () => {
    ready = await stackIsReady();
    if (!ready) return;
    restaurant = await openRestaurant('p98cmenu');
    linkId = (await plantMenuAndOrdering(restaurant, ORDER_URL)).linkId;
    guest = await freshOrganizer('p98cmenu-guest');

    await device.launchApp({ newInstance: true, permissions: { notifications: 'YES' } });
    await waitFor(element(by.id('login-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('login-email')).replaceText(guest.email);
    await element(by.id('login-password')).replaceText(guest.password);
    await element(by.id('login-submit')).tap();
    await waitFor(element(by.id('home-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
  });

  afterAll(async () => {
    if (restaurant === undefined) return;
    await cleanUpMenusAndOrdering(restaurant.businessId);
    await closeRestaurant(restaurant);
  });

  it('opens the menu from Order and hands the takeout page to the OS', async () => {
    if (!ready || restaurant === undefined) {
      console.warn(`Skipped\n${STACK_REQUIRED}`);
      return;
    }
    await device.launchApp({ newInstance: true, url: `jeiger://biz/${restaurant.slug}` });
    await waitFor(element(by.id('biz-order')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('biz-order')).tap();

    await waitFor(element(by.id('menu-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.text('$18.50')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.text('Price on request')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    assert.deepEqual(await orderReferralRows(restaurant.businessId), []);

    await device.disableSynchronization();
    let rows: Awaited<ReturnType<typeof orderReferralRows>> = [];
    let handed = false;
    adb('logcat', '-c');
    try {
      await element(by.id('menu-order-takeout-direct')).tap();
      // The row is written before the URL is answered; poll for it.
      for (let attempt = 0; attempt < 30 && rows.length === 0; attempt += 1) {
        // oxlint-disable-next-line no-await-in-loop -- a poll, one read at a time.
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        // oxlint-disable-next-line no-await-in-loop -- see above.
        rows = await orderReferralRows(restaurant.businessId);
      }
      // And the OS was handed the provider's page: the system's own record of a
      // VIEW intent carrying the answered URL. Not `dumpsys activity` — Chrome's
      // first-run screen replaces the intent it was started with (the browser
      // cannot load the page here anyway, by design).
      for (let attempt = 0; attempt < 15 && !handed; attempt += 1) {
        // oxlint-disable-next-line no-await-in-loop -- a poll, one read at a time.
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        handed = adb('logcat', '-d', '-s', 'ActivityTaskManager')
          .split(/\r?\n/u)
          .some(
            (line) =>
              line.includes('act=android.intent.action.VIEW') &&
              line.includes('dat=https://order.p98c.example/'),
          );
      }
    } finally {
      // The app is in the background behind the browser, so nothing can be
      // sent to it; a new instance comes back synchronised.
      await device.launchApp({ newInstance: true });
    }
    assert.deepEqual(rows, [{ linkId, mode: 'takeout', surface: 'business_page' }]);
    assert.ok(handed, 'no activity was started with the provider URL');
  });
});
