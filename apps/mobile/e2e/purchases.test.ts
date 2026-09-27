/**
 * Plans & purchases on a device with no store to buy from (P78 · TASK-078 ·
 * `PAY-1` mobile; ADR-086 §7).
 *
 * A real App Store or Play purchase needs a store account this repository does
 * not have (IMPLEMENTATION_PLAN §5), so what a device can prove here is the
 * other half: the build carries `expo-iap`'s native module, the app boots with
 * it, and a deployment that sells nothing at this store (`503
 * store_unavailable` — no `GOOGLE_PLAY_*` locally) is a sentence, not a crash
 * and not a button that fails. The purchase logic itself is `test/store-billing.test.ts`.
 */

import { by, device, element, expect as detoxExpect, waitFor } from 'detox';

import { freshOrganizer, stackIsReady, STACK_REQUIRED, type Organizer } from './support/fixtures';

const TIMEOUT = 30_000;

describe('TASK-078 on the phone — Plans & purchases without a store (P78)', () => {
  let account: Organizer;
  let ready = false;

  beforeAll(async () => {
    ready = await stackIsReady();
    if (!ready) return;
    account = await freshOrganizer('p78store');
  });

  it('says purchases are unavailable, and that nothing is held', async () => {
    if (!ready) {
      console.warn(`Skipped\n${STACK_REQUIRED}`);
      return;
    }
    await device.launchApp({
      delete: true,
      newInstance: true,
      permissions: { notifications: 'YES' },
    });
    await waitFor(element(by.id('login-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('login-email')).replaceText(account.email);
    await element(by.id('login-password')).replaceText(account.password);
    await element(by.id('login-submit')).tap();
    await waitFor(element(by.id('home-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    await element(by.id('tab-profile')).tap();
    await waitFor(element(by.id('link-settings')))
      .toBeVisible()
      .whileElement(by.id('profile-scroll'))
      .scroll(200, 'down');
    await element(by.id('link-settings')).tap();
    await waitFor(element(by.id('settings-purchases')))
      .toBeVisible()
      .whileElement(by.id('settings-scroll'))
      .scroll(200, 'down');
    await element(by.id('settings-purchases')).tap();

    // Plans & purchases is the plan screen since TASK-094i.
    await waitFor(element(by.id('plans-store-unavailable')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await detoxExpect(element(by.text('You are not subscribed to a plan.'))).toBeVisible();
    await detoxExpect(element(by.id('purchases-restore'))).not.toExist();
  });
});
