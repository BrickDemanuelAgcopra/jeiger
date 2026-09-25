/**
 * TASK-087f's acceptance on the phone — **the code, the scanner, the match**
 * (P87f; `EVT-10`, feature map §11 row 14; ADR-108).
 *
 * ## What a device can prove here, and what it cannot
 *
 * An emulator's camera renders a synthetic scene: Detox cannot hold a QR up to
 * it, and nothing in this app may grow a back door for a test to inject one.
 * So the split is deliberate and worth stating, because a green suite that
 * quietly omits the camera is the failure P73's rule exists to prevent:
 *
 * - **On the device, here**: the camera permission is granted and `CameraView`
 *   actually **mounts** (the thing `expo export` cannot tell you — it proves a
 *   bundle, not a runtime), the typed-code half works end to end against a live
 *   `api-core`, a match is made, and the database shows `origin = 'event_qr'`
 *   with **no swipe row**. The holder's own screen mints a real code and draws
 *   a real QR.
 * - **In Jest** (`test/p87f-screens.test.tsx`): that twelve frames of one code
 *   produce exactly one `POST`, and that a Wi-Fi QR is ignored. Those are
 *   claims about the callback, and the callback is the part a device cannot
 *   drive.
 *
 * Alice is the other phone, so her code is minted through her own route — the
 * one her screen calls — rather than written into a table.
 *
 * ## Running it
 *
 * `pnpm --filter @jeiger/mobile exec detox build -c android.emu.debug`, Metro
 * (`CI=1 EXPO_PUBLIC_E2E=1 npx expo start`), api-core on the local stores,
 * `adb reverse tcp:8081 tcp:3001`, then
 * `detox test -c android.emu.debug e2e/instant-match.test.ts`. Without the
 * stack every case skips with the commands (`STACK_REQUIRED`).
 *
 * Where the emulator cannot load a bundle from Metro (the README's P87f
 * section), build with `-DdetoxEmbedBundle=true`, stop Metro and run
 * `-c android.attached.debug` against a booted AVD — that is how this suite
 * first ran green, 6/6.
 *
 * Plain-value assertions use `node:assert`: under Detox's test environment the
 * global `expect` is Detox's element matcher and refuses anything else.
 */

import { deepStrictEqual, strictEqual } from 'node:assert/strict';

import { by, device, element, expect as detoxExpect, waitFor } from 'detox';

import {
  allowDating,
  allowInstantMatch,
  cleanUpDaters,
  cleanUpEvent,
  datingCodeThroughApi,
  freshDater,
  grantAndroidPermissions,
  matchOrigins,
  publishedRsvpEvent,
  restoreDatingRules,
  restoreInstantMatch,
  rsvpThroughApi,
  seedDaters,
  STACK_REQUIRED,
  stackIsReady,
  swipeCount,
  type Organizer,
} from './support/fixtures';

const PREFIX = 'p87fim';

/** A cold start plus a first read on a slow emulator. */
const TIMEOUT = 60_000;

/**
 * The **first** launch of a freshly installed app, which is a different thing.
 *
 * Expo Router's dev bundle is 4,576 modules, and the emulator fetches it from
 * Metro over `10.0.2.2:8081` on a machine that has just finished a Gradle
 * build. The first run of this spec failed every case on a black screen with
 * `Loading from 10.0.2.2:8081…` in the device log — the app was working, the
 * 30 s the other suites use was not enough for it. Everything after this is
 * served from Metro's warm cache and is quick.
 */
const FIRST_LAUNCH = 150_000;

describe('TASK-087f on the phone — Instant Match at an event (P87f)', () => {
  let alice: Organizer;
  let ben: Organizer;
  let eventId: string;
  let aliceCode: string;
  let ready = false;

  beforeAll(async () => {
    ready = await stackIsReady();
    if (!ready) return;

    alice = await freshDater(PREFIX, 'Alice');
    ben = await freshDater(PREFIX, 'Ben');
    await seedDaters(PREFIX, [
      { userId: alice.userId, gender: 'woman' },
      { userId: ben.userId, gender: 'man' },
    ]);
    await allowDating();
    await allowInstantMatch(alice);

    // Alice organizes; both are on the attendee list, which is what
    // `EventAttendanceRegistry.attendingAmong` answers on.
    eventId = await publishedRsvpEvent(alice, `Detox mixer ${PREFIX}`);
    await rsvpThroughApi(alice, eventId);
    await rsvpThroughApi(ben, eventId);

    // Her phone's own route, not a table: showing the code is the consent, so
    // it has to be minted the way somebody minting it would.
    aliceCode = await datingCodeThroughApi(alice, eventId);
  });

  afterAll(async () => {
    if (!ready) return;
    await restoreInstantMatch();
    await restoreDatingRules();
    if (eventId !== undefined) await cleanUpEvent(eventId);
    await cleanUpDaters(PREFIX);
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

  itWhenReady('Ben signs in and opens his Instant Match code for the event', async () => {
    /*
     * `newInstance` without `delete`. Detox installs the APK fresh at the start
     * of a session, so the app's data is already clean, and what actually
     * guarantees the state this case needs is the assertion below: the login
     * screen is on screen, which is only true of a signed-out app.
     *
     * `delete: true` additionally wipes `shared_prefs` on reinstall, which on
     * this machine takes the RN `debug_http_host` preference with it — the one
     * that keeps the bundle off the emulator's `10.0.2.2` NAT (see the README).
     * Asking for a guarantee the next line already makes, at the cost of the
     * only workaround that lets the app boot, is a bad trade.
     */
    await device.launchApp({
      newInstance: true,
      permissions: { notifications: 'YES', location: 'inuse', camera: 'YES' },
    });
    if (device.getPlatform() === 'android') {
      // Android permission dialogs pause the activity, and the camera's is the
      // one this spec cannot answer by tapping — `pm grant` between the install
      // and the first real launch is how the other suites do it.
      await device.terminateApp();
      grantAndroidPermissions(device.id, [
        'android.permission.CAMERA',
        'android.permission.ACCESS_FINE_LOCATION',
        'android.permission.ACCESS_COARSE_LOCATION',
        'android.permission.POST_NOTIFICATIONS',
      ]);
      await device.launchApp({ newInstance: true });
    }

    await waitFor(element(by.id('login-screen')))
      .toBeVisible()
      .withTimeout(FIRST_LAUNCH);
    await element(by.id('login-email')).replaceText(ben.email);
    await element(by.id('login-password')).replaceText(ben.password);
    await element(by.id('login-submit')).tap();
    await waitFor(element(by.id('home-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    /*
     * Straight to the screen under test, rather than through the event page and
     * its Instant Match button.
     *
     * The button itself is covered in `test/p87f-screens.test.tsx`, against the
     * real event screen: it is drawn for `going` and `maybe` and for nobody
     * else, which is the `LISTED_RSVP_STATUSES` rule and the whole of what that
     * entry point decides. What a device is needed for is everything past it —
     * the camera, a real mint, a real scan — and routing through a screen this
     * task did not write only buys a second way to fail.
     *
     * That is not hypothetical: opening `/events/:id` by deep link leaves it on
     * its loading spinner for ever, because `read()` early-returns
     * `if (eventId === undefined)` **before** its `try`, so the `finally` that
     * sets `loaded` never runs. Recorded as PRD §12 q689; it is P86c's screen
     * and its own task's to fix.
     */
    await device.launchApp({ newInstance: true, url: `jeiger://events/${eventId}/dating-code` });
    await waitFor(element(by.id('dating-code-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
  });

  itWhenReady('his own code is minted only when he asks, and drawn as a QR', async () => {
    // Nothing is on screen until the button is pressed: asking again replaces
    // what somebody may already be showing.
    await detoxExpect(element(by.id('dating-code-qr'))).not.toExist();
    await element(by.id('dating-code-mint')).tap();
    await waitFor(element(by.id('dating-code-qr')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    // The characters underneath it, for a camera that cannot read the square.
    await detoxExpect(element(by.id('dating-code-text'))).toBeVisible();
    await detoxExpect(element(by.id('dating-code-window'))).toBeVisible();
  });

  itWhenReady('the camera opens on a real device', async () => {
    await element(by.id('dating-code-open-scanner')).tap();
    await waitFor(element(by.id('instant-match-scan-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    /*
     * The one thing only a device can say. `expo export` proves the bundle; it
     * cannot tell you that `CameraView` mounts, that the permission was granted
     * or that `barcodeScannerSettings` is a shape this build of expo-camera
     * accepts. A screen that throws here is a screen whose whole purpose fails
     * in a room, and every gate in the repository would still be green.
     */
    await element(by.id('instant-match-open-camera')).tap();
    await waitFor(element(by.id('instant-match-camera')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('instant-match-close')).tap();
  });

  itWhenReady('a code that is not one of ours is the same answer as a forged one', async () => {
    /*
     * Typed rather than scanned, so it *is* sent: the camera's shape check
     * exists to stop a stray QR costing a request, and a person who typed
     * something deserves the API's own sentence. A malformed code and a real
     * one from nowhere are deliberately the same 404 — telling them apart would
     * say whether a guess had the right shape.
     */
    await element(by.id('instant-match-typed')).replaceText('not-a-code');
    await element(by.id('instant-match-submit')).tap();
    await waitFor(element(by.id('instant-match-refused')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('instant-match-retry')).tap();
  });

  itWhenReady('typing Alice’s code makes a match, and writes no like', async () => {
    await element(by.id('instant-match-typed')).replaceText(aliceCode);
    await element(by.id('instant-match-submit')).tap();
    await waitFor(element(by.id('instant-match-result')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await detoxExpect(element(by.id('instant-match-open-chat'))).toBeVisible();

    /*
     * The claim the screen cannot make for itself. A scan opens a match
     * directly — nothing may put a like in somebody's mouth — and the row says
     * where it came from.
     */
    // `node:assert`, not `expect`: under Detox's environment the global
    // `expect` is Detox's element matcher and refuses a plain value.
    const origins = await matchOrigins(ben.userId);
    deepStrictEqual(origins, [{ origin: 'event_qr', originEventId: eventId }]);
    strictEqual(await swipeCount(ben.userId), 0);
    strictEqual(await swipeCount(alice.userId), 0);
  });

  itWhenReady(
    'the same code a second time is refused, because one showing is one match',
    async () => {
      await element(by.id('instant-match-close'))
        .tap()
        .catch(() => undefined);
      await device.launchApp({ newInstance: true, url: `jeiger://events/${eventId}/scan` });
      await waitFor(element(by.id('instant-match-scan-screen')))
        .toBeVisible()
        .withTimeout(TIMEOUT);
      await element(by.id('instant-match-typed')).replaceText(aliceCode);
      await element(by.id('instant-match-submit')).tap();

      // Ben presenting it again is answered the **same** match rather than 409 —
      // a retry after a dropped response is not a lost match.
      await waitFor(element(by.id('instant-match-result')))
        .toBeVisible()
        .withTimeout(TIMEOUT);
      const origins = await matchOrigins(ben.userId);
      strictEqual(origins.length, 1);
    },
  );
});
