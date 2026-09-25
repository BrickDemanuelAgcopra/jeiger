/**
 * TASK-088g's acceptance on the phone — **a broadcast a push opens, and the
 * Talk forum** (P88g; `NOT-1`, `SOC-4`, feature map §19 and §32).
 *
 * Pat is going to Olu's event. Olu broadcasts to the Going list from the web
 * composer's route; the fan-out addresses Pat, and the deep link the push
 * would carry (`jeiger://broadcasts/<id>`, the seeded template) opens the
 * screen, which is what the campaign's `opened` figure counts — checked in the
 * table, not on screen. Then Pat reads Wen's Talk thread on the city's board,
 * replies, reports Wen's reply to Trust & Safety, withdraws their own reply (the
 * row is deleted: a flat reply has nothing hanging off it), starts a thread of their own and meets the daily
 * allowance on the second — with what they typed still in the fields.
 *
 * Every write is checked **against the tables** as well as the screen (P83d:
 * text on screen can be the composer's own field).
 *
 * ## What it needs
 *
 * `api-core` **and `api-worker`** (`node dist/worker.js` from `apps/api`, for the
 * broadcast fan-out), a local database holding a supported city named Toronto
 * and an active "Coffee Shops" category (`db:seed:staging`), and the device
 * recipe in the README (embedded-bundle APK, `-c android.attached.debug`,
 * `adb reverse tcp:3001 tcp:3001`). The fixtures switch `talk_forum` and
 * `organizer_broadcasts` on (both ship off) and narrow `forum.limits`; all are
 * restored after. Without the stack every case skips with the commands.
 *
 * Plain-value assertions use `node:assert`: under Detox the global `expect` is
 * Detox's element matcher.
 */

import { ok, strictEqual } from 'node:assert/strict';

import { by, device, element, expect as detoxExpect, waitFor } from 'detox';

import {
  activeCategoryId,
  allowBroadcasts,
  allowInstantMatch,
  allowTalk,
  awaitBroadcastRecipient,
  broadcastOpenedAt,
  broadcastThroughApi,
  cleanUpBroadcasts,
  cleanUpEvent,
  cleanUpForum,
  forumThreadRow,
  freshOrganizer,
  grantAndroidPermissions,
  latestThreadBy,
  publishedRsvpEvent,
  replyThroughApi,
  restoreBroadcasts,
  restoreInstantMatch,
  restoreTalk,
  rsvpThroughApi,
  STACK_REQUIRED,
  stackIsReady,
  supportedCityId,
  talkReportCount,
  threadThroughApi,
  type Organizer,
} from './support/fixtures';

const PREFIX = 'p88gtalk';
const TIMEOUT = 60_000;
const FIRST_LAUNCH = 150_000;
const LIMITS = { threadsPerDay: 1, repliesPerDay: 20, titleMax: 80, bodyMax: 400, replyMax: 300 };

const BROADCAST = { title: `${PREFIX} Bring gloves`, body: `We start at nine, ${PREFIX}.` };
const WEN_TITLE = `${PREFIX} Quietest cafe to work from?`;
const WEN_REPLY = `${PREFIX} The library one has plugs.`;
const PAT_REPLY = `${PREFIX} Seconded, go early.`;
const PAT_TITLE = `${PREFIX} Late opening coffee?`;
const PAT_BODY = `Anywhere open past ten, ${PREFIX}?`;

/** Scroll a screen until `testID` is on it (Detox's `toBeVisible` means 75 % on screen). */
async function scrollTo(screenId: string, testID: string): Promise<void> {
  await waitFor(element(by.id(testID)))
    .toBeVisible()
    .whileElement(by.id(screenId))
    .scroll(300, 'down');
}

describe('TASK-088g on the phone — broadcasts and Talk (P88g)', () => {
  let olu: Organizer;
  let pat: Organizer;
  let wen: Organizer;
  let eventId = '';
  let broadcastId = '';
  let cityId = '';
  let categoryId = '';
  let threadId = '';
  let wenReplyId = '';
  let ready = false;

  beforeAll(async () => {
    ready = await stackIsReady();
    if (!ready) return;

    const city = await supportedCityId('Toronto');
    const category = await activeCategoryId('Coffee Shops');
    if (city === null || category === null) {
      console.warn('Needs Toronto and "Coffee Shops": pnpm --filter api db:seed:staging');
      ready = false;
      return;
    }
    cityId = city;
    categoryId = category;

    olu = await freshOrganizer(`${PREFIX}-olu`);
    pat = await freshOrganizer(`${PREFIX}-pat`);
    wen = await freshOrganizer(`${PREFIX}-wen`);

    await allowInstantMatch(olu); // the event-creation cells on the consumer plan
    await allowBroadcasts();
    await allowTalk(LIMITS);

    eventId = await publishedRsvpEvent(olu, `${PREFIX} Harbour cleanup`);
    await rsvpThroughApi(pat, eventId);
    broadcastId = await broadcastThroughApi(olu, eventId, BROADCAST);
    await awaitBroadcastRecipient(broadcastId, pat.userId);

    threadId = await threadThroughApi(wen, {
      cityId,
      categoryId,
      title: WEN_TITLE,
      body: `Somewhere with no music, ${PREFIX}.`,
    });
    wenReplyId = await replyThroughApi(wen, threadId, WEN_REPLY);
  });

  afterAll(async () => {
    if (!ready) return;
    await restoreTalk();
    await restoreBroadcasts();
    await restoreInstantMatch();
    await cleanUpForum([olu, pat, wen].map((who) => who.userId));
    if (eventId !== '') {
      await cleanUpBroadcasts([eventId]);
      await cleanUpEvent(eventId);
    }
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

  itWhenReady('Pat signs in', async () => {
    await device.launchApp({ newInstance: true, permissions: { notifications: 'YES' } });
    if (device.getPlatform() === 'android') {
      await device.terminateApp();
      grantAndroidPermissions(device.id, ['android.permission.POST_NOTIFICATIONS']);
      await device.launchApp({ newInstance: true });
    }
    await waitFor(element(by.id('login-screen')))
      .toBeVisible()
      .withTimeout(FIRST_LAUNCH);
    await element(by.id('login-email')).replaceText(pat.email);
    await element(by.id('login-password')).replaceText(pat.password);
    await element(by.id('login-submit')).tap();
    await waitFor(element(by.id('home-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
  });

  itWhenReady('the broadcast’s deep link opens what Olu sent, and counts as opened', async () => {
    strictEqual(await broadcastOpenedAt(broadcastId, pat.userId), null);

    // The path the seeded template writes, as a push's `data.deepLink` carries it.
    await device.openURL({ url: `jeiger://broadcasts/${broadcastId}` });
    await waitFor(element(by.id('broadcast-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.text(BROADCAST.title)))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await detoxExpect(element(by.text(BROADCAST.body))).toBeVisible();

    ok((await broadcastOpenedAt(broadcastId, pat.userId)) !== null, 'the read was not counted');
  });

  itWhenReady('the city’s board lists Wen’s thread, and Pat replies to it', async () => {
    await device.openURL({ url: `jeiger://talk?city=${cityId}` });
    await waitFor(element(by.id(`talk-thread-${threadId}`)))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id(`talk-thread-${threadId}`)).tap();

    await waitFor(element(by.id('talk-thread-body')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await scrollTo('talk-thread', 'talk-reply-body');
    await element(by.id('talk-reply-body')).replaceText(PAT_REPLY);
    await element(by.id('talk-reply-send')).tap();
    await waitFor(element(by.text(PAT_REPLY)))
      .toExist()
      .withTimeout(TIMEOUT);

    const row = await forumThreadRow(threadId);
    const mine = row?.replies.find((reply) => reply.authorId === pat.userId);
    strictEqual(mine?.body, PAT_REPLY);
    strictEqual(mine?.status, 'published');
  });

  itWhenReady('Pat reports Wen’s reply to Trust & Safety', async () => {
    await scrollTo('talk-thread', `reply-${wenReplyId}-report`);
    await element(by.id(`reply-${wenReplyId}-report`)).tap();
    await waitFor(element(by.id('forum-report-note')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    // `report_reasons` ships empty, so the note is the report and is required.
    await element(by.id('forum-report-note')).replaceText(`Off topic, ${PREFIX}`);
    await element(by.id('forum-report-send')).tap();
    await waitFor(element(by.id('forum-report-filed')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    strictEqual(await talkReportCount(wenReplyId), 1);
    await device.pressBack();
  });

  itWhenReady('Pat withdraws their own reply, and it is gone', async () => {
    const mine = (await forumThreadRow(threadId))?.replies.find(
      (reply) => reply.authorId === pat.userId,
    );
    ok(mine !== undefined, 'Pat’s reply is not in the table');
    await scrollTo('talk-thread', `reply-${mine.id}-withdraw`);
    await element(by.id(`reply-${mine.id}-withdraw`)).tap();
    await waitFor(element(by.id('forum-withdraw-confirm')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('forum-withdraw-confirm')).tap();
    // A reply is deleted, not tombstoned: nothing hangs off a flat reply (P88e).
    await waitFor(element(by.id(`talk-reply-${mine.id}`)))
      .not.toExist()
      .withTimeout(TIMEOUT);

    const after = (await forumThreadRow(threadId))?.replies.find((reply) => reply.id === mine.id);
    strictEqual(after, undefined);
  });

  itWhenReady('Pat starts a thread in the city, and the second meets the allowance', async () => {
    await device.openURL({ url: `jeiger://talk/new?city=${cityId}&category=${categoryId}` });
    await waitFor(element(by.id('talk-new-title')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('talk-new-title')).replaceText(PAT_TITLE);
    await element(by.id('talk-new-body')).replaceText(PAT_BODY);
    await element(by.id('talk-new-post')).tap();
    await waitFor(element(by.id('talk-thread-body')))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    const started = await latestThreadBy(pat.userId);
    strictEqual(started?.title, PAT_TITLE);
    strictEqual(started?.cityId, cityId);
    strictEqual(started?.categoryId, categoryId);

    // `threadsPerDay: 1` — the second is refused, and nothing typed is lost.
    await device.openURL({ url: `jeiger://talk/new?city=${cityId}&category=${categoryId}` });
    await waitFor(element(by.id('talk-new-title')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('talk-new-title')).replaceText(`${PAT_TITLE} again`);
    await element(by.id('talk-new-body')).replaceText(PAT_BODY);
    await element(by.id('talk-new-post')).tap();
    await waitFor(element(by.id('talk-new-problem')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await detoxExpect(element(by.id('talk-new-title'))).toHaveText(`${PAT_TITLE} again`);
    strictEqual((await latestThreadBy(pat.userId))?.id, started?.id);
  });
});
