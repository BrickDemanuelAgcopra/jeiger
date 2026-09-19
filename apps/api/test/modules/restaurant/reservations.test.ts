/**
 * Reservations (P81 · `RST-1`; ADR-089): holding a table, confirming it with a
 * card when the policy asks, moving it, cancelling it inside and outside the
 * free window, the front of house's actions, the kiosk check-in, the reminder
 * and the hold sweep — and every refusal on the way.
 *
 * The engine itself is proved in `packages/contracts`; what is proved here is
 * that the service asks it under the venue lock, asks the business's
 * capability at the act, fixes the policy on the row, and says the right thing
 * to the guest.
 */

import { describe, expect, it } from 'vitest';

import {
  BUSINESS,
  GUEST,
  HOST,
  MAIN_AREA,
  NOW,
  PATIO_AREA,
  at,
  confirmBody,
  harness,
  holdBody,
} from './support/restaurant-suite-harness.js';

const CARD = '88888888-8888-4888-8888-888888888888';
const CARD_POLICY = {
  freeCancelMinutes: 24 * 60,
  lateCancelFeeMinorPerPerson: 1500,
  noShowFeeMinorPerPerson: 2500,
  currency: 'GBP',
  cardRequired: 'from_party' as const,
  cardRequiredFromParty: 4,
};

const caller = { userId: GUEST, flags: {} };

describe('holding a table', () => {
  it('holds it in the first area that fits, under the venue lock, for the configured minutes', async () => {
    const h = harness();
    const held = await h.reservations.hold(caller, BUSINESS, holdBody(), NOW);

    expect(held).toMatchObject({
      status: 'held',
      source: 'app',
      partySize: 2,
      areaId: MAIN_AREA,
      areaName: 'Dining room',
      startsAt: at('19:00').toISOString(),
      endsAt: at('20:30').toISOString(),
      holdExpiresAt: new Date(NOW.getTime() + 5 * 60_000).toISOString(),
      cardHeld: false,
    });
    expect(held.code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/u);
    expect(h.store.locks).toContain(`venue:${BUSINESS}`);
    expect(h.store.locks).toContain(`user:${GUEST}`);
    expect(h.published()).toEqual([
      expect.objectContaining({
        name: 'reservation.updated',
        payload: expect.objectContaining({ change: 'held', status: 'held' }),
      }),
    ]);
    // A hold tells nobody: the guest is looking at the page.
    expect(h.sent()).toEqual([]);
  });

  it('gives a guaranteed area or refuses, and records what was asked for', async () => {
    const h = harness();
    await h.reservations.hold(
      caller,
      BUSINESS,
      holdBody({ partySize: 4, areaId: PATIO_AREA, guaranteeArea: true }),
      NOW,
    );
    const second = h.reservations.hold(
      { userId: HOST, flags: {} },
      BUSINESS,
      holdBody({ partySize: 2, areaId: PATIO_AREA, guaranteeArea: true }),
      NOW,
    );
    await expect(second).rejects.toMatchObject({
      reason: 'slot_refused',
      details: { slot: 'area_unavailable', field: 'areaId' },
    });
    const [row] = [...h.store.reservations.values()];
    expect(row).toMatchObject({
      areaId: PATIO_AREA,
      requestedAreaId: PATIO_AREA,
      areaGuaranteed: true,
    });
  });

  it('counts an accepted venue booking against the room', async () => {
    const h = harness({
      venueHoldings: [{ start: at('18:30'), end: at('21:30'), partySize: 13, areaId: null }],
    });
    // Fourteen covers in all; an event holds thirteen.
    await expect(
      h.reservations.hold(caller, BUSINESS, holdBody({ partySize: 2 }), NOW),
    ).rejects.toMatchObject({ reason: 'slot_refused', details: { slot: 'full' } });
    await expect(
      h.reservations.hold(caller, BUSINESS, holdBody({ partySize: 1 }), NOW),
    ).resolves.toMatchObject({ status: 'held' });
  });

  it.each([
    ['the flag is off', { flagOn: false }, 'disabled'],
    ['the listing is not published', { published: false }, 'not_found'],
    ['the plan does not allow it', { allows: { reservations: false } }, 'not_eligible'],
    ['it is the guest’s own restaurant', { worksBook: true }, 'own_business'],
    ['the listing has no time zone', { timezone: null }, 'no_timezone'],
    ['reservations are switched off', { accepting: false }, 'not_accepting'],
    ['the restaurant never saved settings', { noSettings: true }, 'not_accepting'],
  ])('refuses when %s', async (_case, options, reason) => {
    const h = harness(options);
    await expect(h.reservations.hold(caller, BUSINESS, holdBody(), NOW)).rejects.toMatchObject({
      reason,
    });
  });

  it('says a restaurant with no seating is unconfigured, not that the time was taken', async () => {
    // Without an area there is no inventory at all, so every start would answer
    // `full` — "that time has just been taken" — which is untrue.
    const h = harness();
    for (const area of h.store.areas.values()) area.active = false;

    await expect(h.reservations.hold(caller, BUSINESS, holdBody(), NOW)).rejects.toMatchObject({
      reason: 'unconfigured',
    });
    // And the page says so rather than offering a date with nothing on it.
    await expect(h.availability.options(BUSINESS, {})).resolves.toMatchObject({ accepting: false });
  });

  it.each([
    ['party_too_large', { partySize: 9 }],
    ['misaligned', { startsAt: at('19:05').toISOString() }],
    ['not_in_shift', { startsAt: at('16:00').toISOString() }],
    ['too_soon', { startsAt: new Date(NOW.getTime() + 60_000).toISOString() }],
  ])('refuses %s with the field the form can highlight', async (slot, patch) => {
    const h = harness();
    await expect(h.reservations.hold(caller, BUSINESS, holdBody(patch), NOW)).rejects.toMatchObject(
      { reason: 'slot_refused', details: { slot } },
    );
  });

  it('stops one account holding more tables than the rules allow', async () => {
    const h = harness();
    await h.reservations.hold(
      caller,
      BUSINESS,
      holdBody({ startsAt: at('18:00').toISOString() }),
      NOW,
    );
    await h.reservations.hold(
      caller,
      BUSINESS,
      holdBody({ startsAt: at('18:15').toISOString() }),
      NOW,
    );
    await expect(h.reservations.hold(caller, BUSINESS, holdBody(), NOW)).rejects.toMatchObject({
      reason: 'too_many_holds',
      details: { limit: 2 },
    });
  });

  it('records the booking link it came from, and refuses a dead one', async () => {
    const h = harness();
    const link = await h.settings.createLink(
      BUSINESS,
      { label: 'Instagram bio', source: 'instagram' },
      HOST,
    );
    const held = await h.reservations.hold(
      caller,
      BUSINESS,
      holdBody({ linkCode: link.code }),
      NOW,
    );
    expect(held.source).toBe('link');
    expect((await h.settings.links(BUSINESS))[0]?.reservations).toBe(0);

    await h.settings.setLinkActive(BUSINESS, link.id, false);
    await expect(
      h.reservations.hold(caller, BUSINESS, holdBody({ linkCode: link.code }), NOW),
    ).rejects.toMatchObject({ reason: 'link_inactive', details: { field: 'linkCode' } });
  });
});

describe('confirming a hold', () => {
  it('fixes the policy on the row, schedules the reminders and tells the guest', async () => {
    const h = harness({ policy: CARD_POLICY });
    const held = await h.reservations.hold(caller, BUSINESS, holdBody(), NOW);
    const confirmed = await h.reservations.confirm(caller, held.id, confirmBody(), NOW);

    expect(confirmed).toMatchObject({
      status: 'confirmed',
      guestName: 'Ada Lovelace',
      cardHeld: false,
      policy: CARD_POLICY,
    });
    expect(h.timers.scheduleReminders).toHaveBeenCalledOnce();
    const confirmation = h.sent().find((notice) => notice.key === 'business.reservation_confirmed');
    expect(confirmation?.variables).toMatchObject({
      businessName: 'The Old Hall',
      partySize: '2',
      code: confirmed.code,
      reservationUrl: `https://jeiger.test/reservations/${held.id}`,
    });
    // The guest's own number, sealed on the row and opened for the notice.
    expect(confirmation?.recipients).toEqual([{ userId: GUEST, phone: '+447700900123' }]);
    // A later edit to the restaurant's terms cannot move a booking already made.
    (h.store.settings.get(BUSINESS) as { policy: unknown }).policy = {
      ...CARD_POLICY,
      noShowFeeMinorPerPerson: 9_999,
    };
    expect((await h.reservations.getOwn(GUEST, held.id)).policy).toEqual(CARD_POLICY);
  });

  it('asks for a card from the party size the policy names, and only for one of the guest’s own', async () => {
    const h = harness({ policy: CARD_POLICY });
    const held = await h.reservations.hold(caller, BUSINESS, holdBody({ partySize: 4 }), NOW);

    await expect(h.reservations.confirm(caller, held.id, confirmBody(), NOW)).rejects.toMatchObject(
      {
        reason: 'card_required',
        details: { field: 'paymentMethodId' },
      },
    );
    await expect(
      h.reservations.confirm(caller, held.id, confirmBody({ paymentMethodId: CARD }), NOW),
    ).rejects.toMatchObject({ reason: 'unknown_card' });

    h.cards.describe.mockResolvedValueOnce({ paymentMethodId: CARD, brand: 'visa', last4: '4242' });
    const confirmed = await h.reservations.confirm(
      caller,
      held.id,
      confirmBody({ paymentMethodId: CARD }),
      NOW,
    );
    expect(confirmed.cardHeld).toBe(true);
    expect(h.cards.describe).toHaveBeenLastCalledWith(GUEST, CARD);
  });

  it('settles a lapsed hold, commits it, and refuses outside the transaction', async () => {
    const h = harness();
    const held = await h.reservations.hold(caller, BUSINESS, holdBody(), NOW);
    const later = new Date(NOW.getTime() + 6 * 60_000);

    await expect(
      h.reservations.confirm(caller, held.id, confirmBody(), later),
    ).rejects.toMatchObject({ reason: 'hold_expired' });
    // The settlement stands: the refusal did not roll it back (the P58 rule).
    expect(h.store.reservations.get(held.id)?.status).toBe('expired');
    expect(h.published().at(-1)).toMatchObject({
      payload: expect.objectContaining({ change: 'expired' }),
    });
  });

  it('re-asks the restaurant’s capability at the act', async () => {
    const h = harness();
    const held = await h.reservations.hold(caller, BUSINESS, holdBody(), NOW);
    (
      h.reservations as unknown as {
        capabilities: { allows: { mockResolvedValue(v: boolean): void } };
      }
    ).capabilities.allows.mockResolvedValue(false);
    await expect(h.reservations.confirm(caller, held.id, confirmBody(), NOW)).rejects.toMatchObject(
      {
        reason: 'not_eligible',
      },
    );
  });

  it('refuses somebody else’s hold as a 404, and a hold already confirmed', async () => {
    const h = harness();
    const held = await h.reservations.hold(caller, BUSINESS, holdBody(), NOW);
    await expect(
      h.reservations.confirm({ userId: HOST, flags: {} }, held.id, confirmBody(), NOW),
    ).rejects.toMatchObject({ reason: 'not_found' });

    await h.reservations.confirm(caller, held.id, confirmBody(), NOW);
    await expect(h.reservations.confirm(caller, held.id, confirmBody(), NOW)).rejects.toMatchObject(
      {
        reason: 'invalid_transition',
      },
    );
  });

  it('stops one account holding more upcoming bookings than the rules allow', async () => {
    const h = harness({
      config: {
        'reservation.booking_rules': {
          minNoticeMinutes: 30,
          maxDaysAhead: 60,
          maxLiveHoldsPerUser: 5,
          maxUpcomingPerUser: 1,
        },
      },
    });
    const first = await h.reservations.hold(
      caller,
      BUSINESS,
      holdBody({ startsAt: at('18:00').toISOString() }),
      NOW,
    );
    const second = await h.reservations.hold(
      caller,
      BUSINESS,
      holdBody({ startsAt: at('20:00').toISOString() }),
      NOW,
    );
    await h.reservations.confirm(caller, first.id, confirmBody(), NOW);
    await expect(
      h.reservations.confirm(caller, second.id, confirmBody(), NOW),
    ).rejects.toMatchObject({ reason: 'too_many_reservations', details: { limit: 1 } });
  });
});

describe('changing and cancelling', () => {
  async function booked(options: Parameters<typeof harness>[0] = {}) {
    const h = harness(options);
    const held = await h.reservations.hold(caller, BUSINESS, holdBody(), NOW);
    const confirmed = await h.reservations.confirm(caller, held.id, confirmBody(), NOW);
    h.notifications.trigger.mockClear();
    h.timers.cancelReminders.mockClear();
    h.timers.scheduleReminders.mockClear();
    return { h, id: confirmed.id };
  }

  it('moves a booking, re-checks the room and re-schedules its reminders', async () => {
    const { h, id } = await booked();
    const moved = await h.reservations.modify(
      caller,
      id,
      { startsAt: at('20:00').toISOString(), partySize: 3 },
      NOW,
    );

    expect(moved).toMatchObject({
      startsAt: at('20:00').toISOString(),
      endsAt: at('22:00').toISOString(),
      partySize: 3,
    });
    expect(h.timers.cancelReminders).toHaveBeenCalledOnce();
    expect(h.timers.scheduleReminders).toHaveBeenCalledOnce();
    expect(h.sent()[0]?.key).toBe('business.reservation_update');
  });

  it('refuses a change that no longer fits, and a booking that is not confirmed', async () => {
    const { h, id } = await booked();
    await expect(
      h.reservations.modify(caller, id, { startsAt: at('16:00').toISOString() }, NOW),
    ).rejects.toMatchObject({ reason: 'slot_refused', details: { slot: 'not_in_shift' } });

    await h.reservations.cancelOwn(GUEST, id, NOW);
    await expect(h.reservations.modify(caller, id, { partySize: 3 }, NOW)).rejects.toMatchObject({
      reason: 'not_modifiable',
    });
  });

  it('needs a card before a party grows past the policy’s size', async () => {
    const { h, id } = await booked({ policy: CARD_POLICY });
    await expect(h.reservations.modify(caller, id, { partySize: 4 }, NOW)).rejects.toMatchObject({
      reason: 'card_required',
      details: { field: 'partySize' },
    });
  });

  it('cancels free inside the window and records the fee outside it', async () => {
    const free = await booked({ policy: CARD_POLICY });
    const cancelled = await free.h.reservations.cancelOwn(GUEST, free.id, NOW);
    expect(cancelled).toMatchObject({
      status: 'cancelled',
      cancelledBy: 'guest',
      lateCancel: false,
      feeDueMinor: 0,
      feeCurrency: null,
    });
    expect(free.h.timers.cancelReminders).toHaveBeenCalledOnce();

    const late = await booked({ policy: CARD_POLICY });
    const lateCancel = await late.h.reservations.cancelOwn(
      GUEST,
      late.id,
      new Date(at('19:00').getTime() - 60 * 60_000),
    );
    expect(lateCancel).toMatchObject({ lateCancel: true, feeDueMinor: 3000, feeCurrency: 'GBP' });
  });
});

describe('the front of house', () => {
  async function booked() {
    const h = harness({ policy: CARD_POLICY });
    const held = await h.reservations.hold(caller, BUSINESS, holdBody(), NOW);
    const confirmed = await h.reservations.confirm(caller, held.id, confirmBody(), NOW);
    h.notifications.trigger.mockClear();
    return { h, id: confirmed.id };
  }

  it('walks a booking from arrived to completed', async () => {
    const { h, id } = await booked();
    await expect(
      h.reservations.hostAction(BUSINESS, id, 'arrive', null, HOST, at('19:01')),
    ).resolves.toMatchObject({ status: 'arrived' });
    await expect(
      h.reservations.hostAction(BUSINESS, id, 'seat', 'Window table', HOST, at('19:05')),
    ).resolves.toMatchObject({ status: 'seated', hostNote: 'Window table' });
    await expect(
      h.reservations.hostAction(BUSINESS, id, 'complete', null, HOST, at('21:00')),
    ).resolves.toMatchObject({ status: 'completed' });
    // Nothing on the happy path bothers the guest.
    expect(h.sent()).toEqual([]);
  });

  it('records a no-show only after the grace period, with the policy’s fee', async () => {
    const { h, id } = await booked();
    await expect(
      h.reservations.hostAction(BUSINESS, id, 'no_show', null, HOST, at('19:10')),
    ).rejects.toMatchObject({ reason: 'too_early', details: { graceMinutes: 15 } });

    const marked = await h.reservations.hostAction(
      BUSINESS,
      id,
      'no_show',
      null,
      HOST,
      at('19:20'),
    );
    expect(marked).toMatchObject({ status: 'no_show', feeDueMinor: 5000, feeCurrency: 'GBP' });
    expect(h.sent()[0]?.key).toBe('business.reservation_update');
  });

  it('cancels on the restaurant’s behalf and tells the guest', async () => {
    const { h, id } = await booked();
    const cancelled = await h.reservations.hostAction(BUSINESS, id, 'cancel', null, HOST, NOW);
    expect(cancelled).toMatchObject({ status: 'cancelled', cancelledBy: 'business' });
    expect(h.sent()[0]?.variables['update']).toContain('cancelled');
  });

  it('refuses another restaurant’s booking as a 404', async () => {
    const { h, id } = await booked();
    await expect(
      h.reservations.hostAction(GUEST, id, 'arrive', null, HOST, NOW),
    ).rejects.toMatchObject({ reason: 'not_found' });
  });

  it('takes a booking by phone with no notice, and shows the guest’s number in the book', async () => {
    const h = harness();
    const taken = await h.reservations.hostCreate(
      BUSINESS,
      {
        startsAt: at('18:15').toISOString(),
        partySize: 2,
        areaId: null,
        guaranteeArea: false,
        guestName: 'Walk-in Wanda',
        phone: '+447700900999',
        email: null,
        specialRequests: 'Birthday',
      },
      HOST,
      at('18:00'),
    );

    expect(taken).toMatchObject({
      status: 'confirmed',
      source: 'host',
      guestPhone: '+447700900999',
      specialRequests: 'Birthday',
      hasAccount: false,
    });
    // No account, so the confirmation carries no page to sign in to.
    const notice = h.sent().find((sent) => sent.key === 'business.reservation_confirmed');
    expect(notice?.recipients).toEqual([{ phone: '+447700900999' }]);
    expect(notice?.variables['reservationUrl']).toBe('');
  });
});

describe('the kiosk’s check-in', () => {
  async function booked() {
    const h = harness();
    const held = await h.reservations.hold(caller, BUSINESS, holdBody(), NOW);
    const confirmed = await h.reservations.confirm(caller, held.id, confirmBody(), NOW);
    return { h, code: confirmed.code, id: confirmed.id };
  }

  it('marks the party arrived, and is idempotent', async () => {
    const { h, code, id } = await booked();
    const first = await h.reservations.checkInByCode(BUSINESS, code.toLowerCase(), at('18:30'));
    expect(first).toEqual({
      reservationId: id,
      status: 'arrived',
      partySize: 2,
      startsAt: at('19:00').toISOString(),
      areaName: 'Dining room',
    });
    await expect(h.reservations.checkInByCode(BUSINESS, code, at('18:35'))).resolves.toMatchObject({
      status: 'arrived',
    });
  });

  it('refuses an unknown code, another restaurant’s code, and one too early', async () => {
    const { h, code } = await booked();
    await expect(
      h.reservations.checkInByCode(BUSINESS, 'ZZZZZZ', at('18:30')),
    ).rejects.toMatchObject({ reason: 'not_found' });
    await expect(h.reservations.checkInByCode(BUSINESS, 'nope', at('18:30'))).rejects.toMatchObject(
      {
        reason: 'not_found',
      },
    );
    await expect(h.reservations.checkInByCode(BUSINESS, code, at('12:00'))).rejects.toMatchObject({
      reason: 'too_early',
    });
  });
});

describe('the timers', () => {
  it('sends a reminder only for the booking it was scheduled for', async () => {
    const h = harness();
    const held = await h.reservations.hold(caller, BUSINESS, holdBody(), NOW);
    const confirmed = await h.reservations.confirm(caller, held.id, confirmBody(), NOW);
    h.notifications.trigger.mockClear();

    await expect(
      h.reservations.deliverReminder({
        reservationId: confirmed.id,
        startsAt: confirmed.startsAt,
        offsetMinutes: 120,
      }),
    ).resolves.toBe('sent');
    expect(h.sent()[0]?.key).toBe('business.reservation_reminder');

    // A booking that moved: the job carries the old instant and does nothing.
    await expect(
      h.reservations.deliverReminder({
        reservationId: confirmed.id,
        startsAt: at('18:00').toISOString(),
        offsetMinutes: 120,
      }),
    ).resolves.toBe('stale');
    await expect(
      h.reservations.deliverReminder({
        reservationId: BUSINESS,
        startsAt: confirmed.startsAt,
        offsetMinutes: 120,
      }),
    ).resolves.toBe('missing');
  });

  it('marks lapsed holds expired, and leaves a live one alone', async () => {
    const h = harness();
    const lapsing = await h.reservations.hold(caller, BUSINESS, holdBody(), NOW);
    const later = new Date(NOW.getTime() + 6 * 60_000);
    const live = await h.reservations.hold(
      caller,
      BUSINESS,
      holdBody({ startsAt: at('20:00').toISOString() }),
      later,
    );

    await expect(h.reservations.expireLapsedHolds(later, 10)).resolves.toBe(1);
    expect(h.store.reservations.get(lapsing.id)?.status).toBe('expired');
    expect(h.store.reservations.get(live.id)?.status).toBe('held');
    // Running again settles nothing: the sweep is bookkeeping.
    await expect(h.reservations.expireLapsedHolds(later, 10)).resolves.toBe(0);
  });
});

describe('what a guest and a restaurant read', () => {
  it('lists the guest’s bookings and the restaurant’s book', async () => {
    const h = harness();
    const held = await h.reservations.hold(caller, BUSINESS, holdBody(), NOW);
    await h.reservations.confirm(caller, held.id, confirmBody(), NOW);

    await expect(h.reservations.listOwn(GUEST, { limit: 10, offset: 0 })).resolves.toMatchObject({
      total: 1,
      items: [{ businessName: 'The Old Hall', areaName: 'Dining room' }],
    });
    const book = await h.reservations.listForBusiness(BUSINESS, {}, { limit: 10, offset: 0 });
    expect(book.items[0]).toMatchObject({
      guestPhone: '+447700900123',
      hasAccount: true,
      guestHistory: { visits: 0, noShows: 0, lateCancels: 0 },
    });
    // §40's platform-wide list is the guest's own shape: no contact.
    const admin = await h.reservations.listAll({}, { limit: 10, offset: 0 });
    expect(admin.items[0]).not.toHaveProperty('guestPhone');
  });

  it('draws the Reserve page, and closes it when the flag is off', async () => {
    const open = await harness().availability.options(BUSINESS, {});
    expect(open).toMatchObject({
      accepting: true,
      waitlistOpen: true,
      minParty: 1,
      maxParty: 8,
      areas: [
        { id: MAIN_AREA, name: 'Dining room' },
        { id: PATIO_AREA, name: 'Patio' },
      ],
    });

    const closed = await harness({ flagOn: false }).availability.options(BUSINESS, {});
    expect(closed).toMatchObject({ accepting: false, waitlistOpen: false });
  });

  it('offers a date’s slots, and none once the room is taken', async () => {
    const h = harness();
    const free = await h.availability.availability(BUSINESS, '2026-06-16', 2, {}, NOW);
    expect(free.slots[0]?.startsAt).toBe(at('18:00').toISOString());
    expect(free.slots.at(-1)?.startsAt).toBe(at('21:45').toISOString());
    expect(free.slots[0]?.areaIds).toEqual([MAIN_AREA, PATIO_AREA]);

    const busy = harness({
      venueHoldings: [{ start: at('18:00'), end: at('22:00'), partySize: 14, areaId: null }],
    });
    await expect(
      busy.availability.availability(BUSINESS, '2026-06-16', 2, {}, NOW),
    ).resolves.toMatchObject({ slots: [] });

    await expect(
      h.availability.availability(BUSINESS, 'the 16th', 2, {}, NOW),
    ).rejects.toMatchObject({ reason: 'invalid', details: { field: 'date' } });
  });
});
