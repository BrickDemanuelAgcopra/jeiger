/**
 * `unitPriceMinor` — the unit price rule (TASK-293 · `BIZ-12` B, PDD §8.15 B):
 * integer arithmetic, half up, one unit family per product.
 */

import { describe, expect, it } from 'vitest';

import {
  defaultUnitBase,
  formatUnitPrice,
  ProductUnitPricingSchema,
  ProductWriteSchema,
  unitFamiliesMatch,
  unitPriceMinor,
  type ProductUnitPricing,
} from '../src/index.js';

const pricing = (
  measure: ProductUnitPricing['measure'],
  base: ProductUnitPricing['base'],
): ProductUnitPricing => ({ measure, base });

describe('unitPriceMinor', () => {
  it('sardines: 155 g at ₱37.50 is 2419 minor per 100 g', () => {
    expect(
      unitPriceMinor(3750, pricing({ value: 155, unit: 'g' }, { value: 100, unit: 'g' })),
    ).toBe(2419);
  });

  it('sold by the kilo: a measure and base of 1 kg is the price itself', () => {
    const kilo = pricing({ value: 1, unit: 'kg' }, { value: 1, unit: 'kg' });
    expect(unitPriceMinor(12_000, kilo)).toBe(12_000);
  });

  it('converts within a family: 500 g at ₱60 is ₱120 per kg', () => {
    expect(unitPriceMinor(6000, pricing({ value: 500, unit: 'g' }, { value: 1, unit: 'kg' }))).toBe(
      12_000,
    );
  });

  it('volume: 1.5 l at ₱95 is 633 minor per 100 ml', () => {
    // 9500 × 100 / 1500 = 633.33…
    expect(
      unitPriceMinor(9500, pricing({ value: 1.5, unit: 'l' }, { value: 100, unit: 'ml' })),
    ).toBe(633);
  });

  it('volume across cl and ml: 33 cl at ₱45 is 1364 minor per 100 ml', () => {
    // 4500 × 100 / 330 = 1363.63…
    expect(
      unitPriceMinor(4500, pricing({ value: 33, unit: 'cl' }, { value: 100, unit: 'ml' })),
    ).toBe(1364);
  });

  it('count: a 6 ct pack at ₱99 is 1650 minor per 1 ct', () => {
    expect(unitPriceMinor(9900, pricing({ value: 6, unit: 'ct' }, { value: 1, unit: 'ct' }))).toBe(
      1650,
    );
  });

  it('rounds half up: exactly .5 goes up, just under goes down', () => {
    // 5 × 1 / 2 = 2.5 → 3
    expect(unitPriceMinor(5, pricing({ value: 2, unit: 'ct' }, { value: 1, unit: 'ct' }))).toBe(3);
    // 7 × 1 / 2 = 3.5 → 4
    expect(unitPriceMinor(7, pricing({ value: 2, unit: 'ct' }, { value: 1, unit: 'ct' }))).toBe(4);
    // 1 × 100 / 201 = 0.497… → 0
    expect(unitPriceMinor(1, pricing({ value: 201, unit: 'g' }, { value: 100, unit: 'g' }))).toBe(
      0,
    );
  });

  it('is exact where floats are not (0.3 kg)', () => {
    // 3 × 1 kg ÷ 0.3 kg = 10, on integers (0.3 kg is 300 000 000 thousandths of a mg)
    expect(unitPriceMinor(3, pricing({ value: 0.3, unit: 'kg' }, { value: 1, unit: 'kg' }))).toBe(
      10,
    );
  });

  it('is null without a price', () => {
    expect(
      unitPriceMinor(null, pricing({ value: 155, unit: 'g' }, { value: 100, unit: 'g' })),
    ).toBe(null);
  });

  it('is null across families (g with ml)', () => {
    const mixed = pricing({ value: 155, unit: 'g' }, { value: 100, unit: 'ml' });
    expect(unitFamiliesMatch(mixed)).toBe(false);
    expect(unitPriceMinor(3750, mixed)).toBe(null);
  });
});

describe('ProductUnitPricingSchema', () => {
  it('refuses mixing families at base.unit', () => {
    const parsed = ProductUnitPricingSchema.safeParse({
      measure: { value: 155, unit: 'g' },
      base: { value: 100, unit: 'ml' },
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.path).toEqual(['base', 'unit']);
  });

  it('refuses zero, negative, too many decimals and unknown units', () => {
    const base = { value: 100, unit: 'g' };
    for (const measure of [
      { value: 0, unit: 'g' },
      { value: -1, unit: 'g' },
      { value: 1.2345, unit: 'g' },
      { value: 1, unit: 'oz' },
    ]) {
      expect(ProductUnitPricingSchema.safeParse({ measure, base }).success).toBe(false);
    }
  });

  it('is optional and nullable on a product write', () => {
    expect(ProductWriteSchema.safeParse({}).success).toBe(true);
    expect(ProductWriteSchema.safeParse({ unitPricing: null }).success).toBe(true);
    expect(
      ProductWriteSchema.safeParse({
        unitPricing: { measure: { value: 1, unit: 'kg' }, base: { value: 1, unit: 'kg' } },
      }).success,
    ).toBe(true);
  });
});

describe('defaultUnitBase', () => {
  it('proposes 100 g, 100 ml, 1 ct, and 1 kg / 1 l for kilo and litre measures', () => {
    expect(defaultUnitBase('g')).toEqual({ value: 100, unit: 'g' });
    expect(defaultUnitBase('mg')).toEqual({ value: 100, unit: 'g' });
    expect(defaultUnitBase('kg')).toEqual({ value: 1, unit: 'kg' });
    expect(defaultUnitBase('ml')).toEqual({ value: 100, unit: 'ml' });
    expect(defaultUnitBase('l')).toEqual({ value: 1, unit: 'l' });
    expect(defaultUnitBase('ct')).toEqual({ value: 1, unit: 'ct' });
  });
});

describe('formatUnitPrice', () => {
  it('shows ₱24.19 / 100 g for the sardines', () => {
    expect(
      formatUnitPrice(
        3750,
        'PHP',
        pricing({ value: 155, unit: 'g' }, { value: 100, unit: 'g' }),
        'en-PH',
      ),
    ).toBe('₱24.19 / 100 g');
  });

  it('drops a base value of 1: ₱120.00 / kg', () => {
    expect(
      formatUnitPrice(
        12_000,
        'PHP',
        pricing({ value: 1, unit: 'kg' }, { value: 1, unit: 'kg' }),
        'en-PH',
      ),
    ).toBe('₱120.00 / kg');
  });

  it('is null without a price', () => {
    expect(
      formatUnitPrice(
        null,
        'PHP',
        pricing({ value: 1, unit: 'kg' }, { value: 1, unit: 'kg' }),
        'en-PH',
      ),
    ).toBe(null);
  });
});
