/**
 * P44 acceptance · **capacity block prevents overlapping accept** (`RST-4`:
 * "Venue event bookings … block tables/rooms"; PDD §8.5: "Acceptance blocks
 * capacity for the slot"), and the rest of the venue's three decisions.
 *
 * The fake store sums overlapping accepted parties exactly as `placesHeld`'s
 * SQL does; `venue-booking.integration.test.ts` proves the same refusal
 * against PostgreSQL with two acceptances racing.
 */

import { ConflictException, NotFoundException, BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import {
  VenueBookingRejectedError,
  translateVenueBookingError,
} from '../../../src/modules/restaurant/venue-booking-errors.js';
import {
  EVENT,
  MANAGER,
  NOW,
  ORGANIZER,
  OTHER_EVENT,
  OTHER_VENUE,
  STARTS_AT,
  THIRD_EVENT,
  VENUE,
  bookingRow,
  harness,
  statusesPublished,
  templatesFired,
} from './support/restaurant-fakes.js';

const HOUR = 3_600_000;

async function reasonOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    if (error instanceof VenueBookingRejectedError) return error.reason;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('capacity blocking on acceptance', () => {
  it('accepts a party that fits and marks its places blocked', async () => {
    const { service, store } = harness();
    const booking = store.seed(bookingRow({ partySize: 30 }));

    const accepted = await service.decide(VENUE, booking.id, 'accept', {}, MANAGER, NOW);

    expect(accepted).toMatchObject({
      status: 'accepted',
      capacityBlocked: true,
      decidedBy: MANAGER,
    });
    expect(store.locks).toEqual([VENUE]);
  });

  it('refuses an overlapping acceptance that would exceed the venue’s capacity', async () => {
    // The criterion. Capacity 40: 30 accepted 19:00–21:00, then 20 asking 20:00–22:00.
    const { service, store } = harness();
    const first = store.seed(bookingRow({ partySize: 30 }));
    const second = store.seed(
      bookingRow({
        eventId: OTHER_EVENT,
        partySize: 20,
        slotStart: new Date(STARTS_AT.getTime() + HOUR),
        slotEnd: new Date(STARTS_AT.getTime() + 3 * HOUR),
      }),
    );
    await service.decide(VENUE, first.id, 'accept', {}, MANAGER, NOW);

    const refusal = await service
      .decide(VENUE, second.id, 'accept', {}, MANAGER, NOW)
      .catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(VenueBookingRejectedError);
    expect(refusal).toMatchObject({
      reason: 'capacity',
      details: { capacity: 40, held: 30, partySize: 20 },
    });
    expect(store.rows.get(second.id)).toMatchObject({
      status: 'requested',
      capacityBlocked: false,
    });
  });

  it('accepts back-to-back slots, which do not overlap', async () => {
    const { service, store } = harness();
    const early = store.seed(bookingRow({ partySize: 40 }));
    const late = store.seed(
      bookingRow({
        eventId: OTHER_EVENT,
        partySize: 40,
        slotStart: new Date(STARTS_AT.getTime() + 2 * HOUR),
        slotEnd: new Date(STARTS_AT.getTime() + 4 * HOUR),
      }),
    );

    await service.decide(VENUE, early.id, 'accept', {}, MANAGER, NOW);
    await expect(service.decide(VENUE, late.id, 'accept', {}, MANAGER, NOW)).resolves.toMatchObject(
      {
        status: 'accepted',
      },
    );
  });

  it('accepts exactly up to capacity, and counts only accepted bookings', async () => {
    const { service, store } = harness();
    store.seed(bookingRow({ eventId: THIRD_EVENT, partySize: 35 })); // requested: holds nothing
    const a = store.seed(bookingRow({ partySize: 25 }));
    const b = store.seed(bookingRow({ eventId: OTHER_EVENT, partySize: 15 }));

    await service.decide(VENUE, a.id, 'accept', {}, MANAGER, NOW);
    await expect(service.decide(VENUE, b.id, 'accept', {}, MANAGER, NOW)).resolves.toMatchObject({
      status: 'accepted',
    });
  });

  it('releases the places when an accepted booking is withdrawn', async () => {
    const { service, store } = harness();
    const first = store.seed(bookingRow({ partySize: 40 }));
    const second = store.seed(bookingRow({ eventId: OTHER_EVENT, partySize: 10 }));
    await service.decide(VENUE, first.id, 'accept', {}, MANAGER, NOW);
    expect(await reasonOf(() => service.decide(VENUE, second.id, 'accept', {}, MANAGER, NOW))).toBe(
      'capacity',
    );

    await service.cancelForEvent(EVENT, 'the event was cancelled', ORGANIZER);

    await expect(
      service.decide(VENUE, second.id, 'accept', {}, MANAGER, NOW),
    ).resolves.toMatchObject({
      status: 'accepted',
    });
  });

  it('counts per venue: another venue’s acceptance holds none of these places', async () => {
    const { service, store } = harness();
    const elsewhere = store.seed(bookingRow({ businessId: OTHER_VENUE, partySize: 40 }));
    const here = store.seed(bookingRow({ eventId: OTHER_EVENT, partySize: 40 }));

    await service.decide(OTHER_VENUE, elsewhere.id, 'accept', {}, MANAGER, NOW);
    await expect(service.decide(VENUE, here.id, 'accept', {}, MANAGER, NOW)).resolves.toMatchObject(
      {
        status: 'accepted',
      },
    );
  });

  it('counts a party the floor seated with no reservation as in the room (P97a, q535)', async () => {
    // Capacity 40: twenty walk-ins seated at 18:30 and expected until 20:30
    // overlap a 19:00 request for thirty.
    const { service, store } = harness({
      openSeatings: [
        {
          partyKind: 'walk_in',
          partySize: 20,
          areaId: null,
          seatedAt: new Date(STARTS_AT.getTime() - HOUR / 2),
          expectedEndAt: new Date(STARTS_AT.getTime() + 1.5 * HOUR),
        },
      ],
    });
    const booking = store.seed(bookingRow({ partySize: 30 }));

    const refusal = await service
      .decide(VENUE, booking.id, 'accept', {}, MANAGER, NOW)
      .catch((error: unknown) => error);
    expect(refusal).toMatchObject({
      reason: 'capacity',
      details: { capacity: 40, held: 20, reserved: 20, partySize: 30 },
    });
  });

  it('refuses to accept at a listing that is no longer a bookable venue', async () => {
    const { service, store, venues } = harness();
    venues.set(VENUE, { ...venues.get(VENUE)!, bookable: false });
    const booking = store.seed(bookingRow());

    expect(
      await reasonOf(() => service.decide(VENUE, booking.id, 'accept', {}, MANAGER, NOW)),
    ).toBe('not_bookable');
  });
});

describe('the three decisions', () => {
  it('declines, blocking nothing, and tells the organizer', async () => {
    const { service, store, notifications, threads, bus } = harness();
    const booking = store.seed(bookingRow({ conversationId: 'conv-1' }));

    const declined = await service.decide(
      VENUE,
      booking.id,
      'decline',
      { notes: 'We are closed for a private party.' },
      MANAGER,
      NOW,
    );

    expect(declined).toMatchObject({ status: 'declined', capacityBlocked: false });
    expect(threads.lines.at(-1)).toEqual({
      conversationId: 'conv-1',
      body: 'The venue declined this request.\nWe are closed for a private party.',
    });
    const call = notifications.trigger.mock.calls.at(-1)?.[0] as {
      templateKey: string;
      recipients: { userId: string }[];
      variables: Record<string, string>;
    };
    expect(call.templateKey).toBe('events.venue_booking_decision');
    expect(call.recipients).toEqual([{ userId: ORGANIZER }]);
    expect(call.variables).toMatchObject({
      venueName: 'The Old Hall',
      eventTitle: 'Cocktail night',
      decision: 'declined your venue request',
      detail: 'We are closed for a private party.',
      eventUrl: `/events/${EVENT}`,
    });
    expect(statusesPublished(bus)).toEqual(['declined']);
  });

  it('proposes another time, recording the slot and telling the organizer what it is', async () => {
    const { service, store, notifications } = harness();
    const booking = store.seed(bookingRow());
    const slot = { start: '2026-10-03T19:00:00.000Z', end: '2026-10-03T21:00:00.000Z' };

    const proposed = await service.decide(
      VENUE,
      booking.id,
      'propose_time',
      { slot },
      MANAGER,
      NOW,
    );

    expect(proposed).toMatchObject({
      status: 'proposed_time',
      capacityBlocked: false,
      proposedSlotStart: new Date(slot.start),
      proposedSlotEnd: new Date(slot.end),
    });
    expect(templatesFired(notifications)).toEqual(['events.venue_booking_decision']);
    const first = notifications.trigger.mock.calls[0]?.[0] as
      { variables: Record<string, string> } | undefined;
    expect(first?.variables['detail']).toBe(`Proposed time: ${slot.start} to ${slot.end}.`);
  });

  it('may still accept or decline after proposing, and the accepted slot is the original', async () => {
    const { service, store } = harness();
    const booking = store.seed(bookingRow());
    await service.decide(
      VENUE,
      booking.id,
      'propose_time',
      { slot: { start: '2026-10-03T19:00:00.000Z', end: '2026-10-03T21:00:00.000Z' } },
      MANAGER,
      NOW,
    );

    const accepted = await service.decide(VENUE, booking.id, 'accept', {}, MANAGER, NOW);
    expect(accepted).toMatchObject({
      status: 'accepted',
      slotStart: STARTS_AT,
      proposedSlotStart: null,
    });
  });

  it('refuses a proposal that is malformed, backwards or in the past', async () => {
    const { service, store } = harness();
    const booking = store.seed(bookingRow());
    const propose = (slot: unknown) =>
      reasonOf(() =>
        service.decide(VENUE, booking.id, 'propose_time', { slot: slot as never }, MANAGER, NOW),
      );

    expect(await propose(undefined)).toBe('invalid');
    expect(await propose({ start: '2026-10-03T21:00:00Z', end: '2026-10-03T19:00:00Z' })).toBe(
      'invalid',
    );
    expect(await propose({ start: '2026-09-01T19:00:00Z', end: '2026-09-01T21:00:00Z' })).toBe(
      'invalid',
    );
  });

  it('refuses every decision the machine forbids', async () => {
    const { service, store } = harness();
    const declined = store.seed(bookingRow({ status: 'declined' }));
    const cancelled = store.seed(bookingRow({ eventId: OTHER_EVENT, status: 'cancelled' }));
    const accepted = store.seed(
      bookingRow({ eventId: THIRD_EVENT, status: 'accepted', capacityBlocked: true }),
    );

    for (const [row, decision] of [
      [declined, 'accept'],
      [declined, 'decline'],
      [cancelled, 'accept'],
      [accepted, 'accept'],
      [accepted, 'decline'],
      [accepted, 'propose_time'],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop
      const reason = await reasonOf(() =>
        service.decide(
          VENUE,
          row.id,
          decision,
          { slot: { start: '2026-10-03T19:00:00Z', end: '2026-10-03T21:00:00Z' } },
          MANAGER,
          NOW,
        ),
      );
      expect(reason, `${row.status} → ${decision}`).toBe('illegal_transition');
    }
  });

  it('answers a booking of another venue exactly as one that does not exist', async () => {
    const { service, store } = harness();
    const booking = store.seed(bookingRow({ businessId: OTHER_VENUE }));

    expect(
      await reasonOf(() => service.decide(VENUE, booking.id, 'decline', {}, MANAGER, NOW)),
    ).toBe('not_found');
    expect(await reasonOf(() => service.forBusiness(VENUE, booking.id))).toBe('not_found');
    expect(
      await reasonOf(() => service.decide(VENUE, 'missing', 'decline', {}, MANAGER, NOW)),
    ).toBe('not_found');
  });

  it('does not repeat an earlier note on a later decision', async () => {
    const { service, store, notifications } = harness();
    const booking = store.seed(bookingRow());
    await service.decide(
      VENUE,
      booking.id,
      'propose_time',
      { slot: { start: '2026-10-03T19:00:00Z', end: '2026-10-03T21:00:00Z' }, notes: 'Saturday?' },
      MANAGER,
      NOW,
    );
    await service.decide(VENUE, booking.id, 'accept', {}, MANAGER, NOW);

    const last = notifications.trigger.mock.calls.at(-1)?.[0] as {
      variables: Record<string, string>;
    };
    expect(last.variables['detail']).toBe('No note was added.');
  });

  it('decides even when nobody can be told', async () => {
    const { service, store, facts: all } = harness();
    all.delete(EVENT);
    const booking = store.seed(bookingRow());

    await expect(
      service.decide(VENUE, booking.id, 'decline', {}, MANAGER, NOW),
    ).resolves.toMatchObject({ status: 'declined' });
  });
});

describe('the organizer’s view', () => {
  it('shows the newest booking to the organizer and a 404 to anybody else', async () => {
    const { service, store } = harness();
    store.seed(bookingRow({ status: 'cancelled' }));
    const current = store.seed(bookingRow());

    expect((await service.forOrganizer(EVENT, ORGANIZER)).row.id).toBe(current.id);
    expect(await reasonOf(() => service.forOrganizer(EVENT, MANAGER))).toBe('not_found');
  });

  it('is a 404 for an event with no booking yet', async () => {
    const { service } = harness();
    expect(await reasonOf(() => service.forOrganizer(EVENT, ORGANIZER))).toBe('not_found');
  });
});

function refuseWith(reason: VenueBookingRejectedError['reason']): Promise<never> {
  return translateVenueBookingError(async () => {
    throw new VenueBookingRejectedError(reason, reason);
  });
}

describe('translateVenueBookingError', () => {
  it('maps not_found to 404, the conflicts to 409 and the rest to 400', async () => {
    const run = refuseWith;

    await expect(run('not_found')).rejects.toBeInstanceOf(NotFoundException);
    await expect(run('capacity')).rejects.toBeInstanceOf(ConflictException);
    await expect(run('illegal_transition')).rejects.toBeInstanceOf(ConflictException);
    await expect(run('not_bookable')).rejects.toBeInstanceOf(ConflictException);
    await expect(run('invalid')).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      translateVenueBookingError(async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    await expect(translateVenueBookingError(async () => 7)).resolves.toBe(7);
  });
});
