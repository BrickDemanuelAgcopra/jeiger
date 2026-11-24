/**
 * Golf tee sheets — TASK-243c (`RST-7`; PRD §12 q1350, ADR-181 §3): tee times
 * derived from the sheet in the listing's zone, and the one capacity rule the
 * hold, the acceptance and the tee-time list share.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  isTeeTime,
  teeBookingFit,
  teeClockMinutes,
  teeClockOf,
  teeExclusiveOffered,
  teePlacesFree,
  teeProductFor,
  teeTimesOn,
  VenueHoldWriteSchema,
  VenueTeeBlockWriteSchema,
  VenueTeeSheetSchema,
  type VenueTeeHolding,
  type VenueTeeSheet,
} from '../src/index.js';

const LONDON = 'Europe/London';

const SHEET: VenueTeeSheet = {
  firstTee: '07:00',
  lastTee: '08:00',
  intervalMin: 10,
  days: [0, 1, 2, 3, 4, 5, 6],
  playersPerTeeTime: 4,
  minPlayers: 1,
  pairing: 'open',
  products: [
    { holes: 18, pricePerPlayerMinor: 6000 },
    { holes: 9, pricePerPlayerMinor: 3500 },
  ],
};

const clocks = (times: readonly Date[]): string[] =>
  times.map((time) => time.toISOString().slice(11, 16));

describe('tee times derived from the sheet (TASK-243c)', () => {
  it('lays every interval from the first tee to the last, in the listing’s zone', () => {
    // A winter Saturday in London is UTC.
    expect(clocks(teeTimesOn(SHEET, '2026-12-05', LONDON))).toEqual([
      '07:00',
      '07:10',
      '07:20',
      '07:30',
      '07:40',
      '07:50',
      '08:00',
    ]);
    // A summer day is an hour ahead of UTC.
    expect(clocks(teeTimesOn(SHEET, '2026-07-04', LONDON))[0]).toBe('06:00');
  });

  it('runs only on the sheet’s days', () => {
    const weekdays = { ...SHEET, days: [1, 2, 3, 4, 5] };
    expect(teeTimesOn(weekdays, '2026-12-05', LONDON)).toEqual([]); // a Saturday
    expect(teeTimesOn(weekdays, '2026-12-07', LONDON)).toHaveLength(7); // a Monday
  });

  it('leaves out the tee times a block closes, end exclusive', () => {
    const blocks = [{ startsAt: '2026-12-05T07:15:00.000Z', endsAt: '2026-12-05T07:40:00.000Z' }];
    expect(clocks(teeTimesOn(SHEET, '2026-12-05', LONDON, blocks))).toEqual([
      '07:00',
      '07:10',
      '07:40',
      '07:50',
      '08:00',
    ]);
  });

  it('skips the wall times a spring-forward never reaches, rather than moving them', () => {
    const night = { ...SHEET, firstTee: '00:30', lastTee: '02:30', intervalMin: 30 };
    // London, 2027-03-28: 01:00 GMT jumps to 02:00 BST.
    expect(clocks(teeTimesOn(night, '2027-03-28', LONDON))).toEqual(['00:30', '01:00', '01:30']);
  });

  it('knows a tee time when it sees one', () => {
    expect(isTeeTime(SHEET, new Date('2026-12-05T07:20:00.000Z'), LONDON)).toBe(true);
    expect(isTeeTime(SHEET, new Date('2026-12-05T07:25:00.000Z'), LONDON)).toBe(false);
    expect(isTeeTime(SHEET, new Date('2026-12-05T09:00:00.000Z'), LONDON)).toBe(false);
  });

  it('reads and writes the wall clock', () => {
    expect(teeClockMinutes('07:30')).toBe(450);
    expect(teeClockOf(450)).toBe('07:30');
    expect(teeClockOf(teeClockMinutes('23:59'))).toBe('23:59');
  });
});

describe('places at a tee time (TASK-243c acceptance)', () => {
  it('sells an 08:00 of four as two places to one event and two to another, then refuses a third', () => {
    const held: VenueTeeHolding[] = [];
    const first = teeBookingFit({ sheet: SHEET, held, places: 2, exclusive: false });
    expect(first).toEqual({ ok: true, exclusive: false });
    held.push({ places: 2, exclusive: false });

    const second = teeBookingFit({ sheet: SHEET, held, places: 2, exclusive: false });
    expect(second).toEqual({ ok: true, exclusive: false });
    held.push({ places: 2, exclusive: false });

    expect(teeBookingFit({ sheet: SHEET, held, places: 1, exclusive: false })).toEqual({
      ok: false,
      refusal: 'tee_full',
    });
    expect(teePlacesFree(4, held)).toBe(0);
  });

  it('offers a whole tee time only under exclusive_option, and always takes one under exclusive_only', () => {
    expect(teeExclusiveOffered('open')).toBe(false);
    expect(teeExclusiveOffered('exclusive_option')).toBe(true);
    expect(teeBookingFit({ sheet: SHEET, held: [], places: 2, exclusive: true })).toEqual({
      ok: false,
      refusal: 'exclusive_not_offered',
    });

    const option = { ...SHEET, pairing: 'exclusive_option' as const };
    expect(teeBookingFit({ sheet: option, held: [], places: 2, exclusive: true })).toEqual({
      ok: true,
      exclusive: true,
    });
    // A whole tee time needs it empty; once taken, nobody joins it.
    expect(
      teeBookingFit({
        sheet: option,
        held: [{ places: 1, exclusive: false }],
        places: 2,
        exclusive: true,
      }),
    ).toEqual({ ok: false, refusal: 'tee_full' });
    expect(teePlacesFree(4, [{ places: 2, exclusive: true }])).toBe(0);

    const only = { ...SHEET, pairing: 'exclusive_only' as const };
    expect(teeBookingFit({ sheet: only, held: [], places: 2, exclusive: false })).toEqual({
      ok: true,
      exclusive: true,
    });
  });

  it('refuses a group smaller than the smallest booking or larger than a tee time', () => {
    const pairs = { ...SHEET, minPlayers: 2 };
    expect(teeBookingFit({ sheet: pairs, held: [], places: 1, exclusive: false })).toEqual({
      ok: false,
      refusal: 'group_size',
    });
    expect(teeBookingFit({ sheet: pairs, held: [], places: 5, exclusive: false })).toEqual({
      ok: false,
      refusal: 'group_size',
    });
  });

  it('never seats more players than a tee time holds, whatever the order of bookings (property)', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('open', 'exclusive_option', 'exclusive_only'),
        fc.integer({ min: 1, max: 8 }),
        fc.array(fc.record({ places: fc.integer({ min: 1, max: 8 }), exclusive: fc.boolean() }), {
          maxLength: 12,
        }),
        (pairing, per, asks) => {
          const sheet = { ...SHEET, pairing, playersPerTeeTime: per, minPlayers: 1 };
          const held: VenueTeeHolding[] = [];
          for (const ask of asks) {
            const fit = teeBookingFit({ sheet, held, ...ask });
            if (fit.ok) held.push({ places: ask.places, exclusive: fit.exclusive });
          }
          const seated = held.reduce((sum, holding) => sum + holding.places, 0);
          expect(seated).toBeLessThanOrEqual(per);
          // A whole tee time is alone at it.
          if (held.some((holding) => holding.exclusive)) expect(held).toHaveLength(1);
          if (pairing === 'open') expect(held.every((holding) => !holding.exclusive)).toBe(true);
        },
      ),
      { seed: 2433, numRuns: 400 },
    );
  });

  it('prices the round asked for, else the first sold', () => {
    expect(teeProductFor(SHEET.products, 9)?.pricePerPlayerMinor).toBe(3500);
    expect(teeProductFor(SHEET.products, undefined)?.holes).toBe(18);
  });
});

describe('the sheet as written (TASK-243c)', () => {
  it('accepts a sheet and refuses one that cannot be a tee sheet', () => {
    expect(VenueTeeSheetSchema.safeParse(SHEET).success).toBe(true);
    expect(VenueTeeSheetSchema.safeParse({ ...SHEET, lastTee: '06:00' }).success).toBe(false);
    expect(VenueTeeSheetSchema.safeParse({ ...SHEET, minPlayers: 5 }).success).toBe(false);
    expect(VenueTeeSheetSchema.safeParse({ ...SHEET, firstTee: '7:00' }).success).toBe(false);
    expect(VenueTeeSheetSchema.safeParse({ ...SHEET, days: [1, 1] }).success).toBe(false);
    expect(
      VenueTeeSheetSchema.safeParse({
        ...SHEET,
        products: [
          { holes: 18, pricePerPlayerMinor: 1 },
          { holes: 18, pricePerPlayerMinor: 2 },
        ],
      }).success,
    ).toBe(false);
    expect(VenueTeeSheetSchema.safeParse({ ...SHEET, intervalMin: 3 }).success).toBe(false);
  });

  it('takes a block that ends after it starts', () => {
    const block = {
      startsAt: '2026-12-05T07:00:00Z',
      endsAt: '2026-12-05T12:00:00Z',
      reason: 'tournament',
    };
    expect(VenueTeeBlockWriteSchema.safeParse(block).success).toBe(true);
    expect(VenueTeeBlockWriteSchema.safeParse({ ...block, endsAt: block.startsAt }).success).toBe(
      false,
    );
  });

  it('carries places, a whole tee time and the round on a hold', () => {
    expect(VenueHoldWriteSchema.safeParse({ places: 2, exclusive: true, holes: 9 }).success).toBe(
      true,
    );
    expect(VenueHoldWriteSchema.safeParse({ holes: 12 }).success).toBe(false);
  });
});
