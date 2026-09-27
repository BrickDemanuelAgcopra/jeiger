/**
 * `BusinessQaSource` — what Q&A may know about a listing (P83a · `QA-1`).
 *
 * Two things are asserted beyond the mapping: a value the catalogue cannot
 * explain is dropped rather than shown to a model as a raw id, and the
 * grounding carries none of the row's personal fields (phone, email, owner).
 */

import { describe, expect, it } from 'vitest';

import { BusinessQaSource } from '../../../src/modules/business/qa/business-qa.source.js';
import { BUSINESS, OTHER_BUSINESS, businessRow } from './support/fakes.js';

const attribute = (id: string, type: string, options: { id: string; label: string }[] = []) => ({
  id,
  label: `Label ${id}`,
  type,
  options,
});

function source(
  rows: ReturnType<typeof businessRow>[],
  categories: { businessId: string; categoryId: string }[] = [],
  values: { attributeId: string; value: unknown }[] = [],
) {
  const store = {
    findManyWithPins: async (ids: readonly string[]) =>
      new Map(
        rows
          .filter((row) => ids.includes(row.id))
          .map((row) => [row.id, { row, coordinates: null }]),
      ),
    categoriesForMany: async () => categories,
    attributesForMany: async () => values,
  };
  const businesses = {
    configContext: async (locationId: string | null) =>
      locationId === null ? {} : { region: 'GB' },
  };
  const attributes = {
    tree: async () => [
      {
        attributes: [
          attribute('bool', 'boolean'),
          attribute('single', 'single_select', [{ id: 'o1', label: 'Outdoor' }]),
          attribute('multi', 'multi_select', [
            { id: 'm1', label: 'Wifi' },
            { id: 'm2', label: 'Parking' },
          ]),
          attribute('num', 'number'),
          attribute('text', 'text'),
        ],
      },
    ],
  };
  return new BusinessQaSource(store as never, businesses as never, attributes as never);
}

describe('facts', () => {
  it('answers an empty map for no ids without reading anything', async () => {
    expect((await source([]).facts([])).size).toBe(0);
  });

  it('gathers categories per listing, dedupes ids and resolves the region', async () => {
    const facts = await source(
      [
        businessRow({ locationId: 'loc' }),
        businessRow({ id: OTHER_BUSINESS, slug: 'other', status: 'draft' }),
      ],
      [
        { businessId: BUSINESS, categoryId: 'a' },
        { businessId: BUSINESS, categoryId: 'b' },
      ],
    ).facts([BUSINESS, BUSINESS, OTHER_BUSINESS]);

    expect(facts.get(BUSINESS)).toEqual({
      businessId: BUSINESS,
      name: "Joe's Bakery",
      slug: 'joes-bakery',
      published: true,
      categoryIds: ['a', 'b'],
      country: 'GB',
    });
    expect(facts.get(OTHER_BUSINESS)).toMatchObject({
      published: false,
      categoryIds: [],
      country: null,
    });
  });
});

describe('grounding', () => {
  it('answers null for a listing that does not exist', async () => {
    expect(await source([]).grounding(BUSINESS)).toBeNull();
  });

  it('renders attribute answers as words and drops what the catalogue cannot explain', async () => {
    const grounding = await source(
      [businessRow()],
      [],
      [
        { attributeId: 'bool', value: true },
        { attributeId: 'bool', value: false },
        { attributeId: 'bool', value: 'yes' },
        { attributeId: 'single', value: 'o1' },
        { attributeId: 'single', value: 'gone' },
        { attributeId: 'single', value: 7 },
        { attributeId: 'multi', value: ['m1', 'x', 'm2'] },
        { attributeId: 'multi', value: ['x'] },
        { attributeId: 'multi', value: 'm1' },
        { attributeId: 'num', value: 4 },
        { attributeId: 'num', value: Number.NaN },
        { attributeId: 'text', value: '  Dog friendly  ' },
        { attributeId: 'text', value: '   ' },
        { attributeId: 'text', value: 3 },
        { attributeId: 'unknown', value: 'x' },
      ],
    ).grounding(BUSINESS);

    expect(grounding?.attributes).toEqual([
      { label: 'Label bool', value: 'Yes' },
      { label: 'Label bool', value: 'No' },
      { label: 'Label single', value: 'Outdoor' },
      { label: 'Label multi', value: 'Wifi, Parking' },
      { label: 'Label num', value: '4' },
      { label: 'Label text', value: 'Dog friendly' },
    ]);
  });

  it('writes the week’s hours per day, skipping closed days', async () => {
    const grounding = await source([
      businessRow({
        hours: {
          '1': [
            { opens: '09:00', closes: '12:00' },
            { opens: '13:00', closes: '17:00' },
          ],
          '6': [{ opens: '10:00', closes: '14:00' }],
          '0': [],
        } as never,
      }),
    ]).grounding(BUSINESS);

    expect(grounding?.hours).toEqual(['Mon 09:00–12:00, 13:00–17:00', 'Sat 10:00–14:00']);
  });

  it('formats the address on one line, skipping absent parts, and carries no contact field', async () => {
    const withAddress = await source([
      businessRow({
        phone: '+44 7700 900000',
        email: 'owner@example.com',
        address: {
          line1: '1 High St',
          line2: '',
          locality: 'London',
          postalCode: 'N1',
          country: 'GB',
        } as never,
      }),
    ]).grounding(BUSINESS);

    expect(withAddress?.address).toBe('1 High St, London, N1, GB');
    expect(JSON.stringify(withAddress)).not.toContain('owner@example.com');
    expect(JSON.stringify(withAddress)).not.toContain('7700');

    const empty = await source([
      businessRow({ address: { line1: '', country: '' } as never }),
    ]).grounding(BUSINESS);
    expect(empty?.address).toBeNull();

    const none = await source([businessRow()]).grounding(BUSINESS);
    expect(none?.address).toBeNull();
  });
});
