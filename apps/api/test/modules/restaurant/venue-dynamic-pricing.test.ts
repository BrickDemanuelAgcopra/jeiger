/**
 * TASK-243p (`RST-6`, `RST-7`, `MON-3`; PRD §12 q1465–q1469): the hold panel
 * quotes a slot by the one price rule, a hold copies that price onto the
 * booking, the panel then shows the copy (locked), demand reads the occupancy
 * of the offer's units already held, and with the flag off nothing is priced
 * here at all.
 */

import { describe, expect, it } from 'vitest';
import type { VenueSlotQuote } from '@jeiger/contracts';

import type { VenuePricingTerms } from '../../../src/modules/business/venue/venue-pricing.service.js';
import {
  DEFAULT_VENUE_LANE_RULES,
  type VenueLaneRules,
  type VenueUnitFacts,
} from '../../../src/modules/business/venue/venue-units.service.js';
import {
  VenueBookingPriceService,
  venuePriceIsDynamic,
  type VenueBookingPrice,
} from '../../../src/modules/restaurant/venue-booking-price.service.js';
import { VenueBookingEvents } from '../../../src/modules/restaurant/venue-booking.events.js';
import { VenueHoldService } from '../../../src/modules/restaurant/venue-hold.service.js';
import { EVENT, ORGANIZER, VENUE, facts, harness } from './support/restaurant-fakes.js';

const LANES = '11111111-0000-4000-8000-000000000002';
const HALL = '22222222-0000-4000-8000-000000000002';
/** Friday 7 June 2030, 19:00 in London; Wednesday 5 June 2030, 19:00 in London. */
const FRIDAY_19 = new Date('2030-06-07T18:00:00.000Z');
const WEDNESDAY_19 = new Date('2030-06-05T18:00:00.000Z');
const NOW = new Date('2030-05-01T12:00:00.000Z');

const UNITS: VenueUnitFacts[] = [1, 2, 3, 4].map((cell) => ({
  id: `lane-${cell}`,
  venueTypeId: LANES,
  spaceId: HALL,
  cellBase: 4,
  label: `Lane ${cell}`,
  cells: [cell],
  status: 'active',
  position: cell,
}));

const TERMS: VenuePricingTerms = {
  baseMinor: 2000,
  currency: 'GBP',
  cancelCutoffHours: 24,
  timeZone: 'Europe/London',
  rates: [{ days: [5], from: '18:00', to: '22:00', priceMinor: 3000 }],
  demandTiers: null,
  floorBp: 5_000,
  maxBp: 20_000,
};

/** The real rule over an in-memory copy table: `copy` and `copiesOf` are the only database. */
class MemoryPrices extends VenueBookingPriceService {
  readonly copies = new Map<string, VenueBookingPrice>();

  constructor(private readonly terms: VenuePricingTerms | undefined) {
    super({} as never, { termsFor: async () => undefined } as never);
  }

  override async termsFor(): Promise<VenuePricingTerms | undefined> {
    return this.terms;
  }

  override async copy(
    booking: { readonly id: string },
    terms: VenuePricingTerms,
    quote: VenueSlotQuote,
  ): Promise<void> {
    if (this.copies.has(booking.id)) return;
    this.copies.set(booking.id, {
      quote: { ...quote, locked: true },
      baseMinor: terms.baseMinor,
      cancelCutoffHours: null,
    });
  }

  override async copiesOf(ids: readonly string[]): Promise<Map<string, VenueBookingPrice>> {
    return new Map(ids.flatMap((id) => (this.copies.has(id) ? [[id, this.copies.get(id)!]] : [])));
  }
}

function setup(startsAt: Date, terms: VenuePricingTerms | null = TERMS) {
  const h = harness({ units: UNITS, unitsOn: true });
  h.facts.set(
    EVENT,
    facts({ venueSetupTypeId: LANES, unitsRequested: 2, partySize: 8, startsAt, durationMin: 120 }),
  );
  const config: Record<string, unknown> = {
    'venue.hold_minutes': 10,
    'venue.instant_book_min_tier': 'verified',
  };
  const prices = new MemoryPrices(terms ?? undefined);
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
      unitsOf: async () => UNITS,
      laneRules: async (): Promise<VenueLaneRules> => DEFAULT_VENUE_LANE_RULES,
    } as never,
    { isOn: async (key: string) => key === 'venue_instant_book' } as never,
    { get: async (key: string) => config[key] } as never,
    new VenueBookingEvents({ publish: async () => ({}) } as never),
    undefined,
    undefined,
    undefined,
    prices,
  );
  return { ...h, holds, prices };
}

describe('dynamic venue pricing on the hold (TASK-243p)', () => {
  it('quotes and then charges the Friday-evening rate for a Friday 19:00 hold', async () => {
    const { holds, prices, store } = setup(FRIDAY_19);

    const before = await holds.options(ORGANIZER, EVENT, NOW);
    expect(before.price).toMatchObject({
      amountMinor: 2 * 2 * 3000,
      currency: 'GBP',
      units: 2,
      durationMin: 120,
      multiplierBp: 10_000,
      demand: false,
      locked: false,
    });

    const after = await holds.hold(ORGANIZER, EVENT, {}, NOW);
    const [row] = store.active();
    expect(prices.copies.get(row!.id)?.quote.amountMinor).toBe(12_000);
    expect(after.price).toMatchObject({ amountMinor: 12_000, locked: true });
    expect(venuePriceIsDynamic(prices.copies.get(row!.id)!)).toBe(true);
  });

  it('charges the weekday single price for the same hold on a Wednesday', async () => {
    const { holds, prices, store } = setup(WEDNESDAY_19);
    await holds.hold(ORGANIZER, EVENT, {}, NOW);
    const [row] = store.active();
    const copied = prices.copies.get(row!.id)!;
    expect(copied.quote.amountMinor).toBe(2 * 2 * 2000);
    expect(venuePriceIsDynamic(copied)).toBe(false);
  });

  it('an offer with no rates charges its single price as before', async () => {
    const { holds, prices, store } = setup(FRIDAY_19, { ...TERMS, rates: [] });
    await holds.hold(ORGANIZER, EVENT, {}, NOW);
    const [row] = store.active();
    expect(prices.copies.get(row!.id)?.quote.amountMinor).toBe(8_000);
  });

  it('prices demand by the share of the offer’s lanes already held, and locks it at the hold', async () => {
    const terms: VenuePricingTerms = {
      ...TERMS,
      rates: [],
      demandTiers: [{ fromOccupancyPct: 50, multiplierBp: 15_000 }],
    };
    const { holds, prices, store } = setup(FRIDAY_19, terms);
    // Another booking holds two of the four lanes over the slot: 50 % occupied.
    store.cells.push(
      ...[1, 2].map((cell) => ({
        bookingId: 'other',
        businessId: VENUE,
        key: 4 * 64 + cell,
        spaceId: HALL,
        cell,
        start: FRIDAY_19,
        end: new Date(FRIDAY_19.getTime() + 2 * 3_600_000),
        expiresAt: null,
      })),
    );

    const quoted = await holds.options(ORGANIZER, EVENT, NOW);
    expect(quoted.price).toMatchObject({ multiplierBp: 15_000, demand: true, locked: false });
    expect(quoted.price?.amountMinor).toBe(12_000);

    await holds.hold(ORGANIZER, EVENT, {}, NOW);
    const [row] = store.active();
    expect(prices.copies.get(row!.id)?.quote).toMatchObject({
      amountMinor: 12_000,
      multiplierBp: 15_000,
      locked: true,
    });
  });

  it('prices nothing while the flag is off (no terms): the panel carries no price', async () => {
    const { holds, prices } = setup(FRIDAY_19, null);
    const options = await holds.options(ORGANIZER, EVENT, NOW);
    expect(options.price).toBeUndefined();
    await holds.hold(ORGANIZER, EVENT, {}, NOW);
    expect(prices.copies.size).toBe(0);
  });
});
