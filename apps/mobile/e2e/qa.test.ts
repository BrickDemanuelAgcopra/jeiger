/**
 * Q&A, the AI answer and voice search on the phone (TASK-094g · `QA-1`,
 * `SRCH-2`).
 *
 * What a device proves, each step asserted **in the row the API stored**: from
 * a listing, Questions & answers opens its Q&A tab and a question asked there
 * is stored under this account; the owner answers through their own route; the
 * path the new-answer push carries (`jeiger://biz/:slug/qa/:questionId`) opens
 * the question with the owner's answer marked **From the business**; Helpful
 * stores a vote (the count is the server's), Follow flips the follow row, and
 * Report files a `qa` report to Trust & Safety. The AI panel, asked on a press,
 * answers "no answer could be put together" — no prompt is registered locally,
 * which is the state every deployment starts in (P83a). Voice search records
 * with the emulator's microphone and **the recording reaches the API**: the
 * phone draws the 503 sentence (no speech provider), not the 415 a rejected
 * format would give nor the network sentence a request refused before it left
 * the phone would (q849).
 *
 * What it cannot: a transcript (no speech provider or credential exists here,
 * so the interpretation and its chips are `test/p94g-*`'s), a grounded AI
 * answer with sources (no prompt, no model), iOS.
 */

import { strict as assert } from 'node:assert';
import { by, device, element, expect as detoxExpect, waitFor } from 'detox';

import {
  answerAsOwner,
  closeQaBusiness,
  freshOrganizer,
  grantAndroidPermissions,
  openQaBusiness,
  qaParticipation,
  qaQuestionRows,
  qaReportCount,
  stackIsReady,
  STACK_REQUIRED,
  type Organizer,
  type QaBusiness,
} from './support/fixtures';

const TIMEOUT = 30_000;
/** A model call the API refuses; the route bounds its own wait. */
const ASK_TIMEOUT = 45_000;
const QUESTION = 'Is there step-free access at the front?';

/** Poll a stored row until it says what the screen said, or give up with what it did say. */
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

/** Scroll the screen's list until the element is on screen, then tap it. */
async function scrollToAndTap(testID: string, list: string): Promise<void> {
  await waitFor(element(by.id(testID)))
    .toBeVisible()
    .whileElement(by.id(list))
    .scroll(300, 'down');
  await element(by.id(testID)).tap();
}

/** Open a link the way a notification does, on a fresh launch (the session survives). */
async function openFresh(url: string): Promise<void> {
  await device.launchApp({ newInstance: true, url });
}

describe('TASK-094g on the phone — Q&A, the AI answer and voice search (P94g)', () => {
  let me: Organizer;
  let business: QaBusiness | undefined;
  let questionId = '';
  let answerId = '';
  let ready = false;

  beforeAll(async () => {
    ready = await stackIsReady();
    if (!ready) return;
    business = await openQaBusiness('p94gqa');
    me = await freshOrganizer('p94gqa-me');

    await device.launchApp({ newInstance: true, permissions: { notifications: 'YES' } });
    if (device.getPlatform() === 'android') {
      // The microphone's permission sheet pauses the activity; answer it before launch.
      await device.terminateApp();
      grantAndroidPermissions(device.id, [
        'android.permission.RECORD_AUDIO',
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
    if (business !== undefined) await closeQaBusiness(business);
  });

  it('asks the listing a question from its Q&A tab', async () => {
    if (!ready || business === undefined) {
      console.warn(`Skipped\n${STACK_REQUIRED}`);
      return;
    }
    await device.openURL({ url: `jeiger://biz/${business.slug}` });
    await waitFor(element(by.id('business-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await scrollToAndTap('biz-qa', 'business-screen');

    await waitFor(element(by.id('qa-empty')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('qa-ask-input')).replaceText(QUESTION);
    await element(by.id('qa-ask-submit')).tap();

    const rows = await eventually(
      () => qaQuestionRows(business?.businessId ?? ''),
      (found) => found.length === 1,
    );
    assert.equal(rows.length, 1, 'one question stored');
    assert.equal(rows[0]?.body, QUESTION);
    assert.equal(rows[0]?.authorId, me.userId);
    assert.equal(rows[0]?.status, 'published');
    questionId = rows[0]?.id ?? '';

    // The list is re-read from the server, not patched: the stored row is on screen.
    await waitFor(element(by.id(`qa-question-${questionId}`)))
      .toBeVisible()
      .withTimeout(TIMEOUT);
  });

  it('opens the push’s path on the owner’s answer, votes, follows and reports', async () => {
    if (!ready || business === undefined || questionId === '') {
      console.warn(`Skipped\n${STACK_REQUIRED}`);
      return;
    }
    answerId = await answerAsOwner(business, questionId, 'Yes — a ramp by the side door.');

    await openFresh(`jeiger://biz/${business.slug}/qa/${questionId}`);
    await waitFor(element(by.id(`qa-owner-badge-${answerId}`)))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    const before = await qaParticipation(me.userId, questionId, answerId);
    assert.equal(before.voted, false);

    await element(by.id(`qa-vote-${answerId}`)).tap();
    const voted = await eventually(
      () => qaParticipation(me.userId, questionId, answerId),
      (row) => row.voted && row.helpfulCount === 1,
    );
    assert.equal(voted.voted, true, 'the vote row is stored');
    assert.equal(voted.helpfulCount, 1, 'the count is the server’s');
    // And the screen draws the re-read count.
    await waitFor(element(by.text('Helpful · 1')))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    await element(by.id(`qa-follow-${questionId}`)).tap();
    const followed = await eventually(
      () => qaParticipation(me.userId, questionId, answerId),
      (row) => row.following !== before.following,
    );
    assert.notEqual(followed.following, before.following, 'the follow row flipped');

    await element(by.id(`qa-report-answer-${answerId}`)).tap();
    await waitFor(element(by.id('qa-report-note')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('qa-report-note')).replaceText('Checking the report path from the phone.');
    await element(by.id('qa-report-send')).tap();
    await waitFor(element(by.id('qa-report-filed')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    assert.equal(
      await eventually(
        () => qaReportCount(answerId),
        (n) => n === 1,
      ),
      1,
    );
  });

  it('asks the AI panel only on a press, and says when no answer could be put together', async () => {
    if (!ready || business === undefined) {
      console.warn(`Skipped\n${STACK_REQUIRED}`);
      return;
    }
    await openFresh(`jeiger://biz/${business.slug}/qa`);
    await waitFor(element(by.id('qa-ai-input')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await detoxExpect(element(by.id('qa-ai-unavailable'))).not.toExist();

    await element(by.id('qa-ai-input')).replaceText('Do they take walk-ins?');
    await element(by.id('qa-ai-submit')).tap();
    await waitFor(element(by.id('qa-ai-unavailable')))
      .toBeVisible()
      .withTimeout(ASK_TIMEOUT);
    await detoxExpect(element(by.id('qa-ai-problem'))).not.toExist();
  });

  it('records a voice search that reaches the API and words its refusal', async () => {
    if (!ready) {
      console.warn(`Skipped\n${STACK_REQUIRED}`);
      return;
    }
    await device.launchApp({ newInstance: true });
    await waitFor(element(by.id('tab-search')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('tab-search')).tap();
    await waitFor(element(by.id('voice-search')))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    await element(by.id('voice-search')).tap();
    await waitFor(element(by.text('Recording. Press again when you have finished.')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    // A couple of seconds of whatever the emulator's microphone hears.
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    await element(by.id('voice-search')).tap();

    /*
     * 503: the bytes were sniffed as audio and the (absent) speech provider
     * refused. A 415 would be "could not be read"; a request refused before it
     * left the phone would be "could not be sent" (q849's symptom).
     */
    await waitFor(element(by.id('voice-search-status')))
      .toHaveText('Voice search is not available right now. Typing works either way.')
      .withTimeout(ASK_TIMEOUT);
  });
});
