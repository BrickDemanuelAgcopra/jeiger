/**
 * Reserve and Join Waitlist on the phone (P94e · TASK-094e · `RST-1`).
 *
 * What a device proves: from a restaurant's listing, **Reserve** (drawn
 * because the listing declares the attribute, q542) offers the day's times,
 * a tap holds one, the details book it, and the booking screen the seeded copy
 * links to shows it — with the stored row `confirmed` and `source = 'app'`;
 * cancelling asks first and writes `cancelled`. **Join Waitlist** puts the
 * guest in the line, the host's Notify reaches the open status screen by
 * polling (q540 — no push needed), and the stored party is `notified`. A
 * texted status link with a dead token opens the status-link screen rather
 * than the party route beside it.
 *
 * What it cannot: a *real* texted link. Only the token's hash is stored and
 * the SMS goes to a console sink locally, so the link's session-less read and
 * leave are `test/p94e-restaurant-api.test.ts`'s (no `Authorization` header,
 * every refusal the same answer). And the card step: no restaurant here asks
 * for a card, and the unit test covers naming a saved one.
 */

import { strict as assert } from 'node:assert';
import { by, device, element, waitFor } from 'detox';

import {
  closeRestaurant,
  freshOrganizer,
  notifyParty,
  openRestaurant,
  reservationRow,
  stackIsReady,
  STACK_REQUIRED,
  waitlistRow,
  type OpenRestaurant,
  type Organizer,
} from './support/fixtures';

const TIMEOUT = 30_000;

describe('TASK-094e on the phone — Reserve and Join Waitlist (P94e)', () => {
  let guest: Organizer;
  let restaurant: OpenRestaurant | undefined;
  let ready = false;

  beforeAll(async () => {
    ready = await stackIsReady();
    if (!ready) return;
    restaurant = await openRestaurant('p94eres');
    guest = await freshOrganizer('p94eres-guest');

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
    if (restaurant !== undefined) await closeRestaurant(restaurant);
  });

  it('reserves a table from the listing, then cancels it after asking', async () => {
    if (!ready || restaurant === undefined) {
      console.warn(`Skipped\n${STACK_REQUIRED}`);
      return;
    }
    await device.openURL({ url: `jeiger://biz/${restaurant.slug}` });
    await waitFor(element(by.id('biz-reserve')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('biz-reserve')).tap();

    await waitFor(element(by.id('reserve-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    // Two of us. The day re-reads for the new party.
    await element(by.id('reserve-party-more')).tap();
    await waitFor(element(by.id('reserve-slot')).atIndex(0))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('reserve-slot')).atIndex(0).tap();

    // The hold is on the screen's own parameters now: the details step.
    await waitFor(element(by.id('confirm-form')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    const held = await reservationRow(restaurant.businessId, guest.userId);
    assert.equal(held?.status, 'held');
    await element(by.id('confirm-name')).replaceText('Sam Guest');
    await element(by.id('confirm-phone')).replaceText('+447700900123');
    await element(by.id('confirm-submit')).tap();

    await waitFor(element(by.id('reservation-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.id('just-booked')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.text('Confirmed')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    const booked = await reservationRow(restaurant.businessId, guest.userId);
    assert.deepEqual(
      { status: booked?.status, partySize: booked?.partySize, source: booked?.source },
      { status: 'confirmed', partySize: 2, source: 'app' },
    );

    // Asked first: nothing is written until the confirmation.
    await waitFor(element(by.id('cancel-open')))
      .toBeVisible()
      .whileElement(by.type('android.widget.ScrollView'))
      .scroll(300, 'down');
    await element(by.id('cancel-open')).tap();
    assert.equal((await reservationRow(restaurant.businessId, guest.userId))?.status, 'confirmed');
    await waitFor(element(by.id('cancel-submit')))
      .toBeVisible()
      .whileElement(by.type('android.widget.ScrollView'))
      .scroll(300, 'down');
    await element(by.id('cancel-submit')).tap();

    await waitFor(element(by.id('reservation-settled')))
      .toExist()
      .withTimeout(TIMEOUT);
    assert.equal((await reservationRow(restaurant.businessId, guest.userId))?.status, 'cancelled');
  });

  it('joins the line from the listing and sees the host’s Notify without a push', async () => {
    if (!ready || restaurant === undefined) {
      console.warn(`Skipped\n${STACK_REQUIRED}`);
      return;
    }
    await device.openURL({ url: `jeiger://biz/${restaurant.slug}` });
    await waitFor(element(by.id('biz-join-waitlist')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('biz-join-waitlist')).tap();

    await waitFor(element(by.id('join-form')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('join-name')).replaceText('Sam Guest');
    // No number: the restaurant will call the name, and the screen says so.
    await element(by.id('join-submit')).tap();

    await waitFor(element(by.id('waitlist-waiting')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.id('waitlist-sms')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    const joined = await waitlistRow(restaurant.businessId, guest.userId);
    assert.equal(joined?.status, 'waiting');
    assert.equal(joined?.source, 'app');

    // The host acts; the open screen re-reads every 20 s (q540).
    await notifyParty(restaurant, joined?.id ?? '');
    await waitFor(element(by.id('waitlist-ready')))
      .toBeVisible()
      .withTimeout(60_000);
    assert.equal((await waitlistRow(restaurant.businessId, guest.userId))?.status, 'notified');
  });

  it('opens a texted status link on its own screen, not as a party id', async () => {
    if (!ready) {
      console.warn(`Skipped\n${STACK_REQUIRED}`);
      return;
    }
    await device.openURL({ url: 'jeiger://waitlist/status?t=not-a-real-token' });
    await waitFor(element(by.id('waitlist-link-dead')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
  });
});
