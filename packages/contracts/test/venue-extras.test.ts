/**
 * Priced extras — TASK-243d (`RST-6`, `RST-7`; ADR-181 §5): the stock an ask
 * takes, and the peak concurrent use over a slot that decides whether it fits.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  VenueExtraAsksSchema,
  VenueExtrasWriteSchema,
  venueExtraFree,
  venueExtraItems,
  venueExtraPeakUse,
  type VenueExtraUse,
} from '../src/index.js';

const T0 = Date.UTC(2027, 5, 1, 8);
const at = (minutes: number): Date => new Date(T0 + minutes * 60_000);
const use = (from: number, to: number, items: number): VenueExtraUse => ({
  start: at(from),
  end: at(to),
  items,
});

describe('the stock an ask takes', () => {
  it('counts items, or ⌈people ÷ seats⌉ for an extra charged per person', () => {
    expect(venueExtraItems({ charge: 'per_item', personsPerItem: null }, 2)).toBe(2);
    expect(venueExtraItems({ charge: 'per_person', personsPerItem: 2 }, 2)).toBe(1);
    expect(venueExtraItems({ charge: 'per_person', personsPerItem: 2 }, 3)).toBe(2);
  });
});

describe('peak concurrent use over a slot', () => {
  it('a cart taken for 08:00–12:00 is not free at 08:10', () => {
    expect(venueExtraFree(2, [use(0, 240, 2)], { start: at(10), end: at(250) })).toBe(0);
  });

  it('two bookings that never meet do not add up, and touching spans do not meet', () => {
    const uses = [use(0, 240, 2), use(240, 480, 2)];
    expect(venueExtraPeakUse(uses, { start: at(0), end: at(480) })).toBe(2);
    expect(venueExtraFree(3, uses, { start: at(0), end: at(480) })).toBe(1);
  });

  it('an uncounted stock is always free', () => {
    expect(venueExtraFree(null, [use(0, 60, 50)], { start: at(0), end: at(60) })).toBeNull();
  });

  it('equals a minute-by-minute count (property, seed 2434)', () => {
    const arbitraryUse = fc
      .tuple(fc.integer({ min: 0, max: 600 }), fc.integer({ min: 1, max: 300 }), fc.nat(5))
      .map(([from, length, items]) => use(from, from + length, items));
    fc.assert(
      fc.property(
        fc.array(arbitraryUse, { maxLength: 8 }),
        fc.integer({ min: 0, max: 600 }),
        fc.integer({ min: 1, max: 300 }),
        (uses, from, length) => {
          const window = { start: at(from), end: at(from + length) };
          let naive = 0;
          for (let minute = from; minute < from + length; minute += 1) {
            const instant = at(minute).getTime();
            const inUse = uses
              .filter((one) => one.start.getTime() <= instant && one.end.getTime() > instant)
              .reduce((sum, one) => sum + one.items, 0);
            naive = Math.max(naive, inUse);
          }
          expect(venueExtraPeakUse(uses, window)).toBe(naive);
        },
      ),
      { seed: 2434, numRuns: 300 },
    );
  });
});

describe('the schemas', () => {
  it('asks how many people an item serves exactly when charged per person', () => {
    const extra = {
      name: 'Golf cart',
      charge: 'per_person',
      priceMinor: 40_000,
      personsPerItem: null,
      stock: 2,
      active: true,
    };
    expect(VenueExtrasWriteSchema.safeParse({ extras: [extra] }).success).toBe(false);
    expect(
      VenueExtrasWriteSchema.safeParse({ extras: [{ ...extra, personsPerItem: 2 }] }).success,
    ).toBe(true);
    expect(
      VenueExtrasWriteSchema.safeParse({
        extras: [{ ...extra, charge: 'per_item', personsPerItem: 2 }],
      }).success,
    ).toBe(false);
  });

  it('refuses one extra asked for twice', () => {
    const id = '55555555-0000-4000-8000-000000000001';
    expect(
      VenueExtraAsksSchema.safeParse([
        { extraId: id, quantity: 1 },
        { extraId: id, quantity: 2 },
      ]).success,
    ).toBe(false);
  });
});
