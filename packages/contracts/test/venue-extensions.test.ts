import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  VENUE_EXTENSION_MINUTES_MAX,
  VenueBookingExtendWriteSchema,
  VenueBookingExtensionSchema,
  venueExtendedSlot,
  venueExtensionAmount,
  venueExtensionClashes,
} from '../src/venue-extensions.js';
import { venueFacilityAmount, venueHoldSlot } from '../src/venue-units.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = new Date('2030-06-07T18:00:00.000Z');
const LANES = '22222222-0000-4000-8000-000000000001';

describe('VenueBookingExtendWriteSchema (TASK-243o)', () => {
  it('takes whole minutes in steps of five, up to four hours', () => {
    expect(VenueBookingExtendWriteSchema.parse({ minutes: 30 })).toEqual({ minutes: 30 });
    expect(VenueBookingExtendWriteSchema.safeParse({ minutes: 5 }).success).toBe(true);
    expect(VenueBookingExtendWriteSchema.safeParse({ minutes: 240 }).success).toBe(true);
  });

  it('refuses nothing, a part-minute, an odd step, too much and anything else', () => {
    for (const minutes of [0, 3, 7, 12.5, 245, -30]) {
      expect(VenueBookingExtendWriteSchema.safeParse({ minutes }).success, String(minutes)).toBe(
        false,
      );
    }
    expect(VenueBookingExtendWriteSchema.safeParse({}).success).toBe(false);
    expect(VenueBookingExtendWriteSchema.safeParse({ minutes: 30, unitIds: [] }).success).toBe(
      false,
    );
  });
});

describe('venueExtensionClashes (TASK-243o)', () => {
  const own = [
    { spaceId: LANES, cell: 3 },
    { spaceId: LANES, cell: 4 },
  ];
  // A 2-hour booking 18:00–20:00 with a 15-minute turnaround holds its lanes to 20:15.
  const cellEnd = venueHoldSlot(
    { start: START, end: new Date(START.getTime() + 2 * HOUR) },
    15,
  ).end;

  it('is free when the next booking on the same lanes starts after the new end plus turnaround', () => {
    // +30 min: the lanes are held to 20:45; the next booking starts at 21:00.
    const next = {
      spaceId: LANES,
      cell: 3,
      start: new Date(START.getTime() + 3 * HOUR),
      end: new Date(START.getTime() + 5 * HOUR),
    };
    expect(venueExtensionClashes(own, [next], cellEnd, 30)).toBe(false);
  });

  it('touches but does not clash when the next booking starts exactly at the new held end', () => {
    const next = {
      spaceId: LANES,
      cell: 4,
      start: new Date(cellEnd.getTime() + 30 * MINUTE),
      end: new Date(cellEnd.getTime() + 90 * MINUTE),
    };
    expect(venueExtensionClashes(own, [next], cellEnd, 30)).toBe(false);
    expect(venueExtensionClashes(own, [next], cellEnd, 35)).toBe(true);
  });

  it('clashes when the next booking on one of its lanes starts inside the extra time plus turnaround', () => {
    // The next booking starts at 20:30: inside 20:15–20:45.
    const next = {
      spaceId: LANES,
      cell: 4,
      start: new Date(START.getTime() + 2.5 * HOUR),
      end: new Date(START.getTime() + 4 * HOUR),
    };
    expect(venueExtensionClashes(own, [next], cellEnd, 30)).toBe(true);
  });

  it('ignores another lane, another space and a hold that ended before', () => {
    const elsewhere = [
      { spaceId: LANES, cell: 5, start: cellEnd, end: new Date(cellEnd.getTime() + HOUR) },
      {
        spaceId: '22222222-0000-4000-8000-000000000002',
        cell: 3,
        start: cellEnd,
        end: new Date(cellEnd.getTime() + HOUR),
      },
      { spaceId: LANES, cell: 3, start: START, end: new Date(START.getTime() - MINUTE) },
    ];
    expect(venueExtensionClashes(own, elsewhere, cellEnd, 60)).toBe(false);
  });

  it('is the half-open overlap of the extra interval, for any hold (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -600, max: 600 }),
        fc.integer({ min: 1, max: 600 }),
        fc.integer({ min: 1, max: VENUE_EXTENSION_MINUTES_MAX }),
        fc.constantFrom(3, 4, 5),
        (offset, length, minutes, cell) => {
          const start = new Date(cellEnd.getTime() + offset * MINUTE);
          const hold = {
            spaceId: LANES,
            cell,
            start,
            end: new Date(start.getTime() + length * MINUTE),
          };
          const naive =
            cell !== 5 &&
            offset < minutes && // starts before the new end
            offset + length > 0; // ends after the old end
          expect(venueExtensionClashes(own, [hold], cellEnd, minutes)).toBe(naive);
        },
      ),
      { numRuns: 500 },
    );
  });
});

describe('venueExtendedSlot (TASK-243o)', () => {
  it('keeps the start and moves the end', () => {
    const slot = { start: START, end: new Date(START.getTime() + 2 * HOUR) };
    expect(venueExtendedSlot(slot, 30)).toEqual({
      start: START,
      end: new Date(START.getTime() + 2.5 * HOUR),
    });
  });
});

describe('venueExtensionAmount (TASK-243o)', () => {
  it('owes the extra time at the fixed terms: 2 lanes × 30 min × 20.00 an hour = 20.00', () => {
    expect(
      venueExtensionAmount({ unitPriceMinor: 2000, units: 2, fromMinutes: 120, toMinutes: 150 }),
    ).toBe(2000);
  });

  it('owes nothing for no extra time or a free court', () => {
    expect(
      venueExtensionAmount({ unitPriceMinor: 2000, units: 2, fromMinutes: 120, toMinutes: 120 }),
    ).toBe(0);
    expect(
      venueExtensionAmount({ unitPriceMinor: 0, units: 2, fromMinutes: 120, toMinutes: 150 }),
    ).toBe(0);
  });

  it('extended in steps owes what one booking of the final length would (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 50_000 }),
        fc.integer({ min: 1, max: 8 }),
        fc.integer({ min: 1, max: 600 }),
        fc.array(fc.integer({ min: 1, max: VENUE_EXTENSION_MINUTES_MAX }), { maxLength: 5 }),
        (unitPriceMinor, units, first, steps) => {
          let length = first;
          let owed = venueFacilityAmount({ unitPriceMinor, units, durationMin: first });
          for (const step of steps) {
            owed += venueExtensionAmount({
              unitPriceMinor,
              units,
              fromMinutes: length,
              toMinutes: length + step,
            });
            length += step;
          }
          expect(owed).toBe(venueFacilityAmount({ unitPriceMinor, units, durationMin: length }));
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe('VenueBookingExtensionSchema (TASK-243o)', () => {
  it('reads an extension both sides are shown', () => {
    const view = {
      id: '44444444-0000-4000-8000-000000000001',
      bookingId: '44444444-0000-4000-8000-000000000002',
      minutes: 30,
      previousEnd: '2030-06-07T20:00:00.000Z',
      newEnd: '2030-06-07T20:30:00.000Z',
      by: 'venue',
      payment: 'added',
      amountMinor: 2000,
      currency: 'GBP',
      createdAt: '2030-06-07T19:00:00.000Z',
    };
    expect(VenueBookingExtensionSchema.parse(view)).toEqual(view);
    expect(VenueBookingExtensionSchema.safeParse({ ...view, by: 'player' }).success).toBe(false);
    expect(VenueBookingExtensionSchema.safeParse({ ...view, extra: 1 }).success).toBe(false);
  });
});
