/**
 * The Phase-4 consumer gate on the phone (TASK-094j; PDD §18, §19) — one
 * person across the phase in one run, with the Date Event match rule on as it
 * ships (the web gate is `apps/web/e2e/phase4-gate.spec.ts`).
 *
 * Every earlier phone spec reached its feature on its own install with its
 * own account. This one keeps one signed-in dater through the phase's surfaces
 * in order, each step asserted **in the row the API stored**:
 *
 * 1. **PRD §12 q450** — a product's *Create a Date Event* asks who the date is
 *    with (`app/events/date-with.tsx`), offers her match, and the event it
 *    makes names him as its participant. With `date_event.require_match` on,
 *    this is the only way a Date Event from a card reaches an invitee.
 * 2. **`RST-1`** — a table booked and a place in line joined at a restaurant.
 * 3. **`QA-1`** — a question asked on a listing.
 * 4. **Talk** — a thread started in her city.
 * 5. **`PLAN-1`, `PAY-1`** — the plan screen and the wallet open on her account.
 *
 * The phone sends no edge headers, so the step-3 pilot's city targeting is not
 * walked here (`allowEventCreation` opens the two date flags untargeted, as
 * every phone suite does); the web gate walks the pilot. Talk needs the staging
 * seed's Toronto and "Coffee Shops"; without them that step is skipped by name.
 */

import { strict as assert } from 'node:assert';
import { by, device, element, waitFor } from 'detox';

import {
  activeCategoryId,
  activeMatchId,
  allowDating,
  allowEventCreation,
  allowTalk,
  cleanUpDaters,
  cleanUpEvent,
  cleanUpForum,
  closeQaBusiness,
  closeRestaurant,
  freshDater,
  latestEventBy,
  latestThreadBy,
  likeThroughApi,
  openQaBusiness,
  openRestaurant,
  participantIdByName,
  plantProduct,
  qaQuestionRows,
  reservationRow,
  restoreDateEventMatchRule,
  restoreDatingRules,
  restoreTalk,
  seedDaters,
  stackIsReady,
  STACK_REQUIRED,
  supportedCityId,
  waitlistRow,
  type OpenRestaurant,
  type Organizer,
  type QaBusiness,
} from './support/fixtures';

const TIMEOUT = 30_000;
const PREFIX = 'p94jphone';
const DATER_PREFIX = 'p94jphonedaters';
const QUESTION = `${PREFIX}: do you take bookings for eight?`;
const THREAD_TITLE = `${PREFIX} A quiet place to read on Sunday?`;
const THREAD_BODY = `Somewhere with good light and no music, ${PREFIX}.`;
const LIMITS = {
  threadsPerDay: 5,
  repliesPerDay: 20,
  titleMax: 120,
  bodyMax: 2000,
  replyMax: 1000,
};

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

/** Open a link on a fresh launch; the session survives in the keychain (P94f). */
async function openFresh(url: string): Promise<void> {
  await device.launchApp({ newInstance: true, url });
}

describe('TASK-094j on the phone — one person across Phase 4', () => {
  let alice: Organizer;
  let bob: Organizer;
  let restaurant: OpenRestaurant | undefined;
  let qa: QaBusiness | undefined;
  let productId = '';
  let matchId = '';
  let eventId = '';
  let cityId: string | null = null;
  let categoryId: string | null = null;
  let ready = false;

  beforeAll(async () => {
    ready = await stackIsReady();
    if (!ready) return;

    alice = await freshDater(DATER_PREFIX, `${PREFIX} Alice`);
    bob = await freshDater(DATER_PREFIX, `${PREFIX} Bob`);
    await allowDating();
    await seedDaters(DATER_PREFIX, [
      { userId: alice.userId, gender: 'woman' },
      { userId: bob.userId, gender: 'man' },
    ]);
    // The two date flags untargeted; the match rule is left as it ships (on).
    await allowEventCreation(alice, { dateMode: true });
    await restoreDateEventMatchRule();
    await likeThroughApi(alice, bob.userId);
    await likeThroughApi(bob, alice.userId);
    matchId = await activeMatchId(alice, bob.userId);

    restaurant = await openRestaurant(PREFIX);
    productId = await plantProduct(restaurant.businessId, `${PREFIX} tasting menu`);
    qa = await openQaBusiness(`${PREFIX}qa`);
    cityId = await supportedCityId('Toronto');
    categoryId = await activeCategoryId('Coffee Shops');
    await allowTalk(LIMITS);

    await device.launchApp({ newInstance: true, permissions: { notifications: 'YES' } });
    await waitFor(element(by.id('login-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('login-email')).replaceText(alice.email);
    await element(by.id('login-password')).replaceText(alice.password);
    await element(by.id('login-submit')).tap();
    await waitFor(element(by.id('home-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
  });

  afterAll(async () => {
    if (!ready) return;
    if (eventId !== '') await cleanUpEvent(eventId);
    if (restaurant !== undefined) await closeRestaurant(restaurant);
    if (qa !== undefined) await closeQaBusiness(qa);
    await cleanUpForum([alice.userId]);
    await restoreTalk();
    await restoreDatingRules();
    await cleanUpDaters(DATER_PREFIX);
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

  itWhenReady(
    'a product’s Date Event asks who it is with and invites the match (q450)',
    async () => {
      await openFresh(`jeiger://products/${productId}`);
      // The meatball under the photo (TASK-304), then q1290: Create Event ▸ Set Up a Date.
      await waitFor(element(by.id('product-more')))
        .toBeVisible()
        .withTimeout(TIMEOUT);
      await element(by.id('product-more')).tap();
      await waitFor(element(by.id('product-create-event')))
        .toBeVisible()
        .withTimeout(TIMEOUT);
      await element(by.id('product-create-event')).tap();
      await waitFor(element(by.id('product-date')))
        .toBeVisible()
        .withTimeout(TIMEOUT);
      await element(by.id('product-date')).tap();

      await waitFor(element(by.id('date-with-screen')))
        .toBeVisible()
        .withTimeout(TIMEOUT);
      await waitFor(element(by.id(`date-with-${matchId}`)))
        .toBeVisible()
        .withTimeout(TIMEOUT);
      await element(by.id(`date-with-${matchId}`)).tap();

      await waitFor(element(by.id('new-event-title')))
        .toBeVisible()
        .withTimeout(TIMEOUT);
      await element(by.id('new-event-title')).replaceText(`${PREFIX} dinner`);
      await element(by.id('new-event-submit')).tap();
      await waitFor(element(by.id('edit-event-screen')))
        .toBeVisible()
        .withTimeout(TIMEOUT);

      eventId = (await latestEventBy(alice.userId)) ?? '';
      assert.notEqual(eventId, '', 'the Date Event is stored');
      // The match's other seat is the event's participant — the match rule's answer.
      assert.match(await participantIdByName(eventId, `${PREFIX} Bob`), /^[0-9a-f-]{36}$/u);
    },
  );

  itWhenReady('a table is booked and a place in line joined (RST-1)', async () => {
    const venue = restaurant;
    if (venue === undefined) throw new Error('No restaurant.');
    await openFresh(`jeiger://biz/${venue.slug}`);
    await waitFor(element(by.id('biz-reserve')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('biz-reserve')).tap();
    await waitFor(element(by.id('reserve-slot')).atIndex(0))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('reserve-slot')).atIndex(0).tap();
    await waitFor(element(by.id('confirm-form')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('confirm-name')).replaceText('Alice');
    // Required: the restaurant texts a reminder and can reach the guest on the day.
    await element(by.id('confirm-phone')).replaceText('+447700900123');
    await element(by.id('confirm-submit')).tap();
    await waitFor(element(by.id('just-booked')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    assert.equal((await reservationRow(venue.businessId, alice.userId))?.status, 'confirmed');

    await openFresh(`jeiger://biz/${venue.slug}`);
    await waitFor(element(by.id('biz-join-waitlist')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('biz-join-waitlist')).tap();
    await waitFor(element(by.id('join-form')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('join-name')).replaceText('Alice');
    await element(by.id('join-submit')).tap();
    await waitFor(element(by.id('waitlist-waiting')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    assert.equal((await waitlistRow(venue.businessId, alice.userId))?.status, 'waiting');
  });

  itWhenReady('a listing is asked a question (QA-1)', async () => {
    const listing = qa;
    if (listing === undefined) throw new Error('No Q&A listing.');
    await openFresh(`jeiger://biz/${listing.slug}`);
    await waitFor(element(by.id('biz-qa')))
      .toBeVisible()
      .whileElement(by.id('business-screen'))
      .scroll(300, 'down');
    await element(by.id('biz-qa')).tap();
    await waitFor(element(by.id('qa-ask-input')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('qa-ask-input')).replaceText(QUESTION);
    await element(by.id('qa-ask-submit')).tap();
    const rows = await eventually(
      () => qaQuestionRows(listing.businessId),
      (found) => found.some((row) => row.body === QUESTION),
    );
    const mine = rows.find((row) => row.body === QUESTION);
    assert.equal(mine?.authorId, alice.userId);
    assert.equal(mine?.status, 'published');
  });

  itWhenReady('a Talk thread is started in her city', async () => {
    if (cityId === null || categoryId === null) {
      console.warn(
        'Skipped Talk: needs Toronto and "Coffee Shops" (pnpm --filter api db:seed:staging)',
      );
      return;
    }
    await openFresh(`jeiger://talk/new?city=${cityId}&category=${categoryId}`);
    await waitFor(element(by.id('talk-new-title')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('talk-new-title')).replaceText(THREAD_TITLE);
    await element(by.id('talk-new-body')).replaceText(THREAD_BODY);
    await element(by.id('talk-new-post')).tap();
    await waitFor(element(by.id('talk-thread-body')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    const thread = await eventually(
      () => latestThreadBy(alice.userId),
      (found) => found?.title === THREAD_TITLE,
    );
    assert.equal(thread?.title, THREAD_TITLE);
    assert.equal(thread?.cityId, cityId);
  });

  itWhenReady('the plan screen and the wallet open on her account (PLAN-1, PAY-1)', async () => {
    await openFresh('jeiger://plans');
    await waitFor(element(by.id('plans-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await openFresh('jeiger://settings/wallet');
    await waitFor(element(by.id('wallet-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
  });
});
