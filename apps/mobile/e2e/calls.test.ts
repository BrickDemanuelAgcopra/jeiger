/**
 * TASK-104d's acceptance on the phone — **voice and video calls** (`SOC-3`,
 * feature map §19 "Call").
 *
 * Ana is on the phone; Bo is the API. They have written to each other in a
 * direct thread (`calls.require_reply`). Bo rings Ana and she declines; Bo rings
 * again and she answers, which opens the call's room in the native WebView; Ana
 * rings Bo from the thread and gives up; and her history shows all three.
 *
 * ## What a device proves, and what it cannot
 *
 * - The **ring reaches the device** over `/ws/chat` (or, when it rang before
 *   the socket joined, through the provider's catch-up read — either way the
 *   sheet must appear), and Decline reaches the table as `declined`.
 * - **`react-native-webview` mounts** and runs the room page this app writes
 *   (`expo export` proves a bundle, not a runtime), and the page **talks back**
 *   over the native bridge: the stand-in deployment `meet.jeiger.invalid`
 *   resolves nowhere, so the page's script fails to load, posts `failed`, and
 *   the phone ends the call `failed` — a row only that round trip can write.
 * - **Not proved**: media. There is no Jitsi deployment (PRD §12 q1062), and an
 *   emulator has no camera worth the name; the room's joined/peer-to-peer/left
 *   events are proved by Jest against the page's own message shapes.
 *
 * ## What it needs
 *
 * `api-core` started with a **made-up** `JITSI_APP_SECRET` (never a real one:
 * the deployment it would sign for does not exist), the device recipe in the
 * README (embedded-bundle APK — rebuilt for `react-native-webview`, a new
 * native dependency — `-c android.attached.debug`, `adb reverse tcp:3001
 * tcp:3001`). The fixtures switch `calls` on **untargeted** (the phone sends no
 * edge country locally) over the stand-in domain, and restore the shipped
 * state after. Without the stack every case skips with the commands.
 *
 * Plain-value assertions use `node:assert`: under Detox the global `expect` is
 * Detox's element matcher.
 */

import { ok, strictEqual } from 'node:assert/strict';

import { by, device, element, expect as detoxExpect, waitFor } from 'detox';

import {
  awaitCallEnded,
  callRowsIn,
  cleanUpCalls,
  directThreadThroughApi,
  enableCalls,
  freshOrganizer,
  grantAndroidPermissions,
  restoreCalls,
  ringThroughApi,
  sendThroughApi,
  STACK_REQUIRED,
  stackIsReady,
  type Organizer,
} from './support/fixtures';

const PREFIX = 'p104dcalls';
const TIMEOUT = 60_000;
const FIRST_LAUNCH = 150_000;

describe('TASK-104d on the phone — calls (SOC-3)', () => {
  let ana: Organizer;
  let bo: Organizer;
  let conversationId = '';
  const callIds: string[] = [];
  let ready = false;

  beforeAll(async () => {
    ready = await stackIsReady();
    if (!ready) return;
    ana = await freshOrganizer(`${PREFIX}-ana`);
    bo = await freshOrganizer(`${PREFIX}-bo`);
    await enableCalls();
    conversationId = await directThreadThroughApi(ana, bo, `Free for a call, ${PREFIX}?`);
    await sendThroughApi(bo, conversationId, 'Sure, ring me.');
  });

  afterAll(async () => {
    if (!ready) return;
    await restoreCalls();
    await cleanUpCalls([ana.userId, bo.userId]);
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
      // A permission sheet pauses the activity; a call's WebView asks for both.
      grantAndroidPermissions(device.id, [
        'android.permission.POST_NOTIFICATIONS',
        'android.permission.CAMERA',
        'android.permission.RECORD_AUDIO',
      ]);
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

  itWhenReady('Bo’s ring reaches the phone, and Decline ends it declined', async () => {
    const callId = await ringThroughApi(bo, conversationId, 'audio');
    callIds.push(callId);

    await waitFor(element(by.id('incoming-call')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await detoxExpect(element(by.text('Incoming voice call'))).toBeVisible();
    await element(by.id('incoming-call-decline')).tap();
    await waitFor(element(by.id('incoming-call')))
      .not.toBeVisible()
      .withTimeout(TIMEOUT);

    const row = await awaitCallEnded(callId);
    strictEqual(row.endReason, 'declined');
  });

  itWhenReady(
    'Accept opens the room in the WebView, which reports the deployment unreachable',
    async () => {
      const callId = await ringThroughApi(bo, conversationId, 'video');
      callIds.push(callId);

      await waitFor(element(by.id('incoming-call-accept')))
        .toBeVisible()
        .withTimeout(TIMEOUT);
      await element(by.id('incoming-call-accept')).tap();
      await waitFor(element(by.id('call-screen')))
        .toBeVisible()
        .withTimeout(TIMEOUT);

      // Only the room page posting `failed` over the bridge can write this.
      const row = await awaitCallEnded(callId);
      strictEqual(row.endReason, 'failed');
      await waitFor(element(by.id('call-close')))
        .toBeVisible()
        .withTimeout(TIMEOUT);
      await element(by.id('call-close')).tap();
      await waitFor(element(by.id('call-screen')))
        .not.toBeVisible()
        .withTimeout(TIMEOUT);
    },
  );

  itWhenReady('Ana rings Bo from the thread, and cancels while it rings', async () => {
    await device.launchApp({
      newInstance: true,
      url: `jeiger://messages/${conversationId}`,
    });
    await waitFor(element(by.id('call-voice')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('call-voice')).tap();
    await waitFor(element(by.id('call-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await detoxExpect(element(by.id('call-status'))).toHaveText('Ringing…');

    const placed = (await callRowsIn(conversationId)).at(-1);
    ok(placed !== undefined, 'the call was not stored');
    strictEqual(placed.callerId, ana.userId);
    strictEqual(placed.status, 'ringing');
    strictEqual(placed.media, 'audio');
    callIds.push(placed.id);

    await element(by.id('call-hang-up')).tap();
    const row = await awaitCallEnded(placed.id);
    strictEqual(row.endReason, 'cancelled');
    await waitFor(element(by.id('call-status')))
      .toHaveText('You cancelled the call.')
      .withTimeout(TIMEOUT);
    await element(by.id('call-close')).tap();
  });

  itWhenReady('the history shows the three calls from Ana’s side', async () => {
    await device.launchApp({ newInstance: true, url: 'jeiger://messages/calls' });
    await waitFor(element(by.id('call-history-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    strictEqual(callIds.length, 3);
    for (const id of callIds) {
      // oxlint-disable-next-line no-await-in-loop -- one device, one wait at a time.
      await waitFor(element(by.id(`call-row-${id}`)))
        .toExist()
        .withTimeout(TIMEOUT);
    }
    await detoxExpect(element(by.text('Incoming voice call · Declined'))).toExist();
    await detoxExpect(element(by.text('Outgoing voice call · Cancelled'))).toExist();
  });
});
