/**
 * Variants — the pure rules of TASK-294 (`BIZ-12` C, PDD §8.15 C): the
 * combinations of at most two axes, what an axis edit does to stored rows, the
 * "from" price, the product's stock from its combinations, a write's
 * combinations checked against its axes, and what a picker may offer.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  fromPriceMinor,
  giftCheckoutPath,
  giftItemName,
  initialVariantSelection,
  MAX_VARIANT_AXES,
  ProductSchema,
  ProductSummarySchema,
  ProductVariantAxesSchema,
  ProductVariantAxisSchema,
  ProductWriteSchema,
  reconcileVariants,
  stockStatusOfVariants,
  validateVariantWrites,
  variantCombinations,
  variantFor,
  variantLabelOf,
  variantOptionSelectable,
  variantSelectable,
  variantSelectionAfter,
  VARIANT_OPTIONS_MAX,
  type StockStatus,
} from '../src/index.js';

const axis = (name: string, values: readonly string[]) => ({
  name,
  options: values.map((value) => ({ value, imageId: null })),
});

const COLOURS = axis('Color Family', ['Navy', 'Red', 'Black']);
const SIZES = axis('Size', ['S', 'M', 'L', 'XL']);

describe('variantCombinations', () => {
  it('gives a dress in 3 colours × 4 sizes its 12 combinations, the first axis slowest', () => {
    const combinations = variantCombinations([COLOURS, SIZES]);
    expect(combinations).toHaveLength(12);
    expect(combinations.slice(0, 5)).toEqual([
      ['Navy', 'S'],
      ['Navy', 'M'],
      ['Navy', 'L'],
      ['Navy', 'XL'],
      ['Red', 'S'],
    ]);
  });

  it('gives one axis its options and no axes nothing', () => {
    expect(variantCombinations([axis('Tire Size', ['205/55 R16', '195/65 R15'])])).toEqual([
      ['205/55 R16'],
      ['195/65 R15'],
    ]);
    expect(variantCombinations([])).toEqual([]);
  });

  it('is the product of the option counts, every tuple distinct (property)', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.uniqueArray(fc.string({ minLength: 1, maxLength: 4 }), { minLength: 1, maxLength: 6 }),
          {
            minLength: 1,
            maxLength: MAX_VARIANT_AXES,
          },
        ),
        (values) => {
          const combinations = variantCombinations(values.map((each, i) => axis(`a${i}`, each)));
          const expected = values.reduce((product, each) => product * each.length, 1);
          expect(combinations).toHaveLength(expected);
          expect(new Set(combinations.map((tuple) => JSON.stringify(tuple))).size).toBe(expected);
        },
      ),
    );
  });

  it('labels a combination "Navy / M"', () => {
    expect(variantLabelOf(['Navy', 'M'])).toBe('Navy / M');
  });
});

describe('the axes schema', () => {
  it('takes two axes and refuses a third, a repeated option and a repeated name', () => {
    expect(ProductVariantAxesSchema.safeParse([COLOURS, SIZES]).success).toBe(true);
    expect(
      ProductVariantAxesSchema.safeParse([COLOURS, SIZES, axis('Fit', ['Slim'])]).success,
    ).toBe(false);
    expect(ProductVariantAxisSchema.safeParse(axis('Size', ['M', 'm'])).success).toBe(false);
    expect(ProductVariantAxesSchema.safeParse([SIZES, axis('size', ['XS'])]).success).toBe(false);
  });

  it('refuses an axis with no options, too many, or words past 40 characters', () => {
    expect(ProductVariantAxisSchema.safeParse(axis('Size', [])).success).toBe(false);
    const many = Array.from({ length: VARIANT_OPTIONS_MAX + 1 }, (_, i) => `O${i}`);
    expect(ProductVariantAxisSchema.safeParse(axis('Size', many)).success).toBe(false);
    expect(ProductVariantAxisSchema.safeParse(axis('x'.repeat(41), ['M'])).success).toBe(false);
    expect(ProductVariantAxisSchema.safeParse(axis('Size', ['x'.repeat(41)])).success).toBe(false);
  });

  it('leaves the cap to the API on a write, so a third axis is its 422', () => {
    expect(
      ProductWriteSchema.safeParse({ variantAxes: [COLOURS, SIZES, axis('Fit', ['Slim'])] })
        .success,
    ).toBe(true);
  });

  it('keeps every new read field optional, so an older reader still parses', () => {
    const summary = {
      id: '29429429-4aaa-4aaa-8aaa-294294294001',
      businessId: '29429429-4aaa-4aaa-8aaa-294294294002',
      businessName: 'Boutique',
      slug: 'dress',
      name: 'Dress',
      priceMinor: 100_000,
      currency: 'PHP',
      imageId: null,
      stockStatus: 'in_stock',
      featured: false,
    };
    expect(ProductSummarySchema.safeParse(summary).success).toBe(true);
    expect(ProductSummarySchema.safeParse({ ...summary, hasVariants: true }).success).toBe(true);
    expect(ProductSchema.shape.variants.safeParse(undefined).success).toBe(true);
  });
});

interface Row {
  id: string;
  options: string[];
  status: 'active' | 'archived';
}

describe('reconcileVariants', () => {
  it('keeps the rows that still exist, archives the rest and adds the new', () => {
    const existing: Row[] = [
      { id: 'navy-m', options: ['Navy', 'M'], status: 'active' },
      { id: 'red-m', options: ['Red', 'M'], status: 'active' },
      { id: 'green-m', options: ['Green', 'M'], status: 'archived' },
    ];
    const result = reconcileVariants(
      [axis('Color Family', ['Navy', 'Green']), axis('Size', ['M', 'L'])],
      existing,
    );
    expect(result.keep.map((row) => row.id)).toEqual(['navy-m', 'green-m']);
    expect(result.archive.map((row) => row.id)).toEqual(['red-m']);
    expect(result.add).toEqual([
      ['Navy', 'L'],
      ['Green', 'L'],
    ]);
  });

  it('archives every active row when the axes go, and never an archived one twice', () => {
    const existing: Row[] = [
      { id: 'a', options: ['S'], status: 'active' },
      { id: 'b', options: ['M'], status: 'archived' },
    ];
    expect(reconcileVariants([], existing)).toEqual({
      keep: [],
      archive: [existing[0]],
      add: [],
    });
  });

  it('covers every combination exactly once (property)', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.constantFrom('S', 'M', 'L', 'XL', 'XXL'), { minLength: 1 }),
        fc.uniqueArray(fc.constantFrom('S', 'M', 'L', 'XL', 'XXL')),
        (wanted, held) => {
          const existing = held.map((value) => ({
            id: value,
            options: [value],
            status: 'active' as const,
          }));
          const { keep, archive, add } = reconcileVariants([axis('Size', wanted)], existing);
          expect(keep.length + add.length).toBe(wanted.length);
          expect(keep.length + archive.length).toBe(held.length);
        },
      ),
    );
  });
});

const of = (...statuses: StockStatus[]) =>
  stockStatusOfVariants(statuses.map((stockStatus) => ({ stockStatus })));

describe('fromPriceMinor and stockStatusOfVariants', () => {
  it('is the lowest active priced combination, null when none is priced', () => {
    expect(
      fromPriceMinor([
        { priceMinor: 120_000 },
        { priceMinor: null },
        { priceMinor: 90_000, status: 'archived' },
        { priceMinor: 100_000, status: 'active' },
      ]),
    ).toBe(100_000);
    expect(fromPriceMinor([{ priceMinor: null }])).toBeNull();
    expect(fromPriceMinor([])).toBeNull();
  });

  it('is never above any active priced combination (property)', () => {
    fc.assert(
      fc.property(fc.array(fc.option(fc.nat(10_000_000), { nil: null })), (prices) => {
        const lowest = fromPriceMinor(prices.map((priceMinor) => ({ priceMinor })));
        for (const price of prices) if (price !== null) expect(lowest).not.toBeNull();
        for (const price of prices)
          if (price !== null) expect(lowest ?? 0).toBeLessThanOrEqual(price);
      }),
    );
  });

  it('makes the product available while one combination is', () => {
    expect(of('out_of_stock', 'in_stock', 'discontinued')).toBe('in_stock');
    expect(of('out_of_stock', 'preorder')).toBe('preorder');
    expect(of('discontinued', 'out_of_stock')).toBe('out_of_stock');
    expect(of('discontinued')).toBe('discontinued');
    expect(of()).toBeNull();
    expect(
      stockStatusOfVariants([
        { stockStatus: 'in_stock', status: 'archived' },
        { stockStatus: 'out_of_stock' },
      ]),
    ).toBe('out_of_stock');
  });
});

describe('validateVariantWrites', () => {
  it('takes the axes’ combinations and names each problem at its row', () => {
    expect(validateVariantWrites([COLOURS, SIZES], [{ options: ['Navy', 'M'] }])).toEqual([]);
    expect(
      validateVariantWrites(
        [COLOURS, SIZES],
        [
          { options: ['Navy', 'M'] },
          { options: ['Navy', 'M'] },
          { options: ['M', 'Navy'] },
          { options: ['Navy'] },
        ],
      ).map((problem) => problem.path),
    ).toEqual(['variants.1.options', 'variants.2.options', 'variants.3.options']);
  });

  it('refuses a priced combination with no axes, and a stock word of the other vocabulary', () => {
    expect(validateVariantWrites([], [{ options: ['M'] }])[0]?.code).toBe('variant_invalid');
    expect(
      validateVariantWrites([SIZES], [{ options: ['M'], stockStatus: 'fully_booked' }], 'goods'),
    ).toHaveLength(1);
  });
});

describe('the picker', () => {
  const variants = [
    { options: ['Navy', 'M'], stockStatus: 'out_of_stock' as const },
    { options: ['Navy', 'L'], stockStatus: 'in_stock' as const },
    { options: ['Red', 'M'], stockStatus: 'in_stock' as const },
    { options: ['Red', 'L'], stockStatus: 'discontinued' as const },
  ];

  it('greys out an option no available combination goes through, given the other axis', () => {
    expect(variantOptionSelectable(variants, ['Navy', null], 1, 'M')).toBe(false);
    expect(variantOptionSelectable(variants, ['Navy', null], 1, 'L')).toBe(true);
    expect(variantOptionSelectable(variants, [null, 'L'], 0, 'Red')).toBe(false);
    expect(variantOptionSelectable(variants, [null, null], 0, 'Red')).toBe(true);
  });

  it('moves a press on a sold-out combination to one that can be bought', () => {
    expect(variantSelectionAfter(variants, ['Red', 'M'], 0, 'Navy')).toEqual(['Navy', 'L']);
    expect(variantSelectionAfter(variants, ['Navy', 'L'], 0, 'Red')).toEqual(['Red', 'M']);
    expect(variantSelectionAfter(variants, ['Red', 'M'], 1, 'M')).toEqual(['Red', 'M']);
    expect(variantSelectionAfter([], ['Red', 'M'], 0, 'Navy')).toEqual(['Red', 'M']);
  });

  it('opens on the first available combination and finds a full selection', () => {
    expect(initialVariantSelection(2, variants)).toEqual(['Navy', 'L']);
    expect(variantFor(variants, ['Red', 'M'])).toBe(variants[2]);
    expect(variantFor(variants, ['Red', null])).toBeUndefined();
    expect(variantSelectable(variants[0]!)).toBe(false);
    expect(initialVariantSelection(1, [])).toEqual([null]);
  });
});

describe('a gift and a wish name the combination (TASK-294)', () => {
  it('names the thing bought with its combination, and alone without one', () => {
    expect(giftItemName({ productName: 'Dress', variantLabel: 'Navy / M' })).toBe(
      'Dress · Navy / M',
    );
    expect(giftItemName({ productName: 'Dress' })).toBe('Dress');
  });

  it('carries the combination in the checkout link, beside a wishlist row', () => {
    expect(giftCheckoutPath('p', { collectionId: 'c', itemId: 'i' }, 'v 1')).toBe(
      '/gifts/new?productId=p&collectionId=c&itemId=i&variantId=v%201',
    );
    expect(giftCheckoutPath('p')).toBe('/gifts/new?productId=p');
  });
});
