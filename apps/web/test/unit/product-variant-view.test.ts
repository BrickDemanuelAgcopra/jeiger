/**
 * The product page's variant pickers as data (TASK-294 · `BIZ-12` C): which
 * combination the address chooses, where each option's link goes, which are
 * disabled, and which photo the chosen one shows.
 */

import { describe, expect, it } from 'vitest';
import type { ProductVariant, ProductVariantAxes } from '@jeiger/contracts';

import { productVariantView, variantParamOf, variantPhotoOf } from '@/lib/product-variant-view';

const NAVY_PHOTO = '29429429-4aaa-4aaa-8aaa-29429429a001';
const RED_M_PHOTO = '29429429-4aaa-4aaa-8aaa-29429429a002';

const AXES: ProductVariantAxes = [
  {
    name: 'Color Family',
    options: [
      { value: 'Navy', imageId: NAVY_PHOTO },
      { value: 'Red', imageId: null },
      { value: 'Black', imageId: null },
    ],
  },
  {
    name: 'Size',
    options: [
      { value: 'M', imageId: null },
      { value: 'L', imageId: null },
    ],
  },
];

const variant = (
  id: string,
  options: string[],
  stockStatus: ProductVariant['stockStatus'],
  imageId: string | null = null,
): ProductVariant => ({ id, options, sku: null, priceMinor: 100_000, stockStatus, imageId });

const VARIANTS = [
  variant('navy-m', ['Navy', 'M'], 'out_of_stock'),
  variant('navy-l', ['Navy', 'L'], 'in_stock'),
  variant('red-m', ['Red', 'M'], 'in_stock', RED_M_PHOTO),
  variant('red-l', ['Red', 'L'], 'in_stock'),
  variant('black-m', ['Black', 'M'], 'discontinued'),
  variant('black-l', ['Black', 'L'], 'out_of_stock'),
];

describe('productVariantView', () => {
  it('is null for a product sold in no variants', () => {
    expect(productVariantView(undefined, undefined, undefined)).toBeNull();
    expect(productVariantView([], [], undefined)).toBeNull();
  });

  it('opens on the first combination that can be bought', () => {
    const view = productVariantView(AXES, VARIANTS, undefined);
    expect(view?.selected?.id).toBe('navy-l');
    expect(view?.pickers.map((picker) => picker.axis)).toEqual(['Color Family', 'Size']);
  });

  it('takes the combination the address names, and links each option to where it leads', () => {
    const view = productVariantView(AXES, VARIANTS, 'red-m');
    expect(view?.selected?.id).toBe('red-m');
    const [colours, sizes] = view?.pickers ?? [];
    expect(
      colours?.options.map((option) => [option.value, option.variantId, option.selected]),
    ).toEqual([
      // Navy / M is sold out, so Navy leads to Navy / L.
      ['Navy', 'navy-l', false],
      ['Red', 'red-m', true],
      // No Black can be bought: disabled.
      ['Black', null, false],
    ]);
    expect(sizes?.options.map((option) => option.variantId)).toEqual(['red-m', 'red-l']);
  });

  it('ignores an id that is not this product’s, and says when nothing can be bought', () => {
    expect(productVariantView(AXES, VARIANTS, 'elsewhere')?.selected?.id).toBe('navy-l');
    const soldOut = VARIANTS.map((entry) => ({ ...entry, stockStatus: 'out_of_stock' as const }));
    const view = productVariantView(AXES, soldOut, undefined);
    expect(view?.selected).toBeUndefined();
    expect(
      view?.pickers.flatMap((picker) => picker.options.map((option) => option.variantId)),
    ).toEqual([null, null, null, null, null]);
  });
});

describe('variantPhotoOf and variantParamOf', () => {
  it('shows the combination’s own photo, else its option’s, else none', () => {
    expect(variantPhotoOf(AXES, VARIANTS[2])).toBe(RED_M_PHOTO);
    expect(variantPhotoOf(AXES, VARIANTS[1])).toBe(NAVY_PHOTO);
    expect(variantPhotoOf(AXES, VARIANTS[3])).toBeNull();
    expect(variantPhotoOf(AXES, undefined)).toBeNull();
  });

  it('reads one value from the address', () => {
    expect(variantParamOf(['a', 'b'])).toBe('a');
    expect(variantParamOf('')).toBeUndefined();
    expect(variantParamOf(undefined)).toBeUndefined();
  });
});
