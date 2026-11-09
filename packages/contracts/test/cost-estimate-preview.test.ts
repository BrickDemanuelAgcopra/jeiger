/**
 * TASK-230 (`CS-3`, PRD §12 q1343): the helpers the web and the phone use to
 * draw the estimate and the table as the organizer types, before Save.
 *
 * - The total is the venue plus each product's price times its quantity plus
 *   the other costs; an override from before still replaces it.
 * - `previewSharePcts` gives each scheme the percentages the engine's
 *   `apportion` saves (largest remainder to the organizer under Equal).
 * - `allocateMinor` runs without `Array#toSorted`, which the phone's Hermes
 *   lacks.
 */

import { describe, expect, it } from 'vitest';

import {
  allocateMinor,
  estimatePartsOf,
  estimateTotalMinor,
  previewSharePcts,
  ThemeQuantitySchema,
  themeQuantitiesOf,
  THEME_QUANTITY_MAX,
  type EstimateLine,
} from '../src/cost-share.js';

const VENUE = '0d6c3c3e-9a7c-4c1b-8f8e-6a1d5b2c3e4f';
const WINE = '1e7d4d4f-0b8d-4d2c-9a9f-7b2e6c3d4f50';
const CAKE = '2f8e5e50-1c9e-4e3d-8b0a-8c3f7d4e5061';

const lines: EstimateLine[] = [
  {
    kind: 'venue',
    refId: VENUE,
    quantity: 2,
    unitMinor: 2_000,
    subtotalMinor: 4_000,
    currency: 'GBP',
    excluded: null,
  },
  {
    kind: 'product',
    refId: WINE,
    quantity: 3,
    unitMinor: 1_250,
    subtotalMinor: 3_750,
    currency: 'GBP',
    excluded: null,
  },
  {
    kind: 'product',
    refId: CAKE,
    quantity: 1,
    unitMinor: null,
    subtotalMinor: null,
    currency: 'GBP',
    excluded: 'unpriced',
  },
];

describe('the estimate’s parts and total', () => {
  it('sums the venue and the priced products, leaving out a line with no subtotal', () => {
    expect(estimatePartsOf(lines)).toEqual({ venueMinor: 4_000, productsMinor: 3_750 });
  });

  it('reads each product’s quantity off its line', () => {
    expect([...themeQuantitiesOf(lines)]).toEqual([
      [WINE, 3],
      [CAKE, 1],
    ]);
  });

  it('adds the other costs, and lets an override replace the whole total', () => {
    expect(estimateTotalMinor(7_750, null)).toBe(7_750);
    expect(estimateTotalMinor(7_750, 1_000)).toBe(8_750);
    expect(estimateTotalMinor(7_750, 0)).toBe(7_750);
    expect(estimateTotalMinor(7_750, 1_000, 5_000)).toBe(5_000);
    expect(estimateTotalMinor(7_750, 1_000, 0)).toBe(0);
  });

  it('holds a quantity to 1..THEME_QUANTITY_MAX', () => {
    for (const [quantity, ok] of [
      [0, false],
      [1, true],
      [THEME_QUANTITY_MAX, true],
      [THEME_QUANTITY_MAX + 1, false],
      [2.5, false],
    ] as const) {
      expect(ThemeQuantitySchema.safeParse({ productId: WINE, quantity }).success).toBe(ok);
    }
  });
});

describe('previewSharePcts', () => {
  it('splits Equal as the engine does, the leftover points to the organizer first', () => {
    expect(previewSharePcts('EQUAL', 2)).toEqual([50, 50]);
    expect(previewSharePcts('EQUAL', 3)).toEqual([34, 33, 33]);
    expect(previewSharePcts('EQUAL', 1)).toEqual([100]);
  });

  it('gives everything to the organizer under Organizer covers all', () => {
    expect(previewSharePcts('ORGANIZER_ALL', 3)).toEqual([100, 0, 0]);
  });

  it('halves 50-50 for exactly two and nothing else', () => {
    expect(previewSharePcts('FIFTY_FIFTY', 2)).toEqual([50, 50]);
    expect(previewSharePcts('FIFTY_FIFTY', 3)).toBeNull();
  });

  it('takes Custom only when it adds to 100 for every row', () => {
    expect(previewSharePcts('CUSTOM', 3, [40, 30, 30])).toEqual([40, 30, 30]);
    expect(previewSharePcts('CUSTOM', 3, [40, 30, 20])).toBeNull();
    expect(previewSharePcts('CUSTOM', 3, [50, 50])).toBeNull();
  });

  it('decides nothing for the RPS Challenge or an empty table', () => {
    expect(previewSharePcts('RPS_CHALLENGE', 2)).toBeNull();
    expect(previewSharePcts('EQUAL', 0)).toBeNull();
  });

  it('splits a total to the cent with the preview’s percentages', () => {
    const pcts = previewSharePcts('EQUAL', 3) ?? [];
    const parts = allocateMinor(8_750, pcts);
    expect(parts).toEqual([2_975, 2_888, 2_887]);
    expect(parts.reduce((sum, part) => sum + part, 0)).toBe(8_750);
  });
});

describe('allocateMinor on a runtime without toSorted (the phone’s Hermes)', () => {
  it('still splits exactly', () => {
    const prototype = Array.prototype as unknown as Record<string, unknown>;
    const saved = prototype['toSorted'];
    delete prototype['toSorted'];
    try {
      expect(allocateMinor(10_000, [34, 33, 33])).toEqual([3_400, 3_300, 3_300]);
      expect(allocateMinor(101, [50, 50])).toEqual([51, 50]);
    } finally {
      prototype['toSorted'] = saved;
    }
  });
});
