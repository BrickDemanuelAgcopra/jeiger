/**
 * The extras form's reader (TASK-243d, RST-6, RST-7).
 *
 * The rows become the list the API takes, prices read in the venue's own
 * currency; an emptied name removes a row; a box that cannot be read is named on
 * that box.
 */

import { VenueExtrasWriteSchema } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { EXTRA_CONTROL, EXTRA_COUNT, parseVenueExtrasForm } from '@/lib/venue-extras-form';

const CART = '55555555-0000-4000-8000-000000000001';

function form(rows: Record<string, string>[]): FormData {
  const data = new FormData();
  data.set(EXTRA_COUNT, String(rows.length));
  rows.forEach((row, index) => {
    for (const [field, value] of Object.entries(row)) {
      const control = EXTRA_CONTROL[field as keyof typeof EXTRA_CONTROL](index);
      data.set(control, value);
    }
  });
  return data;
}

const cart = {
  id: CART,
  name: 'Golf cart',
  charge: 'per_item',
  price: '800.00',
  persons: '',
  stock: '2',
  active: 'on',
};

describe('the extras form (TASK-243d)', () => {
  it('reads the rows into the list the API takes, an empty row left out', () => {
    const read = parseVenueExtrasForm(
      form([
        cart,
        { name: 'Cart seat', charge: 'per_person', price: '400', persons: '2', stock: '' },
        { name: '', charge: 'per_item', price: '', persons: '', stock: '' },
      ]),
      'PHP',
    );
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(VenueExtrasWriteSchema.safeParse(read.write).success).toBe(true);
    expect(read.write.extras).toEqual([
      {
        id: CART,
        name: 'Golf cart',
        charge: 'per_item',
        priceMinor: 80_000,
        personsPerItem: null,
        stock: 2,
        active: true,
      },
      {
        name: 'Cart seat',
        charge: 'per_person',
        priceMinor: 40_000,
        personsPerItem: 2,
        stock: null,
        active: false,
      },
    ]);
  });

  it('names the box it cannot read', () => {
    const price = parseVenueExtrasForm(form([{ ...cart, price: 'eight hundred' }]), 'PHP');
    expect(price.ok ? [] : price.fieldErrors.map((error) => error.path)).toEqual([
      EXTRA_CONTROL.price(0),
    ]);
    const persons = parseVenueExtrasForm(form([{ ...cart, charge: 'per_person' }]), 'PHP');
    expect(persons.ok ? [] : persons.fieldErrors.map((error) => error.path)).toEqual([
      EXTRA_CONTROL.persons(0),
    ]);
    const stock = parseVenueExtrasForm(form([{ ...cart, stock: '5000' }]), 'PHP');
    expect(stock.ok ? [] : stock.fieldErrors.map((error) => error.path)).toEqual([
      EXTRA_CONTROL.stock(0),
    ]);
  });

  it('refuses a price before the venue states a currency', () => {
    const read = parseVenueExtrasForm(form([cart]), null);
    expect(read.ok ? null : read.fieldErrors[0]?.code).toBe('no_currency');
  });
});
