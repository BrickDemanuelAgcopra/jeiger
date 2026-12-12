/**
 * TASK-243d acceptance (`RST-6`, `RST-7`; PRD §12 q1350, ADR-181 §5): a golf
 * course sells two carts at ₱800 per cart and one rental set with a tee time,
 * and both appear as lines of the facility payment; with two carts in stock a
 * third is refused over the same slot, and is free again once the slots no
 * longer meet or the hold lapses; a cart charged per rider takes ⌈riders ÷ 2⌉.
 */

import { describe, expect, it } from 'vitest';
import type {
  VenueExtra,
  VenueExtraUse,
  VenueTeeHoles,
  VenueTeeNine,
  VenueTeeSheet,
} from '@jeiger/contracts';

import type { VenueTeeOffer } from '../../../src/modules/business/venue/tee-sheets.service.js';
import {
  DEFAULT_VENUE_LANE_RULES,
  type VenueLaneRules,
} from '../../../src/modules/business/venue/venue-units.service.js';
import { VenueBookingRejectedError } from '../../../src/modules/restaurant/venue-booking-errors.js';
import { VenueBookingExtrasService } from '../../../src/modules/restaurant/venue-booking-extras.service.js';
import type { VenueBookingExtraRow } from '../../../src/modules/restaurant/venue-booking-extras.store.js';
import { VenueBookingPaymentService } from '../../../src/modules/restaurant/venue-booking-payment.service.js';
import { VenueBookingEvents } from '../../../src/modules/restaurant/venue-booking.events.js';
import {
  VenueHoldRefusedError,
  VenueHoldService,
} from '../../../src/modules/restaurant/venue-hold.service.js';
import { VenueTeeService } from '../../../src/modules/restaurant/venue-tee.service.js';
import type { VenueTeePlacesRow } from '../../../src/modules/restaurant/venue-tee.store.js';
import {
  EVENT,
  OTHER_EVENT,
  ORGANIZER,
  THIRD_EVENT,
  facts,
  harness,
  type FakeVenueBookingStore,
} from './support/restaurant-fakes.js';

const GOLF = '33333333-0000-4000-8000-000000000001';
const CART = '55555555-0000-4000-8000-000000000001';
const CLUBS = '55555555-0000-4000-8000-000000000002';
const RIDER_CART = '55555555-0000-4000-8000-000000000003';
const HOUR = 3_600_000;
const NOW = new Date();
const DAY = new Date(NOW.getTime() + 10 * 24 * HOUR);
const EIGHT = new Date(Date.UTC(DAY.getUTCFullYear(), DAY.getUTCMonth(), DAY.getUTCDate(), 8));
const NOON = new Date(EIGHT.getTime() + 4 * HOUR);

const SHEET: VenueTeeSheet = {
  firstTee: '07:00',
  lastTee: '16:00',
  intervalMin: 10,
  days: [0, 1, 2, 3, 4, 5, 6],
  playersPerTeeTime: 4,
  minPlayers: 1,
  pairing: 'open',
  products: [{ holes: 18, pricePerPlayerMinor: 250_000 }],
};

const EXTRAS: VenueExtra[] = [
  {
    id: CART,
    name: 'Golf cart',
    charge: 'per_item',
    priceMinor: 80_000,
    personsPerItem: null,
    stock: 2,
    active: true,
  },
  {
    id: CLUBS,
    name: 'Rental set (right-handed)',
    charge: 'per_item',
    priceMinor: 120_000,
    personsPerItem: null,
    stock: 6,
    active: true,
  },
  {
    id: RIDER_CART,
    name: 'Cart seat',
    charge: 'per_person',
    priceMinor: 40_000,
    personsPerItem: 2,
    stock: 2,
    active: true,
  },
];

/** `venue_tee_places` in memory, as the tee test keeps it. */
class FakeTeeStore {
  readonly rows: (VenueTeePlacesRow & { expiresAt: Date | null })[] = [];

  constructor(private readonly bookings: FakeVenueBookingStore) {}

  async heldBetween(
    _businessId: string,
    _venueTypeId: string,
    from: Date,
    to: Date,
    now: Date,
    exclude: string | null,
  ): Promise<VenueTeePlacesRow[]> {
    return this.rows.filter((row) => {
      const booking = this.bookings.rows.get(row.bookingId);
      const at = (instant: Date | null) => instant !== null && instant >= from && instant < to;
      return (
        (at(row.teeTime) || at(row.turnTime)) &&
        (row.expiresAt === null || row.expiresAt > now) &&
        booking !== undefined &&
        ['accepted', 'held'].includes(booking.status) &&
        row.bookingId !== exclude
      );
    });
  }

  async insert(row: {
    bookingId: string;
    teeTime: Date;
    places: number;
    exclusive: boolean;
    holes: VenueTeeHoles;
    nine: VenueTeeNine;
    turnTime: Date | null;
    expiresAt: Date | null;
  }): Promise<void> {
    this.rows.push({ ...row });
  }

  async forBooking(bookingId: string): Promise<VenueTeePlacesRow | null> {
    return this.rows.find((row) => row.bookingId === bookingId) ?? null;
  }
}

/** `venue_booking_extras` in memory; a line counts while its booking stands, over its slot. */
class FakeExtrasStore {
  readonly rows: VenueBookingExtraRow[] = [];

  constructor(private readonly bookings: FakeVenueBookingStore) {}

  async usesOf(
    _businessId: string,
    extraIds: readonly string[],
    slot: { start: Date; end: Date },
    now: Date,
    exclude: string | null,
  ): Promise<Map<string, VenueExtraUse[]>> {
    const out = new Map<string, VenueExtraUse[]>();
    for (const row of this.rows) {
      const booking = this.bookings.rows.get(row.bookingId);
      if (booking === undefined || !extraIds.includes(row.extraId)) continue;
      if (row.bookingId === exclude) continue;
      const standing =
        booking.status === 'accepted' ||
        (booking.status === 'held' &&
          booking.holdExpiresAt !== null &&
          booking.holdExpiresAt > now);
      if (!standing || booking.slotStart >= slot.end || booking.slotEnd <= slot.start) continue;
      const list = out.get(row.extraId) ?? [];
      list.push({ start: booking.slotStart, end: booking.slotEnd, items: row.items });
      out.set(row.extraId, list);
    }
    return out;
  }

  async insert(rows: readonly VenueBookingExtraRow[]): Promise<void> {
    for (const row of rows) this.rows.push({ ...row });
  }

  async forBooking(bookingId: string): Promise<VenueBookingExtraRow[]> {
    return this.rows
      .filter((row) => row.bookingId === bookingId)
      .toSorted((a, b) => a.position - b.position);
  }
}

/** The payment row `insertDue` writes, through a repository shaped as TypeORM's. */
class FakePaymentRepository {
  readonly rows: Record<string, unknown>[] = [];

  createQueryBuilder() {
    let values: Record<string, unknown> = {};
    const builder = {
      insert: () => builder,
      values: (row: Record<string, unknown>) => {
        values = row;
        return builder;
      },
      orIgnore: () => builder,
      execute: async () => {
        if (!this.rows.some((row) => row.bookingId === values.bookingId)) {
          this.rows.push({
            id: `66666666-0000-4000-8000-00000000000${this.rows.length + 1}`,
            ...values,
            paidAt: null,
            transactionId: null,
          });
        }
      },
    };
    return builder;
  }

  async findOne({ where }: { where: { bookingId?: string; eventId?: string } }) {
    return (
      this.rows.find((row) =>
        where.bookingId === undefined
          ? row.eventId === where.eventId
          : row.bookingId === where.bookingId,
      ) ?? null
    );
  }
}

function setup(options: { extrasOn?: boolean } = {}) {
  const h = harness();
  for (const id of [EVENT, OTHER_EVENT, THIRD_EVENT]) {
    h.facts.set(
      id,
      facts({
        eventId: id,
        venueSetupTypeId: GOLF,
        partySize: 2,
        startsAt: EIGHT,
        durationMin: 240,
      }),
    );
  }
  const offer: VenueTeeOffer = {
    sheet: SHEET,
    timezone: 'UTC',
    currency: 'PHP',
    cancelCutoffHours: null,
  };
  const teeStore = new FakeTeeStore(h.store);
  const tee = new VenueTeeService(
    { sheetFor: async () => offer, blocksBetween: async () => [] } as never,
    teeStore as never,
  );
  const extrasStore = new FakeExtrasStore(h.store);
  const extras = new VenueBookingExtrasService(
    extrasStore as never,
    {
      extrasFor: async () =>
        options.extrasOn === false ? undefined : { currency: 'PHP', extras: EXTRAS },
    } as never,
  );
  const flags = {
    isOn: async (key: string) => key === 'venue_instant_book' || key === 'venue_facility_payment',
  };
  const config: Record<string, unknown> = {
    'venue.hold_minutes': 10,
    'venue.instant_book_min_tier': 'verified',
  };
  const repository = new FakePaymentRepository();
  const payments = new VenueBookingPaymentService(
    { getRepository: () => repository } as never,
    h.store as never,
    {} as never,
    { factsFor: async (id: string) => h.facts.get(id), titlesFor: async () => new Map() } as never,
    { courtPrice: async () => undefined } as never,
    flags as never,
    { get: async (key: string) => config[key] } as never,
    {} as never,
    {} as never,
    { resolveFee: async () => ({ feeAmount: 0, row: null }) } as never,
    {} as never,
    {} as never,
    undefined,
    undefined,
    tee,
    extras,
  );
  const holds = new VenueHoldService(
    { transaction: async <T>(run: (manager: unknown) => Promise<T>) => run({}) } as never,
    h.store as never,
    { factsFor: async (id: string) => h.facts.get(id), titlesFor: async () => new Map() },
    {
      instantOffer: async () => ({ instantBook: true, minNoticeHours: 24, tier: 'verified' }),
      externalBookingUrl: async () => null,
      courtRules: async () => [],
    } as never,
    {
      unitsOf: async () => [],
      laneRules: async (): Promise<VenueLaneRules> => ({
        ...DEFAULT_VENUE_LANE_RULES,
        bookingModel: 'places',
      }),
    } as never,
    flags as never,
    { get: async (key: string) => config[key] } as never,
    new VenueBookingEvents({ publish: async () => ({}) } as never),
    payments,
    tee,
    extras,
  );
  return { ...h, holds, payments, extrasStore, repository };
}

async function refusalOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    if (error instanceof VenueHoldRefusedError) return error.refusal;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('priced extras with stock (TASK-243d)', () => {
  it('puts two carts at ₱800 and one rental set on the facility payment as lines', async () => {
    const { holds, payments } = setup();
    const held = await holds.hold(
      ORGANIZER,
      EVENT,
      {
        places: 2,
        extras: [
          { extraId: CART, quantity: 2 },
          { extraId: CLUBS, quantity: 1 },
        ],
      },
      NOW,
    );
    expect(held.extras?.held).toEqual([
      { extraId: CART, quantity: 2 },
      { extraId: CLUBS, quantity: 1 },
    ]);

    const payment = await payments.forOrganizer(ORGANIZER, EVENT);
    expect(payment?.lines).toEqual([
      {
        name: 'Golf cart',
        charge: 'per_item',
        quantity: 2,
        unitPriceMinor: 80_000,
        amountMinor: 160_000,
      },
      {
        name: 'Rental set (right-handed)',
        charge: 'per_item',
        quantity: 1,
        unitPriceMinor: 120_000,
        amountMinor: 120_000,
      },
    ]);
    // Two places at ₱2,500 plus the lines.
    expect(payment?.amountMinor).toBe(2 * 250_000 + 160_000 + 120_000);
    expect(payment?.currency).toBe('PHP');
  });

  it('refuses a third cart while two are out over the slot', async () => {
    const { holds } = setup();
    await holds.hold(
      ORGANIZER,
      EVENT,
      { places: 2, extras: [{ extraId: CART, quantity: 2 }] },
      NOW,
    );

    const other = await holds.options(ORGANIZER, OTHER_EVENT, NOW);
    expect(other.extras?.offered.find((extra) => extra.id === CART)?.free).toBe(0);
    expect(
      await refusalOf(() =>
        holds.hold(
          ORGANIZER,
          OTHER_EVENT,
          { places: 2, extras: [{ extraId: CART, quantity: 1 }] },
          NOW,
        ),
      ),
    ).toBe('extra_unavailable');
  });

  it('frees the carts for a slot that does not meet, and once the hold lapses', async () => {
    const { holds, facts: eventFacts } = setup();
    await holds.hold(
      ORGANIZER,
      EVENT,
      { places: 2, extras: [{ extraId: CART, quantity: 2 }] },
      NOW,
    );

    eventFacts.set(
      THIRD_EVENT,
      facts({
        eventId: THIRD_EVENT,
        venueSetupTypeId: GOLF,
        partySize: 2,
        startsAt: NOON,
        durationMin: 240,
      }),
    );
    const noon = await holds.options(ORGANIZER, THIRD_EVENT, NOW);
    expect(noon.extras?.offered.find((extra) => extra.id === CART)?.free).toBe(2);

    const later = new Date(NOW.getTime() + 11 * 60_000);
    await holds.hold(
      ORGANIZER,
      OTHER_EVENT,
      { places: 2, extras: [{ extraId: CART, quantity: 2 }] },
      later,
    );
  });

  it('takes one cart for two riders and two for three', async () => {
    const { holds, extrasStore } = setup();
    await holds.hold(
      ORGANIZER,
      EVENT,
      { places: 3, extras: [{ extraId: RIDER_CART, quantity: 3 }] },
      NOW,
    );
    expect(extrasStore.rows[0]).toMatchObject({ quantity: 3, items: 2 });
    expect(
      await refusalOf(() =>
        holds.hold(
          ORGANIZER,
          OTHER_EVENT,
          { places: 1, extras: [{ extraId: RIDER_CART, quantity: 1 }] },
          NOW,
        ),
      ),
    ).toBe('extra_unavailable');
  });

  it('refuses an extra the offer does not sell, and offers none while the flag is off', async () => {
    const off = setup({ extrasOn: false });
    expect((await off.holds.options(ORGANIZER, EVENT, NOW)).extras).toBeUndefined();
    await expect(
      off.holds.hold(
        ORGANIZER,
        EVENT,
        { places: 2, extras: [{ extraId: CART, quantity: 1 }] },
        NOW,
      ),
    ).rejects.toBeInstanceOf(VenueBookingRejectedError);
  });
});
