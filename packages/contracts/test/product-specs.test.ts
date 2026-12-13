/**
 * `validateSpecValues` — the one rule for a product's specifications
 * (TASK-292 · `BIZ-12` A, PDD §8.15): every input kind, a typed value on a
 * select, and `required` only when publishing.
 */

import { describe, expect, it } from 'vitest';

import {
  cleanSpecValues,
  formatProductSpec,
  ProductSchema,
  ProductSpecValuesSchema,
  ProductTypeSchema,
  ProductWriteSchema,
  specValueLabels,
  validateSpecValues,
  type ProductSpecRuleField,
} from '../src/index.js';

const field = (
  key: string,
  input: ProductSpecRuleField['input'],
  extra: Partial<ProductSpecRuleField> = {},
): ProductSpecRuleField => ({
  key,
  label: key,
  input,
  units: [],
  options: [],
  allowCustom: false,
  required: false,
  ...extra,
});

const VARIETY = field('variety', 'single_select', {
  options: [
    { key: 'sardines', label: 'Sardines' },
    { key: 'tuna', label: 'Tuna' },
  ],
  allowCustom: true,
});
const CLAIMS = field('claims', 'multi_select', {
  options: [
    { key: 'halal', label: 'Halal' },
    { key: 'organic', label: 'Organic' },
  ],
});
const FIELDS: readonly ProductSpecRuleField[] = [
  field('brand', 'text', { required: true }),
  field('pieces', 'number'),
  field('net_weight', 'quantity', { units: ['g', 'kg'], required: true }),
  field('expiry', 'date'),
  VARIETY,
  CLAIMS,
  field('organic', 'boolean'),
];

const codes = (values: Record<string, unknown>, forPublish = false) =>
  validateSpecValues(FIELDS, values as never, { forPublish }).map(
    (problem) => `${problem.path}:${problem.code}`,
  );

describe('validateSpecValues', () => {
  it('accepts a full, well-formed set', () => {
    expect(
      codes(
        {
          brand: '555',
          pieces: 5,
          net_weight: { amount: 155, unit: 'g' },
          expiry: '2027-02-28',
          variety: 'sardines',
          claims: ['halal'],
          organic: false,
        },
        true,
      ),
    ).toEqual([]);
  });

  it('saves a half-filled draft: required is checked only when publishing', () => {
    expect(codes({ pieces: 5 })).toEqual([]);
    expect(codes({ pieces: 5 }, true)).toEqual([
      'specs.brand:spec_required',
      'specs.net_weight:spec_required',
    ]);
  });

  it('treats null, an empty string and an empty list as empty', () => {
    expect(codes({ brand: '  ', net_weight: null, claims: [] }, true)).toEqual([
      'specs.brand:spec_required',
      'specs.net_weight:spec_required',
    ]);
  });

  it('refuses a bad value at its own field path', () => {
    expect(codes({ pieces: '5' })).toEqual(['specs.pieces:spec_invalid']);
    expect(codes({ pieces: Number.POSITIVE_INFINITY })).toEqual(['specs.pieces:spec_invalid']);
    expect(codes({ brand: 'x'.repeat(501) })).toEqual(['specs.brand:spec_invalid']);
    expect(codes({ organic: 'yes' })).toEqual(['specs.organic:spec_invalid']);
  });

  it('checks a quantity’s unit against the field’s and refuses a negative amount', () => {
    expect(codes({ net_weight: { amount: 1, unit: 'kg' } })).toEqual([]);
    expect(codes({ net_weight: { amount: 1, unit: 'ml' } })).toEqual([
      'specs.net_weight:spec_invalid',
    ]);
    expect(codes({ net_weight: { amount: -1, unit: 'g' } })).toEqual([
      'specs.net_weight:spec_invalid',
    ]);
    expect(codes({ net_weight: 155 })).toEqual(['specs.net_weight:spec_invalid']);
  });

  it('takes only a real calendar date', () => {
    expect(codes({ expiry: '2028-02-29' })).toEqual([]);
    expect(codes({ expiry: '2027-02-29' })).toEqual(['specs.expiry:spec_invalid']);
    expect(codes({ expiry: '28/02/2027' })).toEqual(['specs.expiry:spec_invalid']);
  });

  it('takes a typed value on a select only when the field allows it', () => {
    expect(codes({ variety: 'Bangus' })).toEqual([]);
    expect(codes({ claims: ['kosher'] })).toEqual(['specs.claims:spec_invalid']);
    expect(codes({ variety: 'x'.repeat(121) })).toEqual(['specs.variety:spec_invalid']);
  });

  it('refuses a repeated choice and a non-list on a multi-select', () => {
    expect(codes({ claims: ['halal', 'halal'] })).toEqual(['specs.claims:spec_invalid']);
    expect(codes({ claims: 'halal' })).toEqual(['specs.claims:spec_invalid']);
  });

  it('refuses a key the type has no field for, unless it is empty', () => {
    expect(codes({ colour: 'red' })).toEqual(['specs.colour:spec_invalid']);
    expect(codes({ colour: null })).toEqual([]);
  });
});

describe('cleanSpecValues and the read helpers', () => {
  it('drops the empty answers and trims text', () => {
    expect(
      cleanSpecValues({ brand: ' 555 ', pieces: null, claims: [], variety: ' Bangus ' }),
    ).toEqual({ brand: '555', variety: 'Bangus' });
  });

  it('labels a select answer, keeping a typed value as written', () => {
    expect(specValueLabels(VARIETY as never, 'tuna')).toEqual(['Tuna']);
    expect(specValueLabels(VARIETY as never, 'Bangus')).toEqual(['Bangus']);
    expect(specValueLabels(CLAIMS as never, ['halal', 'organic'])).toEqual(['Halal', 'Organic']);
    expect(specValueLabels({ input: 'text', options: [] }, 'x')).toEqual([]);
  });

  it('formats each input for a page', () => {
    const words = { yes: 'Yes', no: 'No' };
    const spec = (input: string, value: unknown, valueLabels: string[] = []) =>
      formatProductSpec({ input, value, valueLabels } as never, 'en-US', words);
    expect(spec('quantity', { amount: 155, unit: 'g' })).toBe('155 g');
    expect(spec('number', 1500)).toBe('1,500');
    expect(spec('boolean', true)).toBe('Yes');
    expect(spec('date', '2027-02-28')).toBe('Feb 28, 2027');
    expect(spec('multi_select', ['halal'], ['Halal', 'Organic'])).toBe('Halal, Organic');
    expect(spec('text', 'Five cans')).toBe('Five cans');
  });
});

describe('the schemas', () => {
  it('lets a write carry a type and its answers, and nothing else new', () => {
    expect(
      ProductWriteSchema.safeParse({
        productTypeId: '00000000-0000-4000-8000-000000000001',
        specs: { brand: '555', net_weight: { amount: 155, unit: 'g' }, claims: null },
      }).success,
    ).toBe(true);
    expect(ProductSpecValuesSchema.safeParse({ 'Not A Key': 'x' }).success).toBe(false);
    expect(
      ProductSpecValuesSchema.safeParse({ weight: { amount: 1, unit: 'g', extra: 1 } }).success,
    ).toBe(false);
  });

  it('keeps a product read without a type valid', () => {
    const shape = ProductSchema.shape;
    expect(shape.productTypeId.safeParse(undefined).success).toBe(true);
    expect(shape.specs.safeParse(undefined).success).toBe(true);
  });

  it('refuses a type whose kind is neither goods nor service', () => {
    expect(
      ProductTypeSchema.shape.kind.safeParse('rental').success ||
        !ProductTypeSchema.shape.kind.safeParse('service').success,
    ).toBe(false);
  });
});
