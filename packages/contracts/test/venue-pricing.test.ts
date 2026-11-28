import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  VENUE_MULTIPLIER_ONE_BP,
  VenueOfferPricingWriteSchema,
  venueDemandMultiplierBp,
  venueOccupancyBp,
  venueOfferPricingProblems,
  venueSlotPrice,
  type VenueRate,
} from '../src/venue-pricing.js';
import { venueFacilityAmount } from '../src/venue-units.js';

const LONDON = 'Europe/London';
/** Friday 7 June 2030, 19:00 in London (BST, UTC+1). */
const FRIDAY_19 = new Date('2030-06-07T18:00:00.000Z');
/** Wednesday 5 June 2030, 19:00 in London. */
const WEDNESDAY_19 = new Date('2030-06-05T18:00:00.000Z');
const FRIDAY_EVENING: VenueRate = { days: [5], from: '18:00', to: '22:00', priceMinor: 3000 };

const price = (input: Partial<Parameters<typeof venueSlotPrice>[0]>) =>
  venueSlotPrice({
    baseMinor: 2000,
    rates: [],
    timeZone: LONDON,
    start: FRIDAY_19,
    durationMin: 120,
    units: 2,
    demand: null,
    ...input,
  });

describe('venueSlotPrice — time of day (TASK-243p)', () => {
  it('charges the Friday-evening rate for a Friday 19:00 slot and the single price otherwise', () => {
    expect(price({ rates: [FRIDAY_EVENING] }).amountMinor).toBe(2 * 2 * 3000);
    expect(price({ rates: [FRIDAY_EVENING], start: WEDNESDAY_19 }).amountMinor).toBe(2 * 2 * 2000);
    expect(price({}).amountMinor).toBe(2 * 2 * 2000);
  });

  it('prices a slot spanning two windows per minute-segment', () => {
    // Friday 17:00–19:00 local: an hour at the single price, an hour at the evening rate.
    const answer = price({
      rates: [FRIDAY_EVENING],
      start: new Date('2030-06-07T16:00:00.000Z'),
      units: 1,
    });
    expect(answer.segments).toEqual([
      { startsAt: '2030-06-07T16:00:00.000Z', minutes: 60, priceMinor: 2000 },
      { startsAt: '2030-06-07T17:00:00.000Z', minutes: 60, priceMinor: 3000 },
    ]);
    expect(answer.amountMinor).toBe(5000);
  });

  it('reads the window in the venue’s zone, not UTC', () => {
    // 19:00 in New York on a Friday is 23:00 UTC — still the evening there.
    const answer = price({
      rates: [FRIDAY_EVENING],
      timeZone: 'America/New_York',
      start: new Date('2030-06-07T23:00:00.000Z'),
      durationMin: 60,
      units: 1,
    });
    expect(answer.amountMinor).toBe(3000);
  });

  it('never prices the local hour skipped when clocks go forward (Europe/London, 31 March 2030)', () => {
    // 00:00 GMT for three real hours: local 00:00–01:00, then 02:00–04:00 BST.
    const answer = price({
      rates: [
        { days: [7], from: '01:00', to: '02:00', priceMinor: 9999 },
        { days: [7], from: '02:00', to: '03:00', priceMinor: 5000 },
      ],
      start: new Date('2030-03-31T00:00:00.000Z'),
      durationMin: 180,
      units: 1,
    });
    expect(answer.segments.map((segment) => [segment.minutes, segment.priceMinor])).toEqual([
      [60, 2000],
      [60, 5000],
      [60, 2000],
    ]);
    expect(answer.amountMinor).toBe(9000);
  });

  it('prices the repeated local hour twice when clocks go back (Europe/London, 27 October 2030)', () => {
    // 00:00 BST for three real hours: local 00:00–01:00, 01:00–02:00 BST, 01:00–02:00 GMT.
    const answer = price({
      rates: [{ days: [7], from: '01:00', to: '02:00', priceMinor: 5000 }],
      start: new Date('2030-10-26T23:00:00.000Z'),
      durationMin: 180,
      units: 1,
    });
    expect(answer.segments.map((segment) => [segment.minutes, segment.priceMinor])).toEqual([
      [60, 2000],
      [120, 5000],
    ]);
    expect(answer.amountMinor).toBe(12000);
  });

  it('rounds the whole once, half up', () => {
    expect(price({ baseMinor: 1, durationMin: 30, units: 1 }).amountMinor).toBe(1);
    expect(price({ baseMinor: 1, durationMin: 29, units: 1 }).amountMinor).toBe(0);
  });
});

describe('venueSlotPrice — properties', () => {
  const rateArb = fc
    .record({
      days: fc.uniqueArray(fc.integer({ min: 1, max: 7 }), { minLength: 1, maxLength: 7 }),
      from: fc.integer({ min: 0, max: 23 }),
      hours: fc.integer({ min: 1, max: 6 }),
      priceMinor: fc.integer({ min: 0, max: 1_000_000 }),
    })
    .map(({ days, from, hours, priceMinor }): VenueRate => ({
      days,
      from: `${String(from).padStart(2, '0')}:00`,
      to: from + hours >= 24 ? '24:00' : `${String(from + hours).padStart(2, '0')}:00`,
      priceMinor,
    }));
  const startArb = fc
    .integer({ min: Date.UTC(2030, 0, 1) / 60_000, max: Date.UTC(2031, 0, 1) / 60_000 })
    .map((minute) => new Date(minute * 60_000));

  it('with no rates and no demand is exactly the TASK-241d facility amount', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1_000_000 }),
        fc.integer({ min: 1, max: 30 }),
        fc.integer({ min: 1, max: 600 }),
        startArb,
        (base, units, durationMin, start) => {
          const answer = venueSlotPrice({
            baseMinor: base,
            rates: [],
            timeZone: LONDON,
            start,
            durationMin,
            units,
            demand: null,
          });
          expect(answer.amountMinor).toBe(
            venueFacilityAmount({ unitPriceMinor: base, units, durationMin }),
          );
          expect(answer.multiplierBp).toBe(VENUE_MULTIPLIER_ONE_BP);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('segments sum to the slot and the amount is their integer sum, rounded once', () => {
    fc.assert(
      fc.property(
        rateArb,
        startArb,
        fc.integer({ min: 1, max: 900 }),
        fc.integer({ min: 1, max: 12 }),
        fc.constantFrom(LONDON, 'America/New_York', 'Asia/Tokyo', 'Australia/Lord_Howe'),
        (rate, start, durationMin, units, timeZone) => {
          const answer = venueSlotPrice({
            baseMinor: 1500,
            rates: [rate],
            timeZone,
            start,
            durationMin,
            units,
            demand: null,
          });
          const minutes = answer.segments.reduce((sum, segment) => sum + segment.minutes, 0);
          expect(minutes).toBe(durationMin);
          const exact = answer.segments.reduce(
            (sum, segment) => sum + segment.minutes * segment.priceMinor,
            0,
          );
          expect(answer.amountMinor).toBe(Math.floor((exact * units + 30) / 60));
          expect(Number.isInteger(answer.amountMinor)).toBe(true);
          expect(answer.amountMinor).toBeGreaterThanOrEqual(0);
          for (const segment of answer.segments) {
            expect([1500, rate.priceMinor]).toContain(segment.priceMinor);
          }
        },
      ),
      { numRuns: 150 },
    );
  });

  it('clamps every demand multiplier between the platform floor and max, in whole minor units', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            fromOccupancyPct: fc.integer({ min: 0, max: 100 }),
            multiplierBp: fc.integer({ min: 1, max: 100_000 }),
          }),
          { maxLength: 6 },
        ),
        fc.integer({ min: 0, max: 10_000 }),
        fc.integer({ min: 1, max: 10_000 }),
        fc.integer({ min: 10_000, max: 100_000 }),
        fc.integer({ min: 0, max: 100_000 }),
        (tiers, occupancyBp, floorBp, maxBp, base) => {
          const answer = venueSlotPrice({
            baseMinor: base,
            rates: [],
            timeZone: LONDON,
            start: FRIDAY_19,
            durationMin: 90,
            units: 3,
            demand: { tiers, occupancyBp, floorBp, maxBp },
          });
          expect(answer.multiplierBp).toBeGreaterThanOrEqual(floorBp);
          expect(answer.multiplierBp).toBeLessThanOrEqual(maxBp);
          expect(Number.isInteger(answer.amountMinor)).toBe(true);
          const exact = (base * 3 * 90 * answer.multiplierBp) / (60 * 10_000);
          expect(Math.abs(answer.amountMinor - exact)).toBeLessThanOrEqual(0.5);
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe('demand (TASK-243p)', () => {
  const tiers = [
    { fromOccupancyPct: 50, multiplierBp: 15_000 },
    { fromOccupancyPct: 90, multiplierBp: 30_000 },
  ];

  it('picks the highest tier the occupancy reaches, ×1 below every tier, clamped by config', () => {
    expect(venueDemandMultiplierBp(tiers, 0, 5_000, 20_000)).toBe(10_000);
    expect(venueDemandMultiplierBp(tiers, 4_999, 5_000, 20_000)).toBe(10_000);
    expect(venueDemandMultiplierBp(tiers, 5_000, 5_000, 20_000)).toBe(15_000);
    expect(venueDemandMultiplierBp(tiers, 9_500, 5_000, 20_000)).toBe(20_000);
    expect(
      venueDemandMultiplierBp([{ fromOccupancyPct: 0, multiplierBp: 8_000 }], 0, 9_000, 20_000),
    ).toBe(9_000);
  });

  it('reads occupancy as the held share of the offer’s units, rounded down', () => {
    expect(venueOccupancyBp(0, 4)).toBe(0);
    expect(venueOccupancyBp(2, 4)).toBe(5_000);
    expect(venueOccupancyBp(1, 3)).toBe(3_333);
    expect(venueOccupancyBp(5, 4)).toBe(10_000);
    expect(venueOccupancyBp(1, 0)).toBe(0);
  });

  it('a half-full slot at ×1.5 charges half as much again', () => {
    const answer = price({
      demand: { tiers, occupancyBp: venueOccupancyBp(2, 4), floorBp: 5_000, maxBp: 20_000 },
    });
    expect(answer.multiplierBp).toBe(15_000);
    expect(answer.amountMinor).toBe(12_000);
  });
});

describe('the offer’s pricing write', () => {
  it('takes rates and tiers, and refuses an unknown key', () => {
    expect(
      VenueOfferPricingWriteSchema.safeParse({
        rates: [FRIDAY_EVENING],
        demand: { tiers: [{ fromOccupancyPct: 80, multiplierBp: 12_500 }] },
      }).success,
    ).toBe(true);
    expect(VenueOfferPricingWriteSchema.safeParse({ rates: [], demand: null }).success).toBe(true);
    expect(
      VenueOfferPricingWriteSchema.safeParse({ rates: [], demand: null, extra: 1 }).success,
    ).toBe(false);
    expect(
      VenueOfferPricingWriteSchema.safeParse({
        rates: [{ ...FRIDAY_EVENING, from: '25:00' }],
        demand: null,
      }).success,
    ).toBe(false);
    expect(
      VenueOfferPricingWriteSchema.safeParse({
        rates: [{ ...FRIDAY_EVENING, priceMinor: 12.5 }],
        demand: null,
      }).success,
    ).toBe(false);
  });

  it('names each problem: a backwards window, an overlap on a shared day, a repeated threshold', () => {
    expect(
      venueOfferPricingProblems({
        rates: [
          { days: [1, 2], from: '18:00', to: '17:00', priceMinor: 1 },
          FRIDAY_EVENING,
          { days: [5, 6], from: '21:00', to: '24:00', priceMinor: 1 },
          { days: [6], from: '18:00', to: '22:00', priceMinor: 1 },
        ],
        demand: {
          tiers: [
            { fromOccupancyPct: 50, multiplierBp: 12_000 },
            { fromOccupancyPct: 50, multiplierBp: 13_000 },
          ],
        },
      }).map((problem) => `${problem.path}:${problem.code}`),
    ).toEqual([
      'rates.0.to:window',
      'rates.2.from:overlap',
      'rates.3.from:overlap',
      'demand.tiers.1.fromOccupancyPct:duplicate',
    ]);
    expect(venueOfferPricingProblems({ rates: [FRIDAY_EVENING], demand: null })).toEqual([]);
  });
});
