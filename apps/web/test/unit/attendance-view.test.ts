/**
 * The queue, the door and the wallet — this app's own pure parts (P86c ·
 * TASK-086c; `RSVP-2`, `RSVP-3`, `RSVP-4`).
 *
 * The *rules* are in `@jeiger/contracts` and are tested there: the queue's
 * order, the scanner window, `eventWaitlistAttendeeActions`,
 * `eventWaitlistOrganizerActions`, `ticketPriceAt`, `quoteTicketOrder`. What
 * is left here is what this app decided — the paths it serves, which refusals
 * it has its own sentence for, and the two rendering rules a screen applies on
 * top of the contract.
 */

import { describe, expect, it } from 'vitest';
import {
  ATTENDANCE_ERROR_CODES,
  EVENT_WAITLIST_ERROR_CODES,
  TICKET_ERROR_CODES,
  TICKET_ORDER_STATUSES,
  canTransitionTicketOrder,
  eventMoneyPagePath,
  eventPagePath,
  type TicketOrder,
  type TicketTier,
} from '@jeiger/contracts';

import {
  CHECK_IN_REFUSALS,
  WAITLIST_REFUSALS,
  eventDoorHref,
  eventWaitlistHref,
  looksScannable,
  myTicketHref,
} from '@/lib/attendance-view';
import { isKnownRefusal } from '@/lib/refusal-copy';
import {
  TICKETS_BOUGHT_PATH,
  TICKET_REFUSALS,
  WALLET_PATH,
  buyTicketsHref,
  manageTicketsHref,
  orderHoldIsLive,
  orderIsRefundable,
  ticketOrderHref,
  tierIsSoldOut,
  tierMaxQuantity,
} from '@/lib/ticket-view';

const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const ORDER = '7c1f9b1f-9b63-5b5f-ac5f-3e7f2e2d3b22';

describe('the paths', () => {
  it('hang every organizer console off the event page contracts already names', () => {
    // `eventPagePath` is the spelling the seeded copy links to. Each console
    // is that path plus one segment, so a rename would be one edit and not
    // four spellings in four places.
    for (const href of [
      eventWaitlistHref(EVENT),
      eventDoorHref(EVENT),
      myTicketHref(EVENT),
      buyTicketsHref(EVENT),
      manageTicketsHref(EVENT),
    ]) {
      expect(href.startsWith(`${eventPagePath(EVENT)}/`)).toBe(true);
    }
  });

  it('serves the Money page at the path the API’s payout notice links to', () => {
    /*
     * `rsvp-ticket-copy.ts`'s payout notice puts `{{moneyUrl}}` in a sentence,
     * built from `eventMoneyPagePath`. The route this app serves and the copy
     * already sent are two spellings of one fact (PRD §12 q541), which is why
     * the helper moved into contracts at P86c.
     */
    expect(eventMoneyPagePath(EVENT)).toBe(`/events/${EVENT}/money`);
  });

  it('gives each console its own segment', () => {
    const hrefs = [
      eventWaitlistHref(EVENT),
      eventDoorHref(EVENT),
      myTicketHref(EVENT),
      buyTicketsHref(EVENT),
      manageTicketsHref(EVENT),
    ];
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });

  it('escapes an id rather than pasting it into a path', () => {
    expect(eventDoorHref('a/b')).toBe('/events/a%2Fb/door');
    expect(ticketOrderHref('a b')).toBe('/tickets/a%20b');
  });

  it('lands a finished checkout on the wallet with no order id in the query', () => {
    // The wallet's read is what settles the payment, and a confirmation whose
    // content came from an editable value in the address bar is a page that
    // can be made to say anything (the P53 rule).
    expect(TICKETS_BOUGHT_PATH.startsWith(`${WALLET_PATH}?`)).toBe(true);
    expect(TICKETS_BOUGHT_PATH).not.toContain('order');
  });
});

describe('the refusals this app has its own sentence for', () => {
  /*
   * Anything outside these lists keeps the API's message. The lists must
   * therefore name only codes the API can actually send: a wording for a code
   * that does not exist is dead copy, and one for a code that does exist but
   * is missing here is the API's sentence shown where this app meant to be
   * kinder.
   */
  it('names only codes the RSVP module can answer with', () => {
    const known = new Set<string>([
      ...EVENT_WAITLIST_ERROR_CODES,
      ...ATTENDANCE_ERROR_CODES,
      ...TICKET_ERROR_CODES,
      // The module's shared codes, plus `can()`'s own steps, which arrive at
      // `details.reason` from the guard rather than from this module.
      'too_many_guests',
      'capacity_reached',
      'illegal_transition',
      'rsvp_closed',
      'rsvp_not_open',
      'rsvp_not_yet_open',
      'plan',
      'flag',
      'geo',
      'mode',
      'role',
      'quota',
    ]);
    for (const code of [...WAITLIST_REFUSALS, ...CHECK_IN_REFUSALS, ...TICKET_REFUSALS]) {
      expect(known, `${code} is not a code the API sends`).toContain(code);
    }
  });

  it('words every refusal the waitlist and the door can give', () => {
    for (const code of EVENT_WAITLIST_ERROR_CODES) expect(WAITLIST_REFUSALS).toContain(code);
    for (const code of ATTENDANCE_ERROR_CODES) expect(CHECK_IN_REFUSALS).toContain(code);
  });

  it('answers false for a code it does not know, so the API’s sentence is kept', () => {
    expect(isKnownRefusal(WAITLIST_REFUSALS, 'waitlist_not_full')).toBe(true);
    expect(isKnownRefusal(WAITLIST_REFUSALS, 'something_else')).toBe(false);
    expect(isKnownRefusal(WAITLIST_REFUSALS, undefined)).toBe(false);
  });
});

describe('what the scanner will send', () => {
  const token = 'a'.repeat(43);

  it('takes exactly the shape the API mints, trimmed', () => {
    expect(looksScannable(token)).toBe(true);
    expect(looksScannable(`  ${token}\n`)).toBe(true);
  });

  it('refuses a barcode that is not one of ours before it costs a round trip', () => {
    // A loyalty card held up to the camera, a URL, an empty frame: each is
    // refused here rather than spending a request and an audit line.
    expect(looksScannable('9781234567897')).toBe(false);
    expect(looksScannable(`https://jeiger.com/check-in?t=${token}`)).toBe(false);
    expect(looksScannable('')).toBe(false);
    expect(looksScannable('a'.repeat(42))).toBe(false);
    expect(looksScannable('a'.repeat(44))).toBe(false);
  });
});

describe('what a ticket row may draw', () => {
  const tier = (over: Partial<TicketTier>): TicketTier =>
    ({
      id: ORDER,
      eventId: EVENT,
      name: 'Standard',
      description: null,
      currency: 'GBP',
      priceMinor: 2000,
      earlyBirdPriceMinor: null,
      earlyBirdUntil: null,
      quantity: null,
      maxPerOrder: 10,
      salesStartAt: null,
      salesEndAt: null,
      position: 0,
      status: 'on_sale',
      soldCount: 0,
      remaining: null,
      createdAt: '2026-09-24T00:00:00.000Z',
      updatedAt: '2026-09-24T00:00:00.000Z',
      ...over,
    }) satisfies TicketTier;

  it('treats an unbounded tier as never sold out', () => {
    expect(tierIsSoldOut(tier({ remaining: null }))).toBe(false);
    expect(tierMaxQuantity(tier({ remaining: null }))).toBe(10);
  });

  it('bounds the box by what is left as well as by the order limit', () => {
    expect(tierMaxQuantity(tier({ remaining: 3 }))).toBe(3);
    expect(tierMaxQuantity(tier({ remaining: 40 }))).toBe(10);
  });

  it('is sold out at nought, and at a negative the API should never send', () => {
    expect(tierIsSoldOut(tier({ remaining: 0 }))).toBe(true);
    expect(tierIsSoldOut(tier({ remaining: -1 }))).toBe(true);
  });
});

describe('what an order row may draw', () => {
  const order = (over: Partial<TicketOrder>): TicketOrder =>
    ({
      id: ORDER,
      eventId: EVENT,
      eventTitle: 'A night out',
      eventStartsAt: null,
      status: 'pending',
      currency: 'GBP',
      lines: [],
      quantity: 2,
      subtotalMinor: 4000,
      discountMinor: 0,
      serviceFeeMinor: 200,
      totalMinor: 4200,
      refundedMinor: 0,
      promoCode: null,
      feeExempt: false,
      holdExpiresAt: null,
      paidAt: null,
      createdAt: '2026-09-24T00:00:00.000Z',
      ...over,
    }) satisfies TicketOrder;

  /*
   * Derived from the same transition table `TicketOrderService` asks under its
   * row lock, so Refund is drawn exactly where the service would take it — a
   * hand-written list of statuses agrees today and drifts on the next one
   * (the P81b rule).
   */
  it('offers Refund exactly where the transition table does', () => {
    for (const status of TICKET_ORDER_STATUSES) {
      expect(orderIsRefundable(status), status).toBe(canTransitionTicketOrder(status, 'refunded'));
    }
  });

  it('holds a pending order’s places by the instant, not by the status', () => {
    // The hold expires by being read (ADR-104 §2), so the row honestly says
    // `pending` after the window has closed and a screen has to ask.
    const now = new Date('2026-09-24T12:00:00.000Z');
    expect(orderHoldIsLive(order({ holdExpiresAt: '2026-09-24T12:01:00.000Z' }), now)).toBe(true);
    expect(orderHoldIsLive(order({ holdExpiresAt: '2026-09-24T11:59:00.000Z' }), now)).toBe(false);
    expect(orderHoldIsLive(order({ holdExpiresAt: null }), now)).toBe(false);
  });

  it('never says a settled order is holding a place', () => {
    const now = new Date('2026-09-24T12:00:00.000Z');
    for (const status of TICKET_ORDER_STATUSES.filter((value) => value !== 'pending')) {
      expect(
        orderHoldIsLive(order({ status, holdExpiresAt: '2026-09-24T23:00:00.000Z' }), now),
        status,
      ).toBe(false);
    }
  });
});
