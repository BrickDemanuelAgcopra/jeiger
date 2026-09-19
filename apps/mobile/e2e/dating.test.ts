/**
 * TASK-073's acceptance on the phone — **swipe → match → chat** (P73; `DATE-1`,
 * `DATE-4`; the web twin is `apps/web/e2e/dating.spec.ts`, P72).
 *
 * ## The journey
 *
 * Two daters, seeded the way the web spec seeds them (`seedDaters`: Date Mode,
 * a London home with a centroid, a birthdate and a gender, then the operator's
 * `search:reindex people`), and the rules a fresh database ships without
 * (`allowDating`: a like quota, "a woman moves first with a man"). Alice likes
 * Ben **through the API** — she is the other phone, and one device is what a
 * Detox worker drives. Then, on the device, Ben:
 *
 * 1. signs in and opens Dating from the You tab;
 * 2. **swipes Alice's card right** — the real pan gesture on the real card —
 *    and is told "It's a match with Alice";
 * 3. opens Matches, reads "Alice makes the first move." and opens the chat,
 *    which shows the lock sentence **instead of** a composer;
 * 4. Alice writes first (API); the socket brings her message, the match is
 *    re-read, and the composer appears — the lock is the server's, lifted by
 *    the server;
 * 5. Ben replies, and after a **cold start on the chat's deep link** his reply
 *    is still there — stored, not an optimistic bubble (the P72 lesson).
 *
 * ## Running it
 *
 * `pnpm --filter @jeiger/mobile exec detox build -c android.emu.debug`, Metro
 * (`pnpm --filter @jeiger/mobile dev`), api-core on the local stores, then
 * `detox test -c android.emu.debug e2e/dating.test.ts`. The app reaches the
 * API through `adb reverse` on the ports `EXPO_PUBLIC_API_URL` names. Without
 * the stack every case skips with the commands (`STACK_REQUIRED`).
 */

import { by, device, element, expect as detoxExpect, waitFor } from 'detox';

import {
  allowDating,
  cleanUpDaters,
  freshDater,
  grantAndroidPermissions,
  likeThroughApi,
  matchConversationId,
  restoreDatingRules,
  seedDaters,
  sendThroughApi,
  stackIsReady,
  STACK_REQUIRED,
  type Organizer,
} from './support/fixtures';

const PREFIX = 'p73date';

/** A cold start plus a first read on a slow emulator. */
const TIMEOUT = 30_000;

describe('TASK-073 on the phone — swipe → match → chat (P73)', () => {
  let alice: Organizer;
  let ben: Organizer;
  let conversationId: string;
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
    // Alice is the other phone: her like is the route her deck would call.
    await likeThroughApi(alice, ben.userId);
  });

  afterAll(async () => {
    if (!ready) return;
    await restoreDatingRules();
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

  itWhenReady('Ben swipes Alice right and it is a match', async () => {
    // The deck asks for its one GPS fix (spoof detection only, q418) and the
    // tabs register for push; the journey answers both sheets up front rather
    // than tapping a system dialog. iOS takes them at launch, Android by `pm
    // grant` between the install and the first real launch.
    await device.launchApp({
      delete: true,
      newInstance: true,
      permissions: { notifications: 'YES', location: 'inuse' },
    });
    if (device.getPlatform() === 'android') {
      await device.terminateApp();
      grantAndroidPermissions(device.id, [
        'android.permission.ACCESS_FINE_LOCATION',
        'android.permission.ACCESS_COARSE_LOCATION',
        'android.permission.POST_NOTIFICATIONS',
      ]);
      await device.launchApp({ newInstance: true });
    }
    await waitFor(element(by.id('login-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('login-email')).typeText(ben.email);
    await element(by.id('login-password')).typeText(ben.password);
    await element(by.id('login-submit')).tap();
    await waitFor(element(by.id('home-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    await element(by.id('tab-profile')).tap();
    await waitFor(element(by.id('profile-scroll')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    // The row sits below the profile card on a phone-sized screen.
    await waitFor(element(by.id('link-dating')))
      .toBeVisible()
      .whileElement(by.id('profile-scroll'))
      .scroll(200, 'down');
    await element(by.id('link-dating')).tap();

    // Alice's card is the one on top; the gesture is the deck's own.
    await waitFor(element(by.id(`person-card-${alice.userId}`)))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('swipe-card')).swipe('right', 'fast', 0.8);

    await waitFor(element(by.id('dating-match-outcome')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await detoxExpect(element(by.text("It's a match with Alice!"))).toBeVisible();
  });

  itWhenReady('the chat is locked until Alice writes first', async () => {
    conversationId = await matchConversationId(ben);

    await element(by.id('see-matches')).tap();
    await waitFor(element(by.id('match-open-chat')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await detoxExpect(element(by.id('first-move'))).toHaveText('Alice makes the first move.');
    await element(by.id('match-open-chat')).tap();

    await waitFor(element(by.id('chat-locked')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await detoxExpect(element(by.id('message-input'))).not.toExist();
  });

  itWhenReady('Alice writes, the lock lifts, and Ben’s reply is stored', async () => {
    await sendThroughApi(alice, conversationId, 'Hi Ben');

    // The socket brings her message and the match is re-read: the composer appears.
    await waitFor(element(by.text('Hi Ben')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.id('message-input')))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    // `replaceText`, not `typeText`: a fresh emulator's keyboard can open its
    // own onboarding over the app and take the keystrokes (P73's run met
    // Gboard's stylus tour). The composer's `onChangeText` fires either way.
    await element(by.id('message-input')).replaceText('Hi Alice');
    await element(by.id('message-send')).tap();
    await waitFor(element(by.text('Hi Alice')))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    // A cold start on the chat's deep link: what is shown is what was stored.
    await device.launchApp({ newInstance: true, url: `jeiger://messages/${conversationId}` });
    await waitFor(element(by.id('conversation-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.text('Hi Alice')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await detoxExpect(element(by.text('Hi Ben'))).toBeVisible();
  });
});
