/**
 * The dynamic pricing form's reader (TASK-243p, RST-6, RST-7, MON-3).
 *
 * Ticked days, a window and a printed price become a rate in minor units of the
 * venue's currency; tier percentages become basis points; an empty row is left
 * out, demand unticked is `null`, and a refusal names the box it is about.
 */

import { describe, expect, it } from 'vitest';

import {
  DEMAND_ON,
  parseVenuePricingForm,
  RATE_CONTROL,
  RATE_COUNT,
  TIER_CONTROL,
  TIER_COUNT,
} from '@/lib/venue-pricing-form';

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) data.set(name, value);
  return data;
}

const FRIDAY_EVENING = {
  [RATE_COUNT]: '2',
  [TIER_COUNT]: '2',
  [RATE_CONTROL.day(0, 5)]: 'on',
  [RATE_CONTROL.day(0, 6)]: 'on',
  [RATE_CONTROL.from(0)]: '18:00',
  [RATE_CONTROL.to(0)]: '24:00',
  [RATE_CONTROL.price(0)]: '30.00',
};

describe('parseVenuePricingForm', () => {
  it('reads a Friday-and-Saturday evening rate in minor units, and no demand when unticked', () => {
    expect(parseVenuePricingForm(form(FRIDAY_EVENING), 'GBP')).toEqual({
      ok: true,
      write: {
        rates: [{ days: [5, 6], from: '18:00', to: '24:00', priceMinor: 3000 }],
        demand: null,
      },
    });
  });

  it('reads demand tiers as basis points, leaving empty rows out', () => {
    const read = parseVenuePricingForm(
      form({
        ...FRIDAY_EVENING,
        [DEMAND_ON]: 'on',
        [TIER_CONTROL.from(1)]: '75',
        [TIER_CONTROL.multiplier(1)]: '125',
      }),
      'GBP',
    );
    expect(read).toEqual({
      ok: true,
      write: {
        rates: [{ days: [5, 6], from: '18:00', to: '24:00', priceMinor: 3000 }],
        demand: { tiers: [{ fromOccupancyPct: 75, multiplierBp: 12_500 }] },
      },
    });
  });

  it('names the box: a price it cannot read, a window that ends first, an overlap', () => {
    const read = parseVenuePricingForm(
      form({
        ...FRIDAY_EVENING,
        [RATE_CONTROL.price(0)]: 'thirty',
        [RATE_CONTROL.day(1, 6)]: 'on',
        [RATE_CONTROL.from(1)]: '20:00',
        [RATE_CONTROL.to(1)]: '19:00',
        [RATE_CONTROL.price(1)]: '10.00',
      }),
      'GBP',
    );
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.fieldErrors.map((error) => error.path)).toContain(RATE_CONTROL.price(0));

    const clash = parseVenuePricingForm(
      form({
        ...FRIDAY_EVENING,
        [RATE_CONTROL.day(1, 1)]: 'on',
        [RATE_CONTROL.from(1)]: '20:00',
        [RATE_CONTROL.to(1)]: '19:00',
        [RATE_CONTROL.price(1)]: '10.00',
      }),
      'GBP',
    );
    expect(clash.ok).toBe(false);
    if (clash.ok) return;
    expect(clash.fieldErrors.map((error) => [error.path, error.code])).toEqual([
      [RATE_CONTROL.to(1), 'window'],
    ]);

    const overlap = parseVenuePricingForm(
      form({
        ...FRIDAY_EVENING,
        [RATE_CONTROL.day(1, 6)]: 'on',
        [RATE_CONTROL.from(1)]: '20:00',
        [RATE_CONTROL.to(1)]: '22:00',
        [RATE_CONTROL.price(1)]: '10.00',
      }),
      'GBP',
    );
    expect(overlap.ok).toBe(false);
    if (overlap.ok) return;
    expect(overlap.fieldErrors.map((error) => [error.path, error.code])).toEqual([
      [RATE_CONTROL.from(1), 'overlap'],
    ]);
  });

  it('refuses a price when the venue states no currency', () => {
    const read = parseVenuePricingForm(form(FRIDAY_EVENING), null);
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.fieldErrors[0]).toMatchObject({ path: RATE_CONTROL.price(0), code: 'no_currency' });
  });
});
