/**
 * TASK-090e's acceptance on the phone — **the marketing opt-in** (P90e;
 * `CMS-1`, `NOT-1`; PRD §12 q731, q742).
 *
 * Marketing is explicit opt-in everywhere: a fresh account has consented to
 * nothing, and the phone's notification settings are where it says yes. So
 * the screen is opened the way the inbox's link opens it
 * (`jeiger://settings/notifications`) and the switch is checked **against the
 * table** (`notification_preferences`), not only on screen (P83d):
 *
 * - the marketing family draws its consent switch and no SMS switch;
 * - no other family draws an "offers" switch, because theirs decides nothing;
 * - turning the consent on stores `marketing_opt_in = true` and turning it off
 *   stores `false` — the second is how a campaign stops reaching somebody.
 *
 * ## What it needs
 *
 * `api-core` and the device recipe in the README (embedded-bundle APK,
 * `-c android.attached.debug`, `adb reverse tcp:3001 tcp:3001`). Without the
 * stack every case skips with the commands. Plain-value assertions use
 * `node:assert`: under Detox the global `expect` is Detox's element matcher.
 */

import { deepStrictEqual } from 'node:assert/strict';

import { by, device, element, expect as detoxExpect, waitFor } from 'detox';

import {
  STACK_REQUIRED,
  freshOrganizer,
  grantAndroidPermissions,
  marketingPreference,
  stackIsReady,
  type Organizer,
} from './support/fixtures';

const PREFIX = 'p90econsent';
const TIMEOUT = 60_000;
const FIRST_LAUNCH = 150_000;

/** Scroll the grid until `testID` is on screen (Detox's `toBeVisible` means 75 %). */
async function scrollTo(testID: string): Promise<void> {
  await waitFor(element(by.id(testID)))
    .toBeVisible()
    .whileElement(by.id('preference-grid'))
    .scroll(300, 'down');
}

/** Poll the stored preference until it says what the tap should have written. */
async function awaitConsent(userId: string, expected: boolean): Promise<void> {
  const deadline = Date.now() + TIMEOUT;
  let last: Awaited<ReturnType<typeof marketingPreference>> = null;
  while (Date.now() < deadline) {
    // oxlint-disable-next-line no-await-in-loop -- a poll, one read at a time.
    last = await marketingPreference(userId);
    if (last?.marketingOptIn === expected) return;
    // oxlint-disable-next-line no-await-in-loop -- a poll's pause.
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  deepStrictEqual(last?.marketingOptIn, expected, 'the consent was not stored');
}

describe('TASK-090e on the phone — the marketing opt-in (P90e)', () => {
  let ana: Organizer;
  let ready = false;

  beforeAll(async () => {
    ready = await stackIsReady();
    if (!ready) return;
    ana = await freshOrganizer(`${PREFIX}-ana`);
  });

  const itWhenReady = (name: string, body: () => Promise<void>): void => {
    it(name, async () => {
      if (!ready) {
        console.warn(`Skipped: ${name}\n${STACK_REQUIRED}`);
        return;
      }
      await body();
    });
  };

  itWhenReady('Ana signs in', async () => {
    await device.launchApp({ newInstance: true, permissions: { notifications: 'YES' } });
    if (device.getPlatform() === 'android') {
      await device.terminateApp();
      grantAndroidPermissions(device.id, ['android.permission.POST_NOTIFICATIONS']);
      await device.launchApp({ newInstance: true });
    }
    await waitFor(element(by.id('login-screen')))
      .toBeVisible()
      .withTimeout(FIRST_LAUNCH);
    await element(by.id('login-email')).replaceText(ana.email);
    await element(by.id('login-password')).replaceText(ana.password);
    await element(by.id('login-submit')).tap();
    await waitFor(element(by.id('home-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
  });

  itWhenReady('a fresh account has consented to nothing', async () => {
    deepStrictEqual(await marketingPreference(ana.userId), null);

    await device.openURL({ url: 'jeiger://settings/notifications' });
    await waitFor(element(by.id('preference-grid')))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    // No family but marketing offers a switch that decides nothing (q742).
    for (const family of ['account', 'reviews_content', 'business', 'events', 'dating', 'new']) {
      // oxlint-disable-next-line no-await-in-loop -- one element query at a time.
      await detoxExpect(element(by.id(`pref-${family}-marketing`))).not.toExist();
      // oxlint-disable-next-line no-await-in-loop -- one element query at a time.
      await detoxExpect(element(by.id(`pref-${family}-consent`))).not.toExist();
    }

    await scrollTo('pref-marketing-consent');
    await detoxExpect(element(by.text('Send me news and offers from JEIGER'))).toExist();
    // Marketing is never sent by text: no SMS switch under the consent.
    await detoxExpect(element(by.id('pref-marketing-sms'))).not.toExist();
  });

  itWhenReady('turning the consent on is stored, and turning it off withdraws it', async () => {
    await scrollTo('pref-marketing-consent');
    await element(by.id('pref-marketing-consent')).tap();
    await awaitConsent(ana.userId, true);

    await element(by.id('pref-marketing-consent')).tap();
    await awaitConsent(ana.userId, false);
  });
});
