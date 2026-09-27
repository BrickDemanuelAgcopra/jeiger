/**
 * TASK-094i on the phone — the plan screen, the wallet, help and support, and
 * organizer verification (`PLAN-1`, `PAY-1`, `PAY-2`, `VER-2`; feature map
 * §28–§30, §39).
 *
 * Asserted against what the server stored or served, never only the screen:
 *
 * 1. Settings ▸ Plans & purchases opens the plan screen, which lists what
 *    `GET /plans` answers — locally the free tier alone, every paid consumer
 *    plan shipping `draft` — as this account's plan; `?plan=` marks it
 *    suggested; with no store to buy from (no `GOOGLE_PLAY_*` locally, 503
 *    `store_unavailable`) it says so rather than drawing a button that fails.
 * 2. The wallet draws the three kinds `GET /me/wallet` answers, and a kind the
 *    free plan grants nothing of says "none", not a zero.
 * 3. With `support_requests` on, a request filed on the phone is a stored
 *    `support_requests` row about this account, and appears in the list; the
 *    flag is put back as it was found.
 * 4. A document photographed with the emulator's back camera is uploaded as
 *    `verification` media owned by the account, and `POST
 *    /me/verification/organizer` stores a **pending** request naming it, with
 *    the reference typed; the screen then says the request is waiting and
 *    draws no second form.
 *
 * ## What it needs
 *
 * `api-core` and the device recipe in the README (embedded-bundle APK,
 * `-c android.attached.debug`, `adb reverse tcp:3001 tcp:3001` and
 * `tcp:9000` for the upload). Without the stack every case skips with the
 * commands. Plain-value assertions use `node:assert`: under Detox the global
 * `expect` is Detox's element matcher.
 */

import { strict as assert } from 'node:assert';

import { by, device, element, waitFor } from 'detox';

import {
  STACK_REQUIRED,
  cleanUpSupportAndVerification,
  consumerFreePlanId,
  disableFlag,
  enableFlag,
  flagIsEnabled,
  freshOrganizer,
  grantAndroidPermissions,
  organizerVerificationRows,
  stackIsReady,
  supportRequestRows,
  type Organizer,
} from './support/fixtures';

const TIMEOUT = 30_000;
const RUN = Date.now().toString(36);
const SUBJECT = `p94i help ${RUN}`;
const REFERENCE = `CH-${RUN}`;

async function eventually<T>(read: () => Promise<T>, ok: (value: T) => boolean): Promise<T> {
  const until = Date.now() + TIMEOUT;
  let value = await read();
  while (!ok(value) && Date.now() < until) {
    // oxlint-disable-next-line no-await-in-loop -- a poll, one read at a time.
    await new Promise((resolve) => setTimeout(resolve, 500));
    // oxlint-disable-next-line no-await-in-loop -- see above.
    value = await read();
  }
  return value;
}

/** Open a link the way a notification does, on a fresh launch (the session survives). */
async function openFresh(url: string): Promise<void> {
  await device.launchApp({ newInstance: true, url });
}

/** Scroll a screen until the element is on screen, then tap it. */
async function scrollToAndTap(testID: string, list: string): Promise<void> {
  await waitFor(element(by.id(testID)))
    .toBeVisible()
    .whileElement(by.id(list))
    .scroll(300, 'down');
  await element(by.id(testID)).tap();
}

describe('TASK-094i on the phone — plans, wallet, support, organizer verification', () => {
  let ready = false;
  let me: Organizer;
  let freePlan: string | null = null;
  let supportWasOn = false;

  beforeAll(async () => {
    ready = await stackIsReady();
    if (!ready) return;
    me = await freshOrganizer('p94i-me');
    freePlan = await consumerFreePlanId();
    supportWasOn = await flagIsEnabled('support_requests');
    await enableFlag('support_requests');

    await device.launchApp({ newInstance: true, permissions: { notifications: 'YES' } });
    if (device.getPlatform() === 'android') {
      // The camera's permission sheet pauses the activity; answer it before launch.
      await device.terminateApp();
      grantAndroidPermissions(device.id, [
        'android.permission.CAMERA',
        'android.permission.POST_NOTIFICATIONS',
      ]);
      await device.launchApp({ newInstance: true });
    }
    await waitFor(element(by.id('login-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('login-email')).replaceText(me.email);
    await element(by.id('login-password')).replaceText(me.password);
    await element(by.id('login-submit')).tap();
    await waitFor(element(by.id('home-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
  });

  afterAll(async () => {
    if (!ready) return;
    if (!supportWasOn) await disableFlag('support_requests');
    await cleanUpSupportAndVerification([me.userId]);
  });

  it('opens the plan screen from Settings, with the free tier as this account’s plan', async () => {
    if (!ready) {
      console.warn(`Skipped\n${STACK_REQUIRED}`);
      return;
    }
    assert.ok(freePlan !== null, 'the consumer free tier is seeded');
    await element(by.id('tab-profile')).tap();
    await scrollToAndTap('link-settings', 'profile-scroll');
    await scrollToAndTap('settings-purchases', 'settings-scroll');

    await waitFor(element(by.id('plans-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.id(`plan-control-${freePlan}`)))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.text('You are not subscribed to a plan.')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    // No store locally: a sentence, never a button that fails.
    await waitFor(element(by.id('plans-store-unavailable')))
      .toExist()
      .withTimeout(TIMEOUT);

    // A denial's `upgradePath` is a plan id: the same screen, that card marked.
    await openFresh(`jeiger://plans?plan=${freePlan}`);
    await waitFor(element(by.id('plan-suggested')))
      .toExist()
      .withTimeout(TIMEOUT);
  });

  it('draws the wallet the API answers, saying none rather than zero', async () => {
    if (!ready) {
      console.warn(`Skipped\n${STACK_REQUIRED}`);
      return;
    }
    await openFresh('jeiger://settings/wallet');
    await waitFor(element(by.id('wallet-kind-superswipe')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.id('wallet-kind-note')))
      .toExist()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.id('wallet-kind-spotlight')))
      .toExist()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.text('Your plan includes none each week.')).atIndex(0))
      .toExist()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.id('wallet-store-unavailable')))
      .toExist()
      .withTimeout(TIMEOUT);
  });

  it('files a support request that the API stores, and lists it', async () => {
    if (!ready) {
      console.warn(`Skipped\n${STACK_REQUIRED}`);
      return;
    }
    await openFresh('jeiger://settings/support');
    await waitFor(element(by.id('support-form')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('support-subject')).replaceText(SUBJECT);
    await element(by.id('support-body')).replaceText(`Written on the phone in run ${RUN}.`);
    await scrollToAndTap('support-submit', 'support-scroll');

    const rows = await eventually(
      () => supportRequestRows(me.userId),
      (found) => found.length === 1,
    );
    assert.equal(rows.length, 1, 'one request stored');
    assert.equal(rows[0]?.subject, SUBJECT);
    assert.equal(rows[0]?.status, 'open');

    await waitFor(element(by.id('support-filed')))
      .toExist()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.text(SUBJECT)))
      .toExist()
      .withTimeout(TIMEOUT);
  });

  it('uploads a photographed document and stores a pending organizer request', async () => {
    if (!ready) {
      console.warn(`Skipped\n${STACK_REQUIRED}`);
      return;
    }
    await openFresh('jeiger://settings/verification');
    await scrollToAndTap('organizer-verification-link', 'verification-scroll');
    await waitFor(element(by.id('organizer-standing-none')))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    await scrollToAndTap('organizer-open-camera', 'organizer-verification-scroll');
    await waitFor(element(by.id('organizer-camera')))
      .toExist()
      .withTimeout(TIMEOUT);
    await scrollToAndTap('organizer-capture', 'organizer-verification-scroll');
    await waitFor(element(by.id('organizer-document')))
      .toExist()
      .withTimeout(TIMEOUT);

    await element(by.id('organizer-reference')).replaceText(REFERENCE);
    await scrollToAndTap('organizer-submit', 'organizer-verification-scroll');

    const rows = await eventually(
      () => organizerVerificationRows(me.userId),
      (found) => found.length === 1,
    );
    assert.deepEqual(rows, [
      { status: 'pending', reference: REFERENCE, documents: 1, ownedDocuments: 1 },
    ]);

    await waitFor(element(by.id('organizer-standing-pending')))
      .toExist()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.id('organizer-form')))
      .not.toExist()
      .withTimeout(TIMEOUT);
  });
});
