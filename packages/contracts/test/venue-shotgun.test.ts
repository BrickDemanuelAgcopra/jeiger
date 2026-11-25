/**
 * Shotgun starts — TASK-243l (`RST-7`; ADR-181 §3, §4): the window a shotgun
 * round closes on the tee sheet, and the quote's starting holes.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  VenueQuoteShotgunSchema,
  VenueQuoteWriteSchema,
  venueShotgunGroups,
} from '../src/venue-quotes.js';
import { teeShotgunWindow, VENUE_TEE_BLOCK_REASONS } from '../src/venue-tee-sheets.js';

const EIGHT = new Date('2027-03-02T08:00:00.000Z');
const MINUTE = 60_000;

describe('teeShotgunWindow', () => {
  it('closes one turn per nine played', () => {
    expect(teeShotgunWindow({ turnMin: 130 }, EIGHT, 18)).toEqual({
      startsAt: EIGHT,
      endsAt: new Date(EIGHT.getTime() + 260 * MINUTE),
    });
    expect(teeShotgunWindow({ turnMin: 130 }, EIGHT, 9)?.endsAt).toEqual(
      new Date(EIGHT.getTime() + 130 * MINUTE),
    );
  });

  it('has no window on a sheet with no turn', () => {
    expect(teeShotgunWindow({ turnMin: null }, EIGHT, 18)).toBeNull();
    expect(teeShotgunWindow({}, EIGHT, 9)).toBeNull();
  });

  it('starts at the outing’s start and ends after it, for any turn', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 60, max: 300 }),
        fc.constantFrom(9 as const, 18 as const),
        (turn, holes) => {
          const window = teeShotgunWindow({ turnMin: turn }, EIGHT, holes);
          expect(window?.startsAt).toEqual(EIGHT);
          expect(window?.endsAt.getTime()).toBe(EIGHT.getTime() + (holes / 9) * turn * MINUTE);
        },
      ),
    );
  });

  it('is a block reason', () => {
    expect(VENUE_TEE_BLOCK_REASONS).toContain('shotgun');
  });
});

describe('VenueQuoteShotgunSchema', () => {
  const starts = [
    { hole: 1, groups: 2 },
    { hole: 10, groups: 1 },
  ];

  it('takes a round and the groups per starting hole', () => {
    expect(VenueQuoteShotgunSchema.parse({ holes: 18, starts })).toEqual({ holes: 18, starts });
    expect(venueShotgunGroups({ starts })).toBe(3);
  });

  it('refuses a hole named twice, a hole past 18, an empty start and another round', () => {
    expect(
      VenueQuoteShotgunSchema.safeParse({ holes: 18, starts: [...starts, { hole: 1, groups: 1 }] })
        .success,
    ).toBe(false);
    expect(
      VenueQuoteShotgunSchema.safeParse({ holes: 18, starts: [{ hole: 19, groups: 1 }] }).success,
    ).toBe(false);
    expect(VenueQuoteShotgunSchema.safeParse({ holes: 18, starts: [] }).success).toBe(false);
    expect(VenueQuoteShotgunSchema.safeParse({ holes: 27, starts }).success).toBe(false);
    expect(
      VenueQuoteShotgunSchema.safeParse({ holes: 18, starts: [{ hole: 1, groups: 0 }] }).success,
    ).toBe(false);
  });

  it('is optional on a quote', () => {
    const quote = {
      lines: [
        { label: 'Green fees', quantity: 40, unitPriceMinor: 100, startsAt: null, endsAt: null },
      ],
      depositMinor: 0,
      depositDueAt: null,
      balanceDueAt: null,
      finalHeadcountAt: null,
      cancellation: [],
      expiresAt: '2027-03-01T00:00:00.000Z',
      note: null,
    };
    expect(VenueQuoteWriteSchema.safeParse(quote).success).toBe(true);
    expect(VenueQuoteWriteSchema.safeParse({ ...quote, shotgun: null }).success).toBe(true);
    expect(
      VenueQuoteWriteSchema.safeParse({ ...quote, shotgun: { holes: 18, starts } }).success,
    ).toBe(true);
  });
});
