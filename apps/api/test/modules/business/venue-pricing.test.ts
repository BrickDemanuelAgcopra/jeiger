/**
 * TASK-243p acceptance, the owner's half (`RST-6`, `RST-7`, `MON-3`; PRD §12
 * q1465–q1469): rates and demand tiers are saved only over a priced, hourly offer
 * in a known time zone, and a booking is priced with them only when all is stated.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import type { VenueOfferPricingWrite, VenueRate } from '@jeiger/contracts';

import { VenuePricingService } from '../../../src/modules/business/venue/venue-pricing.service.js';

const FRIDAY: VenueRate = { days: [5], from: '18:00', to: '22:00', priceMinor: 3000 };
const TIER = { fromOccupancyPct: 50, multiplierBp: 15_000 };
const FULL: VenueOfferPricingWrite = { rates: [FRIDAY], demand: { tiers: [TIER] } };

function setup() {
  const state = {
    on: true,
    offer: { unit_price_minor: '2000', cancel_cutoff_hours: 24 } as
      { unit_price_minor: string | null; cancel_cutoff_hours: number | null } | undefined,
    saved: undefined as { rates: unknown; demand_tiers: unknown } | undefined,
    business: { timezone: 'Asia/Manila', venuePricing: { currency: 'PHP' } } as
      { timezone: string | null; venuePricing: unknown } | undefined,
    type: { bookingModel: 'exclusive' } as { bookingModel?: string } | undefined,
  };
  const query = async (sql: string, params: readonly unknown[]): Promise<unknown[]> => {
    if (sql.includes('INSERT INTO venue_offer_pricing')) {
      state.saved = {
        rates: JSON.parse(String(params[2])),
        demand_tiers: params[3] === null ? null : JSON.parse(String(params[3])),
      };
      return [];
    }
    const row = sql.includes('FROM venue_offer_pricing') ? state.saved : state.offer;
    return row === undefined ? [] : [row];
  };
  const service = new VenuePricingService(
    { query } as never,
    { findById: async () => state.business } as never,
    { isOn: async () => state.on } as never,
    { get: async (key: string) => (key.endsWith('floor_bp') ? 5000 : 30_000) } as never,
    { get: async () => state.type } as never,
  );
  return { service, state };
}

let h: ReturnType<typeof setup>;
beforeEach(() => {
  h = setup();
});

const put = (write: VenueOfferPricingWrite) => h.service.put('venue-1', 'type-1', write, 'owner-1');

describe('the owner’s rates', () => {
  it('are saved and read back with the offer’s price and the platform’s clamp', async () => {
    expect(await put(FULL)).toEqual({
      venueTypeId: 'type-1',
      rates: [FRIDAY],
      demand: { tiers: [TIER] },
      unitPriceMinor: 2000,
      currency: 'PHP',
      timezone: 'Asia/Manila',
      demandFloorBp: 5000,
      demandMaxBp: 30_000,
    });
  });

  it('read as none before any are saved, for a listing that states nothing', async () => {
    h.state.business = undefined;
    h.state.offer = { unit_price_minor: null, cancel_cutoff_hours: null };
    expect(await h.service.view('venue-1', 'type-1')).toMatchObject({
      rates: [],
      demand: null,
      unitPriceMinor: null,
      currency: null,
      timezone: null,
    });
  });

  it('can be cleared even where they could not be set', async () => {
    h.state.offer = { unit_price_minor: null, cancel_cutoff_hours: null };
    h.state.type = { bookingModel: 'places' };
    expect(await put({ rates: [], demand: null })).toMatchObject({ rates: [], demand: null });
  });

  it('need a price, an hourly offer and a time zone, each said at once', async () => {
    h.state.offer = { unit_price_minor: null, cancel_cutoff_hours: null };
    h.state.type = { bookingModel: 'places' };
    h.state.business = { timezone: null, venuePricing: null };
    const refused = await put(FULL).catch((error: unknown) => error);
    expect(
      (refused as { fieldErrors: { code: string }[] }).fieldErrors.map((problem) => problem.code),
    ).toEqual(['no_price', 'not_hourly', 'no_timezone']);
    expect(h.state.saved).toBeUndefined();
  });

  it('need a time zone that exists; demand alone needs none', async () => {
    h.state.business = { timezone: 'Nowhere/Here', venuePricing: { currency: 'PHP' } };
    await expect(put(FULL)).rejects.toMatchObject({ fieldErrors: [{ code: 'no_timezone' }] });
    h.state.business = undefined;
    await expect(put(FULL)).rejects.toMatchObject({ fieldErrors: [{ code: 'no_timezone' }] });
    expect(await put({ rates: [], demand: { tiers: [TIER] } })).toMatchObject({
      demand: { tiers: [TIER] },
    });
  });

  it('are refused when two overlap on a day they share', async () => {
    await expect(
      put({ rates: [FRIDAY, { ...FRIDAY, from: '20:00', to: '23:00' }], demand: null }),
    ).rejects.toMatchObject({ fieldErrors: [{ code: 'overlap', path: 'rates.1.from' }] });
  });

  it('are the offer’s: a type not offered is not found, and an unknown one reads as hourly', async () => {
    h.state.type = undefined;
    expect(await put(FULL)).toMatchObject({ rates: [FRIDAY] });
    h.state.offer = undefined;
    await expect(h.service.view('venue-1', 'type-1')).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('are closed while the flag is off', async () => {
    h.state.on = false;
    await expect(h.service.view('venue-1', 'type-1')).rejects.toMatchObject({ reason: 'invalid' });
    await expect(put(FULL)).rejects.toMatchObject({ reason: 'invalid' });
  });
});

describe('the terms a booking is priced with', () => {
  const terms = () => h.service.termsFor('venue-1', 'type-1');

  it('carry the base price, the rates, the tiers and the clamp', async () => {
    h.state.saved = { rates: [FRIDAY], demand_tiers: [TIER] };
    expect(await terms()).toEqual({
      baseMinor: 2000,
      currency: 'PHP',
      cancelCutoffHours: 24,
      timeZone: 'Asia/Manila',
      rates: [FRIDAY],
      demandTiers: [TIER],
      floorBp: 5000,
      maxBp: 30_000,
    });
  });

  it('fall back to UTC and to the single price', async () => {
    h.state.business = { timezone: null, venuePricing: { currency: 'PHP' } };
    expect(await terms()).toMatchObject({ timeZone: 'UTC', rates: [], demandTiers: null });
  });

  it('never guess from a row that no longer parses', async () => {
    h.state.saved = { rates: [{ days: [9] }], demand_tiers: [{ multiplierBp: 'x' }] };
    expect(await terms()).toMatchObject({ baseMinor: 2000, rates: [], demandTiers: null });
  });

  it.each([
    ['the flag is off', () => (h.state.on = false)],
    ['the type is not offered', () => (h.state.offer = undefined)],
    [
      'the offer has no price',
      () => (h.state.offer = { unit_price_minor: null, cancel_cutoff_hours: null }),
    ],
    ['the listing is gone', () => (h.state.business = undefined)],
    [
      'the venue states no currency',
      () => (h.state.business = { timezone: null, venuePricing: null }),
    ],
    [
      'the currency is not a code',
      () => (h.state.business = { timezone: null, venuePricing: { currency: 'PESO' } }),
    ],
  ])('are none when %s', async (_name, arrange) => {
    arrange();
    expect(await terms()).toBeUndefined();
  });
});
