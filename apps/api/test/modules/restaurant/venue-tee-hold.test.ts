/**
 * TASK-243c acceptance (`RST-7`, PRD §12 q1350, ADR-181 §3): an 08:00 tee time
 * of four at a golf course sells two places to one event and two to another,
 * and a third is refused; a whole tee time is offered only where the course
 * sells one; a start between tee times holds nothing and shows the day's tee
 * times; with no sheet the course takes requests as before.
 */

import { describe, expect, it } from 'vitest';
import type { VenueTeeBlock, VenueTeeHoles, VenueTeeNine, VenueTeeSheet } from '@jeiger/contracts';

import type { VenueTeeOffer } from '../../../src/modules/business/venue/tee-sheets.service.js';
import {
  DEFAULT_VENUE_LANE_RULES,
  type VenueLaneRules,
} from '../../../src/modules/business/venue/venue-units.service.js';
import { VenueBookingRejectedError } from '../../../src/modules/restaurant/venue-booking-errors.js';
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
const HOUR = 3_600_000;
const NOW = new Date();
/** 08:00 UTC ten days ahead: a tee time of the sheet below. */
const DAY = new Date(NOW.getTime() + 10 * 24 * HOUR);
const EIGHT = new Date(Date.UTC(DAY.getUTCFullYear(), DAY.getUTCMonth(), DAY.getUTCDate(), 8));

const SHEET: VenueTeeSheet = {
  firstTee: '07:00',
  lastTee: '16:00',
  intervalMin: 10,
  days: [0, 1, 2, 3, 4, 5, 6],
  playersPerTeeTime: 4,
  minPlayers: 1,
  pairing: 'open',
  products: [{ holes: 18, pricePerPlayerMinor: 6000 }],
};

/** `venue_tee_places` in memory; a row counts while its booking stands and its hold has not lapsed. */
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
        ['requested', 'accepted', 'held', 'proposed_time'].includes(booking.status) &&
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

interface Options {
  readonly sheet?: Partial<VenueTeeSheet> | null;
  readonly blocks?: VenueTeeBlock[];
}

function setup(options: Options = {}) {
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
  const offer: VenueTeeOffer | undefined =
    options.sheet === null
      ? undefined
      : {
          sheet: { ...SHEET, ...options.sheet },
          timezone: 'UTC',
          currency: 'GBP',
          cancelCutoffHours: null,
        };
  const teeStore = new FakeTeeStore(h.store);
  const tee = new VenueTeeService(
    {
      sheetFor: async () => offer,
      blocksBetween: async () => options.blocks ?? [],
    } as never,
    teeStore as never,
  );
  const config: Record<string, unknown> = {
    'venue.hold_minutes': 10,
    'venue.instant_book_min_tier': 'verified',
  };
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
    { isOn: async (key: string) => key === 'venue_instant_book' } as never,
    { get: async (key: string) => config[key] } as never,
    new VenueBookingEvents({ publish: async () => ({}) } as never),
    undefined,
    tee,
  );
  return { ...h, holds, teeStore };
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

describe('places at a golf tee time (TASK-243c)', () => {
  it('sells an 08:00 of four as two places to one event and two to another, then refuses a third', async () => {
    const { holds, teeStore } = setup();

    const first = await holds.hold(ORGANIZER, EVENT, { places: 2 }, NOW);
    expect(first.tee?.teeTime).toBe(EIGHT.toISOString());
    expect(first.tee?.held).toEqual({
      places: 2,
      exclusive: false,
      holes: 18,
      nine: 'front',
      turnTime: null,
    });

    await holds.hold(ORGANIZER, OTHER_EVENT, { places: 2 }, NOW);
    expect(teeStore.rows.map((row) => row.places)).toEqual([2, 2]);

    const third = await holds.options(ORGANIZER, THIRD_EVENT, NOW);
    expect(third).toMatchObject({ available: false, refusal: 'tee_full' });
    expect(third.tee?.teeTimes.find((time) => time.at === EIGHT.toISOString())?.free).toBe(0);
    expect(await refusalOf(() => holds.hold(ORGANIZER, THIRD_EVENT, { places: 1 }, NOW))).toBe(
      'tee_full',
    );
  });

  it('holds the places only for the hold window, and a lapsed hold frees them', async () => {
    const { holds, teeStore } = setup();
    await holds.hold(ORGANIZER, EVENT, { places: 4 }, NOW);
    expect(teeStore.rows[0]?.expiresAt?.getTime()).toBe(NOW.getTime() + 10 * 60_000);

    const later = new Date(NOW.getTime() + 11 * 60_000);
    const free = await holds.options(ORGANIZER, OTHER_EVENT, later);
    expect(free.available).toBe(true);
    await holds.hold(ORGANIZER, OTHER_EVENT, { places: 4 }, later);
  });

  it('a released hold gives its places back', async () => {
    const { holds } = setup();
    await holds.hold(ORGANIZER, EVENT, { places: 4 }, NOW);
    await holds.release(ORGANIZER, EVENT, NOW);
    expect((await holds.options(ORGANIZER, OTHER_EVENT, NOW)).available).toBe(true);
  });

  it('offers a whole tee time only where the course sells one', async () => {
    const open = setup();
    await expect(
      open.holds.hold(ORGANIZER, EVENT, { places: 2, exclusive: true }, NOW),
    ).rejects.toBeInstanceOf(VenueBookingRejectedError);

    const option = setup({ sheet: { pairing: 'exclusive_option' } });
    const whole = await option.holds.hold(ORGANIZER, EVENT, { places: 2, exclusive: true }, NOW);
    expect(whole.tee?.held?.exclusive).toBe(true);
    // Nobody joins a tee time held whole, though two places are unused.
    expect(
      await refusalOf(() => option.holds.hold(ORGANIZER, OTHER_EVENT, { places: 1 }, NOW)),
    ).toBe('tee_full');
  });

  it('defaults the places to the party, inside the course’s smallest booking', async () => {
    const { holds, teeStore } = setup({ sheet: { minPlayers: 3 } });
    await holds.hold(ORGANIZER, EVENT, {}, NOW);
    expect(teeStore.rows[0]?.places).toBe(3);
  });

  it('holds nothing for a start between tee times, and shows the day’s tee times to move to', async () => {
    const { holds, facts: eventFacts } = setup();
    eventFacts.set(
      EVENT,
      facts({
        venueSetupTypeId: GOLF,
        partySize: 2,
        startsAt: new Date(EIGHT.getTime() + 5 * 60_000),
        durationMin: 240,
      }),
    );
    const options = await holds.options(ORGANIZER, EVENT, NOW);
    expect(options.refusal).toBe('no_tee_time');
    expect(options.tee?.teeTime).toBeNull();
    expect(options.tee?.teeTimes[0]).toEqual({
      at: new Date(EIGHT.getTime() - HOUR).toISOString(),
      free: 4,
    });
    expect(await refusalOf(() => holds.hold(ORGANIZER, EVENT, {}, NOW))).toBe('no_tee_time');
  });

  it('a blocked tee time is not one', async () => {
    const { holds } = setup({
      blocks: [
        {
          id: '44444444-0000-4000-8000-000000000001',
          startsAt: new Date(EIGHT.getTime() - HOUR).toISOString(),
          endsAt: new Date(EIGHT.getTime() + HOUR).toISOString(),
          reason: 'tournament',
          note: null,
        },
      ],
    });
    expect(await refusalOf(() => holds.hold(ORGANIZER, EVENT, {}, NOW))).toBe('no_tee_time');
  });

  it('with no tee sheet, a golf course is asked by request as before', async () => {
    const { holds, store } = setup({ sheet: null });
    expect(await refusalOf(() => holds.hold(ORGANIZER, EVENT, {}, NOW))).toBe('not_instant');
    expect(store.active()).toHaveLength(0);
  });
});

/**
 * TASK-243j acceptance (`RST-7`, ADR-181 §3): with a 2h10 turn, an 18-hole round
 * at 08:00 takes its places again at the 10:10 back-nine tee time, and a 9-hole
 * round on the back nine that would overfill it is refused; a course with no
 * turn behaves as before.
 */
describe('golf routes and the turn (TASK-243j)', () => {
  const TEN_TEN = new Date(EIGHT.getTime() + 130 * 60_000);
  const TWO_NINES: Partial<VenueTeeSheet> = {
    turnMin: 130,
    products: [
      { holes: 9, pricePerPlayerMinor: 3500 },
      { holes: 18, pricePerPlayerMinor: 6000 },
    ],
  };

  function atTenTen(h: ReturnType<typeof setup>, id: string): void {
    h.facts.set(
      id,
      facts({
        eventId: id,
        venueSetupTypeId: GOLF,
        partySize: 2,
        startsAt: TEN_TEN,
        durationMin: 120,
      }),
    );
  }

  it('an 18-hole booking at 08:00 shows its places taken at the 10:10 back-nine tee time', async () => {
    const h = setup({ sheet: TWO_NINES });
    const held = await h.holds.hold(ORGANIZER, EVENT, { places: 4, holes: 18 }, NOW);
    expect(held.tee?.held).toMatchObject({
      holes: 18,
      nine: 'front',
      turnTime: TEN_TEN.toISOString(),
    });
    expect(held.tee?.turnMin).toBe(130);

    atTenTen(h, OTHER_EVENT);
    const options = await h.holds.options(ORGANIZER, OTHER_EVENT, NOW);
    const tenTen = options.tee?.teeTimes.find((time) => time.at === TEN_TEN.toISOString());
    // Hole 1 at 10:10 is free; hole 10 is the 08:00 group's.
    expect(tenTen).toEqual({ at: TEN_TEN.toISOString(), free: 4, freeBack: 0 });
    expect(
      await refusalOf(() =>
        h.holds.hold(ORGANIZER, OTHER_EVENT, { places: 1, holes: 9, nine: 'back' }, NOW),
      ),
    ).toBe('tee_full');
    // The front nine at 10:10 still sells.
    const front = await h.holds.hold(ORGANIZER, OTHER_EVENT, { places: 2, holes: 9 }, NOW);
    expect(front.tee?.held).toMatchObject({ nine: 'front', turnTime: null });
  });

  it('shares the back-nine tee time between a turning round and a back-nine start, up to its places', async () => {
    const h = setup({ sheet: TWO_NINES });
    await h.holds.hold(ORGANIZER, EVENT, { places: 2, holes: 18 }, NOW);
    atTenTen(h, OTHER_EVENT);
    const back = await h.holds.hold(
      ORGANIZER,
      OTHER_EVENT,
      { places: 2, holes: 9, nine: 'back' },
      NOW,
    );
    expect(back.tee?.held).toMatchObject({ holes: 9, nine: 'back', turnTime: null });
    atTenTen(h, THIRD_EVENT);
    expect(
      await refusalOf(() =>
        h.holds.hold(ORGANIZER, THIRD_EVENT, { places: 1, holes: 9, nine: 'back' }, NOW),
      ),
    ).toBe('tee_full');
  });

  it('refuses an 18-hole round whose turn is already full, though its start is free', async () => {
    const h = setup({ sheet: TWO_NINES });
    atTenTen(h, OTHER_EVENT);
    await h.holds.hold(ORGANIZER, OTHER_EVENT, { places: 4, holes: 9, nine: 'back' }, NOW);
    expect(
      await refusalOf(() => h.holds.hold(ORGANIZER, EVENT, { places: 1, holes: 18 }, NOW)),
    ).toBe('tee_full');
    // A 9-hole round from hole 1 never reaches the turn, so it fits.
    await h.holds.hold(ORGANIZER, EVENT, { places: 1, holes: 9 }, NOW);
  });

  it('rounds the turn up to the next tee time on the sheet', async () => {
    const h = setup({ sheet: { ...TWO_NINES, turnMin: 125 } });
    const held = await h.holds.hold(ORGANIZER, EVENT, { places: 2, holes: 18 }, NOW);
    expect(held.tee?.held?.turnTime).toBe(TEN_TEN.toISOString());
  });

  it('starts only 9-hole rounds on the back nine, and only where the course has a turn', async () => {
    const twoNines = setup({ sheet: TWO_NINES });
    await expect(
      twoNines.holds.hold(ORGANIZER, EVENT, { places: 2, holes: 18, nine: 'back' }, NOW),
    ).rejects.toBeInstanceOf(VenueBookingRejectedError);
    const oneNine = setup({ sheet: { products: TWO_NINES.products ?? [] } });
    await expect(
      oneNine.holds.hold(ORGANIZER, EVENT, { places: 2, holes: 9, nine: 'back' }, NOW),
    ).rejects.toBeInstanceOf(VenueBookingRejectedError);
  });

  it('a course with no turn is unchanged: one start, no turn, no back-nine places', async () => {
    const h = setup();
    const held = await h.holds.hold(ORGANIZER, EVENT, { places: 4 }, NOW);
    expect(held.tee?.held).toMatchObject({ nine: 'front', turnTime: null });
    expect(held.tee?.turnMin).toBeNull();
    atTenTen(h, OTHER_EVENT);
    const options = await h.holds.options(ORGANIZER, OTHER_EVENT, NOW);
    const tenTen = options.tee?.teeTimes.find((time) => time.at === TEN_TEN.toISOString());
    expect(tenTen).toEqual({ at: TEN_TEN.toISOString(), free: 4 });
    expect(h.teeStore.rows[0]?.turnTime).toBeNull();
  });
});

/**
 * TASK-243k acceptance (`RST-7`, ADR-181 §3): a two-tee sheet offers tee times on
 * hole 1 and hole 10; an 18-hole group from hole 10 crosses at the turn and takes
 * the front nine's places there; a sheet without crossover is unchanged.
 */
describe('crossover (two-tee) starts (TASK-243k)', () => {
  const TEN_TEN = new Date(EIGHT.getTime() + 130 * 60_000);
  const TWO_TEE: Partial<VenueTeeSheet> = {
    turnMin: 130,
    crossover: true,
    products: [
      { holes: 9, pricePerPlayerMinor: 3500 },
      { holes: 18, pricePerPlayerMinor: 6000 },
    ],
  };

  function startAt(h: ReturnType<typeof setup>, id: string, at: Date): void {
    h.facts.set(
      id,
      facts({ eventId: id, venueSetupTypeId: GOLF, partySize: 2, startsAt: at, durationMin: 240 }),
    );
  }

  it('offers both tees, and an 18-hole round from hole 10 takes the front nine’s places at its turn', async () => {
    const h = setup({ sheet: TWO_TEE });
    const before = await h.holds.options(ORGANIZER, EVENT, NOW);
    expect(before.tee?.crossover).toBe(true);
    expect(before.tee?.teeTimes.find((time) => time.at === EIGHT.toISOString())).toEqual({
      at: EIGHT.toISOString(),
      free: 4,
      freeBack: 4,
    });

    const held = await h.holds.hold(ORGANIZER, EVENT, { places: 4, holes: 18, nine: 'back' }, NOW);
    expect(held.tee?.held).toMatchObject({
      holes: 18,
      nine: 'back',
      turnTime: TEN_TEN.toISOString(),
    });

    startAt(h, OTHER_EVENT, TEN_TEN);
    const options = await h.holds.options(ORGANIZER, OTHER_EVENT, NOW);
    // Hole 1 at 10:10 is the crossing group's; hole 10 at 10:10 is free.
    expect(options.tee?.teeTimes.find((time) => time.at === TEN_TEN.toISOString())).toEqual({
      at: TEN_TEN.toISOString(),
      free: 0,
      freeBack: 4,
    });
    expect(options).toMatchObject({ available: false, refusal: 'tee_full' });
    expect(
      await refusalOf(() => h.holds.hold(ORGANIZER, OTHER_EVENT, { places: 1, holes: 9 }, NOW)),
    ).toBe('tee_full');
    await h.holds.hold(ORGANIZER, OTHER_EVENT, { places: 2, holes: 9, nine: 'back' }, NOW);
  });

  it('refuses a hole-10 round whose crossing to hole 1 is already full', async () => {
    const h = setup({ sheet: TWO_TEE });
    startAt(h, OTHER_EVENT, TEN_TEN);
    await h.holds.hold(ORGANIZER, OTHER_EVENT, { places: 4, holes: 9 }, NOW);
    expect(
      await refusalOf(() =>
        h.holds.hold(ORGANIZER, EVENT, { places: 1, holes: 18, nine: 'back' }, NOW),
      ),
    ).toBe('tee_full');
  });

  it('a sheet with a turn but no crossover still starts 18 holes on hole 1 only', async () => {
    const h = setup({ sheet: { ...TWO_TEE, crossover: false } });
    await expect(
      h.holds.hold(ORGANIZER, EVENT, { places: 2, holes: 18, nine: 'back' }, NOW),
    ).rejects.toBeInstanceOf(VenueBookingRejectedError);
    const held = await h.holds.hold(ORGANIZER, EVENT, { places: 2, holes: 18 }, NOW);
    expect(held.tee?.held).toMatchObject({ nine: 'front', turnTime: TEN_TEN.toISOString() });
    expect(held.tee?.crossover).toBe(false);
  });
});
