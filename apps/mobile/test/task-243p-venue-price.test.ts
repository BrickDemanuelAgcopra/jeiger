/**
 * TASK-243p (`RST-6`, `RST-7`, `MON-3`): the hold section says the price the API
 * priced for the slot — its runs of minutes, any demand multiplier, and whether
 * it may still change — and computes nothing.
 */

import type { VenueSlotQuote } from '@jeiger/contracts';

import { venueSlotPriceLines } from '@/lib/venue-details';

const money = (minor: number): string => `$${(minor / 100).toFixed(2)}`;

const QUOTE: VenueSlotQuote = {
  amountMinor: 10_000,
  currency: 'USD',
  units: 2,
  durationMin: 120,
  segments: [
    { startsAt: '2030-06-07T22:00:00.000Z', minutes: 60, priceMinor: 2000 },
    { startsAt: '2030-06-07T23:00:00.000Z', minutes: 60, priceMinor: 3000 },
  ],
  multiplierBp: 10_000,
  demand: false,
  locked: false,
};

describe('venueSlotPriceLines', () => {
  it('says the amount and each run of minutes at its price', () => {
    expect(venueSlotPriceLines(QUOTE, money)).toEqual([
      '$100.00 for 2 units × 2 h at this time.',
      '60 min at $20.00 an hour',
      '60 min at $30.00 an hour',
    ]);
  });

  it('says a single price in one line, and that a held price is fixed', () => {
    expect(
      venueSlotPriceLines(
        {
          ...QUOTE,
          amountMinor: 8000,
          segments: [{ startsAt: '2030-06-07T22:00:00.000Z', minutes: 120, priceMinor: 2000 }],
          locked: true,
        },
        money,
      ),
    ).toEqual(['$80.00 for 2 units × 2 h — the price is fixed now that they are held.']);
  });

  it('says the demand multiplier, and that an unheld demand price may change', () => {
    const lines = venueSlotPriceLines(
      {
        ...QUOTE,
        amountMinor: 12_000,
        segments: [{ startsAt: '2030-06-07T22:00:00.000Z', minutes: 120, priceMinor: 2000 }],
        multiplierBp: 15_000,
        demand: true,
      },
      money,
    );
    expect(lines).toContain('× 1.5 for demand: this slot is filling up.');
    expect(lines.at(-1)).toBe(
      'This venue prices by demand, so the price may change until you hold it.',
    );
  });
});
