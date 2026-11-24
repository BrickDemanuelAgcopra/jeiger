/**
 * Golf courses and bowling centers — TASK-243a/b (`RST-6`, `RST-7`; PRD §12
 * q1350, ADR-181): the seeded types, the booking model, and the lane rules
 * (neighbouring units, people per unit, turnaround).
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  contiguousVenueRun,
  pickVenueUnits,
  VENUE_TYPE_SEED,
  VENUE_TYPE_SEED_GOLF_BOWLING,
  VenueFieldListSchema,
  VenueOfferSchema,
  venueBookingModelOf,
  venueCellHoldsFor,
  venueHoldSlot,
  venueUnitsContiguous,
  venueUnitsNeeded,
  venueUnitsRequested,
  type VenueUnitCells,
} from '../src/index.js';

const BANK = 'space-lanes';
/** Eight lanes in physical order, plus a competition pair over lanes 1–2. */
const LANES: VenueUnitCells[] = [1, 2, 3, 4, 5, 6, 7, 8].map((cell) => ({
  id: `lane-${cell}`,
  spaceId: BANK,
  cells: [cell],
}));
const PAIR_12: VenueUnitCells = { id: 'pair-1-2', spaceId: BANK, cells: [1, 2] };

const at = (hour: number, minute = 0): Date => new Date(Date.UTC(2026, 11, 5, hour, minute));
const slot = (from: number, to: number) => ({ start: at(from), end: at(to) });
const ids = (units: readonly VenueUnitCells[] | null): string[] | null =>
  units === null ? null : units.map((unit) => unit.id);
const takeLanes = (cells: readonly number[], hours = slot(18, 20)) =>
  cells.flatMap((cell) => venueCellHoldsFor(LANES[cell - 1] as VenueUnitCells, hours));

describe('neighbouring units (TASK-243b)', () => {
  it('reads lanes 5–7 as contiguous and 5 and 7 as not', () => {
    expect(venueUnitsContiguous([LANES[4], LANES[5], LANES[6]] as VenueUnitCells[])).toBe(true);
    expect(venueUnitsContiguous([LANES[4], LANES[6]] as VenueUnitCells[])).toBe(false);
    expect(venueUnitsContiguous([PAIR_12, LANES[2]] as VenueUnitCells[])).toBe(true);
    // A cell taken twice is not a run.
    expect(venueUnitsContiguous([PAIR_12, LANES[1]] as VenueUnitCells[])).toBe(false);
    expect(venueUnitsContiguous([])).toBe(false);
  });

  it('never splits a group across spaces', () => {
    const other: VenueUnitCells = { id: 'other-1', spaceId: 'space-other', cells: [3] };
    expect(venueUnitsContiguous([LANES[1], other] as VenueUnitCells[])).toBe(false);
  });

  it('takes three side-by-side lanes when lanes 2 and 4 are taken', () => {
    const holds = takeLanes([2, 4]);
    const picked = pickVenueUnits(LANES, holds, slot(18, 20), 3, undefined, {
      adjacency: 'required',
    });
    expect(ids(picked)).toEqual(['lane-5', 'lane-6', 'lane-7']);
  });

  it('refuses when no run is free and adjacency is required', () => {
    const holds = takeLanes([2, 4, 6, 8]);
    expect(
      pickVenueUnits(LANES, holds, slot(18, 20), 2, undefined, { adjacency: 'required' }),
    ).toBeNull();
  });

  it('falls back to any free lanes when adjacency is only preferred', () => {
    const holds = takeLanes([2, 4, 6, 8]);
    const picked = pickVenueUnits(LANES, holds, slot(18, 20), 2, undefined, {
      adjacency: 'preferred',
    });
    expect(ids(picked)).toEqual(['lane-1', 'lane-3']);
  });

  it('a pair over lanes 1–2 does not hide the single lanes 1 and 2', () => {
    const units = [LANES[0], PAIR_12, ...LANES.slice(1)] as VenueUnitCells[];
    const picked = contiguousVenueRun(units, 2);
    expect(ids(picked)).toEqual(['lane-1', 'lane-2']);
  });

  it('refuses a preferred set that is not side by side when adjacency is required', () => {
    expect(
      pickVenueUnits(LANES, [], slot(18, 20), 2, ['lane-1', 'lane-3'], { adjacency: 'required' }),
    ).toBeNull();
    expect(
      ids(
        pickVenueUnits(LANES, [], slot(18, 20), 2, ['lane-3', 'lane-4'], {
          adjacency: 'required',
        }),
      ),
    ).toEqual(['lane-3', 'lane-4']);
  });

  it('leaves the old allocation alone with no adjacency or one unit', () => {
    const holds = takeLanes([1]);
    expect(ids(pickVenueUnits(LANES, holds, slot(18, 20), 2))).toEqual(['lane-2', 'lane-3']);
    expect(
      ids(pickVenueUnits(LANES, holds, slot(18, 20), 1, undefined, { adjacency: 'required' })),
    ).toEqual(['lane-2']);
  });

  it('finds a run exactly when one exists, of the requested size, all free (property)', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.integer({ min: 1, max: 12 }), { maxLength: 12 }),
        fc.integer({ min: 1, max: 6 }),
        (freeCells, count) => {
          const free = freeCells.map((cell) => ({ id: `l${cell}`, spaceId: BANK, cells: [cell] }));
          const run = contiguousVenueRun(free, count);
          const set = new Set(freeCells);
          // Reference: some start s with s … s+count-1 all free.
          let exists = false;
          for (let start = 1; start + count - 1 <= 12; start += 1) {
            let all = true;
            for (let cell = start; cell < start + count; cell += 1) all &&= set.has(cell);
            exists ||= all;
          }
          expect(run !== null).toBe(exists);
          if (run !== null) {
            expect(run).toHaveLength(count);
            expect(venueUnitsContiguous(run)).toBe(true);
            for (const unit of run) expect(set.has(unit.cells[0] as number)).toBe(true);
          }
        },
      ),
      { seed: 243, numRuns: 400 },
    );
  });
});

describe('people per unit and turnaround (TASK-243b)', () => {
  it('needs ⌈8 ÷ 6⌉ = 2 lanes for eight bowlers at six a lane', () => {
    expect(venueUnitsNeeded({ requested: 1, partySize: 8, maxPerUnit: 6 })).toBe(2);
    expect(venueUnitsNeeded({ requested: 3, partySize: 8, maxPerUnit: 6 })).toBe(3);
    expect(venueUnitsNeeded({ requested: 1, partySize: 6, maxPerUnit: 6 })).toBe(1);
    expect(venueUnitsNeeded({ requested: 2, partySize: 40, maxPerUnit: null })).toBe(2);
  });

  it('holds the cells through the turnaround and leaves the slot alone without one', () => {
    const booked = slot(18, 20);
    expect(venueHoldSlot(booked, 0)).toBe(booked);
    expect(venueHoldSlot(booked, 15)).toEqual({ start: at(18), end: at(20, 15) });
  });

  it('a 20:00 start conflicts with an 18:00–20:00 booking held with 15 minutes of turnaround', () => {
    const held = venueCellHoldsFor(LANES[0] as VenueUnitCells, venueHoldSlot(slot(18, 20), 15));
    const free = pickVenueUnits([LANES[0] as VenueUnitCells], held, slot(20, 22), 1);
    expect(free).toBeNull();
    const without = venueCellHoldsFor(LANES[0] as VenueUnitCells, slot(18, 20));
    expect(ids(pickVenueUnits([LANES[0] as VenueUnitCells], without, slot(20, 22), 1))).toEqual([
      'lane-1',
    ]);
  });

  it('accepts the lane rules on an offer and refuses them out of range', () => {
    const base = { venueTypeId: '00000000-0000-4000-8000-000000000001', units: 8, details: {} };
    expect(
      VenueOfferSchema.safeParse({
        ...base,
        turnaroundMinutes: 15,
        maxPerUnit: 6,
        adjacency: 'required',
      }).success,
    ).toBe(true);
    expect(VenueOfferSchema.safeParse({ ...base, turnaroundMinutes: 241 }).success).toBe(false);
    expect(VenueOfferSchema.safeParse({ ...base, maxPerUnit: 0 }).success).toBe(false);
    expect(VenueOfferSchema.safeParse({ ...base, adjacency: 'mostly' }).success).toBe(false);
  });
});

describe('golf course and bowling center types (TASK-243a)', () => {
  it.each(VENUE_TYPE_SEED_GOLF_BOWLING.map((seed) => [seed.key, seed] as const))(
    '%s has valid field lists',
    (_, seed) => {
      expect(VenueFieldListSchema.safeParse(seed.facilityFields).success).toBe(true);
      expect(VenueFieldListSchema.safeParse(seed.eventFields).success).toBe(true);
      expect(seed.eventFields.some((field) => field.required)).toBe(true);
      expect(seed.categorySlugs.length).toBeGreaterThan(0);
    },
  );

  it('is a list of its own, so the TASK-240 migration never inserts them', () => {
    const launch = new Set(VENUE_TYPE_SEED.map((seed) => seed.key));
    for (const seed of VENUE_TYPE_SEED_GOLF_BOWLING) expect(launch.has(seed.key)).toBe(false);
  });

  it('sells golf by place and bowling by lane', () => {
    const [golf, bowling] = VENUE_TYPE_SEED_GOLF_BOWLING;
    expect(golf?.key).toBe('golf-course');
    expect(golf === undefined ? null : venueBookingModelOf(golf)).toBe('places');
    expect(bowling?.key).toBe('bowling-center');
    expect(bowling === undefined ? null : venueBookingModelOf(bowling)).toBe('exclusive');
    expect(venueBookingModelOf({})).toBe('exclusive');
  });

  it('reads "Lanes needed" as the bowling set-up’s unit count', () => {
    const bowling = VENUE_TYPE_SEED_GOLF_BOWLING[1];
    if (bowling === undefined) throw new Error('no bowling seed');
    expect(venueUnitsRequested(bowling, { bowlers: 8, lanes: 2 })).toBe(2);
    expect(venueUnitsRequested(bowling, { bowlers: 8 })).toBe(1);
  });
});
