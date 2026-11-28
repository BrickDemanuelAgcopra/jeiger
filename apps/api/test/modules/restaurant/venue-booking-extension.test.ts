/**
 * Session extensions — TASK-243o (`RST-6`; PRD §12 q1430, q1431).
 *
 * The service over the fake store, whose `extendCells` refuses as
 * `venue_cell_holds_no_overlap` does (23P01) — the integration suite proves the
 * real constraint. The acceptance: a 2-hour lane booking extended by 30
 * minutes succeeds when the next booking on the same lanes starts after the
 * new end plus the turnaround, and is refused `unit_taken` when it does not;
 * a priced court owes more; no other booking moves.
 */

import { describe, expect, it, vi } from 'vitest';
import type { VenueBookingExtension } from '@jeiger/contracts';

import { VenueBookingEvents } from '../../../src/modules/restaurant/venue-booking.events.js';
import {
  VenueBookingExtensionService,
  VenueExtensionRefusedError,
} from '../../../src/modules/restaurant/venue-booking-extension.service.js';
import type { NewVenueBookingExtension } from '../../../src/modules/restaurant/venue-booking-extension.store.js';
import { VenueBookingRejectedError } from '../../../src/modules/restaurant/venue-booking-errors.js';
import { VenueBookingPaymentService } from '../../../src/modules/restaurant/venue-booking-payment.service.js';
import { VenueExtraUnavailableError } from '../../../src/modules/restaurant/venue-booking-extras.service.js';
import { matches } from '../../../src/modules/restaurant/venue-booking.service.js';
import {
  EVENT,
  FakeVenueBookingStore,
  MANAGER,
  ORGANIZER,
  OTHER_VENUE,
  VENUE,
  facts,
} from './support/restaurant-fakes.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = new Date('2030-06-07T18:00:00.000Z');
const NOW = new Date('2030-06-07T12:00:00.000Z');
const LANES = '22222222-0000-4000-8000-000000000001';
const TURNAROUND = 15;
const LANE_3 = {
  id: '33333333-0000-4000-8000-000000000003',
  spaceId: LANES,
  cellBase: 1,
  cells: [3],
};
const LANE_4 = {
  id: '33333333-0000-4000-8000-000000000004',
  spaceId: LANES,
  cellBase: 1,
  cells: [4],
};

class FakeExtensionStore {
  readonly rows: VenueBookingExtension[] = [];

  async insert(extension: NewVenueBookingExtension): Promise<VenueBookingExtension> {
    const row: VenueBookingExtension = {
      id: `44444444-0000-4000-8000-${String(this.rows.length + 1).padStart(12, '0')}`,
      bookingId: extension.bookingId,
      minutes: extension.minutes,
      previousEnd: extension.previousEnd.toISOString(),
      newEnd: extension.newEnd.toISOString(),
      by: extension.by,
      payment: extension.payment,
      amountMinor: extension.amountMinor,
      currency: extension.currency,
      createdAt: NOW.toISOString(),
    };
    this.rows.push(row);
    return row;
  }

  async forBooking(bookingId: string): Promise<VenueBookingExtension[]> {
    return this.rows.filter((row) => row.bookingId === bookingId);
  }
}

interface Options {
  readonly flagOn?: boolean;
  readonly money?: {
    payment: 'added' | 'owed' | 'none';
    amountMinor: number | null;
    currency: string | null;
  };
  readonly extrasRefuse?: boolean;
}

function setup(options: Options = {}) {
  const store = new FakeVenueBookingStore();
  const extensions = new FakeExtensionStore();
  const bus = { publish: vi.fn(async () => ({ id: 'e', streamId: '1-0' })) };
  const extendIn = vi.fn(
    async () => options.money ?? { payment: 'none' as const, amountMinor: null, currency: null },
  );
  const fitsLonger = vi.fn(async () => {
    if (options.extrasRefuse === true) throw new VenueExtraUnavailableError('Bowling shoes');
  });
  const service = new VenueBookingExtensionService(
    { transaction: async <T>(run: (manager: unknown) => Promise<T>) => run({}) } as never,
    store as never,
    extensions as never,
    {
      factsFor: async (eventId: string) =>
        eventId === EVENT
          ? facts({ startsAt: START, durationMin: 120, venueSetupTypeId: 'type-lanes' })
          : undefined,
      titlesFor: async () => new Map(),
    },
    {
      isOn: async (key: string) => key === 'venue_session_extensions' && options.flagOn !== false,
    } as never,
    new VenueBookingEvents(bus as never),
    { extendIn } as never,
    { fitsLonger } as never,
  );
  return { service, store, extensions, bus, extendIn, fitsLonger };
}

/** A 2-hour accepted lane booking 18:00–20:00, its lanes held to 20:15 (turnaround). */
async function accepted(
  store: FakeVenueBookingStore,
  overrides: { eventId?: string; start?: Date; hours?: number; units?: (typeof LANE_3)[] } = {},
) {
  const start = overrides.start ?? START;
  const end = new Date(start.getTime() + (overrides.hours ?? 2) * HOUR);
  const row = store.seed({
    id: `ffffffff-1111-4000-8000-${String(store.rows.size + 1).padStart(12, '0')}`,
    eventId: overrides.eventId ?? EVENT,
    businessId: VENUE,
    slotStart: start,
    slotEnd: end,
    status: 'accepted',
    capacityBlocked: true,
  });
  await store.holdUnits(
    row,
    overrides.units ?? [LANE_3, LANE_4],
    { start, end: new Date(end.getTime() + TURNAROUND * MINUTE) },
    null,
  );
  return row;
}

describe('extending a lane booking (TASK-243o)', () => {
  it('takes 30 more minutes when the next booking on the same lanes starts after the new end plus turnaround', async () => {
    const { service, store, extensions, bus } = setup();
    const booking = await accepted(store);
    // The next booking on lanes 3–4 starts at 21:00; 20:30 + 15 min turnaround = 20:45.
    const next = await accepted(store, {
      eventId: 'eeeeeeee-0000-4000-8000-00000000e009',
      start: new Date(START.getTime() + 3 * HOUR),
    });

    const extension = await service.extendForVenue(VENUE, booking.id, 30, MANAGER, NOW);

    expect(extension).toMatchObject({
      bookingId: booking.id,
      minutes: 30,
      previousEnd: new Date(START.getTime() + 2 * HOUR).toISOString(),
      newEnd: new Date(START.getTime() + 2.5 * HOUR).toISOString(),
      by: 'venue',
      payment: 'none',
    });
    expect((await store.findById(booking.id))?.slotEnd).toEqual(
      new Date(START.getTime() + 2.5 * HOUR),
    );
    // Its cells are held to the new end plus the turnaround; the next booking's did not move.
    const own = store.cells.filter((hold) => hold.bookingId === booking.id);
    expect(own.map((hold) => hold.end)).toEqual([
      new Date(START.getTime() + 2.75 * HOUR),
      new Date(START.getTime() + 2.75 * HOUR),
    ]);
    const theirs = store.cells.filter((hold) => hold.bookingId === next.id);
    expect(theirs.every((hold) => hold.start.getTime() === START.getTime() + 3 * HOUR)).toBe(true);
    expect((await store.findById(next.id))?.slotEnd).toEqual(next.slotEnd);
    expect(extensions.rows).toHaveLength(1);
    expect(bus.publish).toHaveBeenCalledTimes(1);
  });

  it('is refused unit_taken when the next booking starts inside the extra time plus turnaround, and nothing moves', async () => {
    const { service, store, extensions, bus } = setup();
    const booking = await accepted(store);
    // The next booking on lane 4 alone starts at 20:30: inside 20:15–20:45.
    await accepted(store, {
      eventId: 'eeeeeeee-0000-4000-8000-00000000e009',
      start: new Date(START.getTime() + 2.5 * HOUR),
      units: [LANE_4],
    });

    const refused = await service
      .extendForVenue(VENUE, booking.id, 30, MANAGER, NOW)
      .catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(VenueExtensionRefusedError);
    expect((refused as VenueExtensionRefusedError).refusal).toBe('unit_taken');
    expect((await store.findById(booking.id))?.slotEnd).toEqual(booking.slotEnd);
    expect(
      store.cells
        .filter((hold) => hold.bookingId === booking.id)
        .every((hold) => hold.end.getTime() === START.getTime() + 2.25 * HOUR),
    ).toBe(true);
    expect(extensions.rows).toEqual([]);
    expect(bus.publish).not.toHaveBeenCalled();
  });

  it('is refused even by the turnaround alone: 15 more minutes fit, 20 do not, before a 20:30 start', async () => {
    const { service, store } = setup();
    const booking = await accepted(store);
    await accepted(store, {
      eventId: 'eeeeeeee-0000-4000-8000-00000000e009',
      start: new Date(START.getTime() + 2.5 * HOUR),
      units: [LANE_3],
    });
    // 20:15 + 15 min turnaround = 20:30 exactly: half-open, so it fits.
    await expect(
      service.extendForVenue(VENUE, booking.id, 15, MANAGER, NOW),
    ).resolves.toMatchObject({ minutes: 15 });
    await expect(service.extendForVenue(VENUE, booking.id, 5, MANAGER, NOW)).rejects.toMatchObject({
      refusal: 'unit_taken',
    });
  });

  it('ignores a booking on other lanes', async () => {
    const { service, store } = setup();
    const booking = await accepted(store, { units: [LANE_3] });
    await accepted(store, {
      eventId: 'eeeeeeee-0000-4000-8000-00000000e009',
      start: new Date(START.getTime() + 2 * HOUR),
      units: [LANE_4],
    });
    await expect(
      service.extendForVenue(VENUE, booking.id, 60, MANAGER, NOW),
    ).resolves.toMatchObject({ minutes: 60 });
  });

  it('a priced court owes the extra time: the payment is told 120 → 150 minutes and its answer recorded', async () => {
    const { service, store, extendIn } = setup({
      money: { payment: 'added', amountMinor: 2000, currency: 'GBP' },
    });
    const booking = await accepted(store);
    const extension = await service.extendForOrganizer(ORGANIZER, EVENT, 30, NOW);
    expect(extendIn).toHaveBeenCalledWith(
      expect.objectContaining({ id: booking.id }),
      120,
      150,
      new Date(START.getTime() + 2.5 * HOUR),
      expect.anything(),
    );
    expect(extension).toMatchObject({
      by: 'organizer',
      payment: 'added',
      amountMinor: 2000,
      currency: 'GBP',
    });
  });

  it('refuses when an extra taken is not free for the extra time', async () => {
    const { service, store, extensions } = setup({ extrasRefuse: true });
    const booking = await accepted(store);
    await expect(service.extendForVenue(VENUE, booking.id, 30, MANAGER, NOW)).rejects.toMatchObject(
      { refusal: 'extra_unavailable' },
    );
    expect(extensions.rows).toEqual([]);
  });

  it('refuses while the flag is off, a booking not accepted, one that has ended, one with no lanes and a tee time', async () => {
    const off = setup({ flagOn: false });
    const offBooking = await accepted(off.store);
    await expect(
      off.service.extendForVenue(VENUE, offBooking.id, 30, MANAGER, NOW),
    ).rejects.toMatchObject({ refusal: 'off' });

    const { service, store } = setup();
    const requested = store.seed({ businessId: VENUE, status: 'requested', eventId: EVENT });
    await expect(
      service.extendForVenue(VENUE, requested.id, 30, MANAGER, NOW),
    ).rejects.toMatchObject({ refusal: 'not_extendable' });

    const booking = await accepted(store, { eventId: 'eeeeeeee-0000-4000-8000-00000000e010' });
    await expect(
      service.extendForVenue(VENUE, booking.id, 30, MANAGER, new Date(START.getTime() + 2 * HOUR)),
    ).rejects.toMatchObject({ refusal: 'ended' });
    // Running (started, not ended) is extendable.
    await expect(
      service.extendForVenue(VENUE, booking.id, 30, MANAGER, new Date(START.getTime() + HOUR)),
    ).resolves.toMatchObject({ minutes: 30 });

    const room = store.seed({
      businessId: VENUE,
      status: 'accepted',
      eventId: 'eeeeeeee-0000-4000-8000-00000000e011',
      slotStart: START,
      slotEnd: new Date(START.getTime() + 2 * HOUR),
    });
    await expect(service.extendForVenue(VENUE, room.id, 30, MANAGER, NOW)).rejects.toMatchObject({
      refusal: 'no_units',
    });

    // Holding places, not lanes: no cell holds of its own.
    const tee = await accepted(store, {
      eventId: 'eeeeeeee-0000-4000-8000-00000000e012',
      units: [],
    });
    store.teePlaces.add(tee.id);
    await expect(service.extendForVenue(VENUE, tee.id, 30, MANAGER, NOW)).rejects.toMatchObject({
      refusal: 'not_extendable',
    });
  });

  it('answers another venue’s booking and another person’s event as not found', async () => {
    const { service, store } = setup();
    const booking = await accepted(store);
    await expect(
      service.extendForVenue(OTHER_VENUE, booking.id, 30, MANAGER, NOW),
    ).rejects.toBeInstanceOf(VenueBookingRejectedError);
    await expect(service.extendForOrganizer(MANAGER, EVENT, 30, NOW)).rejects.toMatchObject({
      reason: 'not_found',
    });
    await expect(service.listForVenue(OTHER_VENUE, booking.id)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('lists a booking’s extensions to the organizer and to the venue', async () => {
    const { service, store } = setup();
    const booking = await accepted(store);
    await service.extendForVenue(VENUE, booking.id, 30, MANAGER, NOW);
    await service.extendForOrganizer(ORGANIZER, EVENT, 15, NOW);
    expect((await service.listForVenue(VENUE, booking.id)).map((row) => row.by)).toEqual([
      'venue',
      'organizer',
    ]);
    expect(await service.listForOrganizer(ORGANIZER, EVENT)).toHaveLength(2);
  });
});

/** A booking at the venue from START, `minutes` long. */
function bookingOf(minutes: number): never {
  return {
    businessId: VENUE,
    slotStart: START,
    slotEnd: new Date(START.getTime() + minutes * MINUTE),
  } as never;
}

describe('an extended booking still describes its event (TASK-243o)', () => {
  const event = facts({ startsAt: START, durationMin: 120 });
  const booking = bookingOf;

  it('matches the event’s own end, and up to the extended minutes past it', () => {
    expect(matches(booking(120), event)).toBe(true);
    expect(matches(booking(150), event)).toBe(false);
    expect(matches(booking(150), event, 30)).toBe(true);
    expect(matches(booking(160), event, 30)).toBe(false);
    // The event shortened inside the extended booking still has it.
    expect(matches(booking(150), facts({ startsAt: START, durationMin: 130 }), 30)).toBe(true);
  });

  it('never matches a moved start or a different venue', () => {
    expect(
      matches(
        booking(150),
        facts({ startsAt: new Date(START.getTime() + HOUR), durationMin: 90 }),
        30,
      ),
    ).toBe(false);
    expect(matches(booking(150), facts({ ...event, venueBusinessId: OTHER_VENUE }), 30)).toBe(
      false,
    );
  });
});

/** A payment row behind a fake repository, as the transaction's manager hands it. */
function payments(row: Record<string, unknown> | null, quote: unknown = null) {
  const updates: Record<string, unknown>[] = [];
  interface Builder {
    setLock(): Builder;
    where(): Builder;
    getOne(): Promise<Record<string, unknown> | null>;
  }
  const builder: Builder = {
    setLock: () => builder,
    where: () => builder,
    getOne: async () => row,
  };
  const repository = {
    createQueryBuilder: () => builder,
    update: vi.fn(async (_where: unknown, patch: Record<string, unknown>) => {
      updates.push(patch);
    }),
  };
  const manager = { getRepository: () => repository };
  const fees = {
    resolveFee: async (_stream: unknown, amount: number) => ({
      feeAmount: Math.round(amount / 20),
      row: null,
    }),
  };
  const service = new VenueBookingPaymentService(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    fees as never,
    {} as never,
    {} as never,
    undefined,
    undefined,
    undefined,
    undefined,
    { acceptedFor: async () => quote } as never,
  );
  return { service, manager, updates };
}

describe('VenueBookingPaymentService.extendIn (TASK-243o)', () => {
  const booking = { id: 'b1' } as never;
  const end = new Date(START.getTime() + 2.5 * HOUR);
  const due = {
    id: 'p1',
    status: 'due',
    transactionId: null,
    paidOutAt: null,
    units: 2,
    unitPriceMinor: '2000',
    amountMinor: '8000',
    currency: 'GBP',
  };

  it('adds the extra time to a payment still due: 2 lanes × 30 min × 20.00 = 20.00 more', async () => {
    const { service, manager, updates } = payments({ ...due });
    expect(await service.extendIn(booking, 120, 150, end, manager as never)).toEqual({
      payment: 'added',
      amountMinor: 2000,
      currency: 'GBP',
    });
    expect(updates).toEqual([
      { slotEnd: end },
      { amountMinor: 10_000, durationMin: 150, feeMinor: 500, feeScheduleId: null },
    ]);
  });

  it('records the extra time as owed beside a paid payment, or one with a card step in flight', async () => {
    for (const row of [
      { ...due, status: 'paid' },
      { ...due, transactionId: '99999999-0000-4000-8000-000000000001' },
    ]) {
      const { service, manager, updates } = payments(row);
      // oxlint-disable-next-line no-await-in-loop -- two cases, in order
      expect(await service.extendIn(booking, 120, 150, end, manager as never)).toEqual({
        payment: 'owed',
        amountMinor: 2000,
        currency: 'GBP',
      });
      expect(updates).toEqual([{ slotEnd: end }]);
    }
  });

  it('owes nothing with no payment, a void one, a quote, or a free court; a paid-out one keeps its slot', async () => {
    const none = { payment: 'none', amountMinor: null, currency: null };
    const missing = payments(null);
    expect(
      await missing.service.extendIn(booking, 120, 150, end, missing.manager as never),
    ).toEqual(none);

    const voided = payments({ ...due, status: 'void' });
    expect(await voided.service.extendIn(booking, 120, 150, end, voided.manager as never)).toEqual(
      none,
    );

    const quoted = payments({ ...due }, { totalMinor: 50_000 });
    expect(await quoted.service.extendIn(booking, 120, 150, end, quoted.manager as never)).toEqual(
      none,
    );

    const free = payments({ ...due, unitPriceMinor: '0' });
    expect(await free.service.extendIn(booking, 120, 150, end, free.manager as never)).toEqual(
      none,
    );

    const paidOut = payments({ ...due, status: 'refunded', paidOutAt: NOW });
    await paidOut.service.extendIn(booking, 120, 150, end, paidOut.manager as never);
    expect(paidOut.updates).toEqual([]);
  });
});
