import { describe, expect, it } from 'vitest';

import {
  defaultVenueUnitLabel,
  freeVenueUnits,
  pickVenueUnits,
  venueFacilityAmount,
  venuePricedUnits,
  venueFacilityRefundable,
  venueTier,
  venueTierAtLeast,
  venueCellHoldsFor,
  VenueLayoutWriteSchema,
  venueUnitsConflict,
  venueUnitsRequested,
  type VenueCellHold,
  type VenueFieldDef,
  type VenueUnitCells,
} from '../src/index.js';

/*
 * A gym of four cells laid out three ways, the case ADR-180 §1 is written for.
 */
const GYM = 'space-gym';
const FULL: VenueUnitCells = { id: 'full', spaceId: GYM, cells: [1, 2, 3, 4] };
const HALF_A: VenueUnitCells = { id: 'half-a', spaceId: GYM, cells: [1, 2] };
const HALF_B: VenueUnitCells = { id: 'half-b', spaceId: GYM, cells: [3, 4] };
const PICKLE = [1, 2, 3, 4].map((cell) => ({ id: `pb-${cell}`, spaceId: GYM, cells: [cell] }));
const UNITS = [FULL, HALF_A, HALF_B, ...PICKLE];

const at = (hour: number): Date => new Date(Date.UTC(2026, 11, 5, hour));
const slot = (from: number, to: number) => ({ start: at(from), end: at(to) });

describe('venue units over a shared space (TASK-241a/b)', () => {
  it('half A taken leaves pickleball 3–4 and half B free, not full court or pickleball 1–2', () => {
    const holds = venueCellHoldsFor(HALF_A, slot(18, 19));
    const free = freeVenueUnits(UNITS, holds, slot(18, 19)).map((unit) => unit.id);
    expect(free).toEqual(['half-b', 'pb-3', 'pb-4']);
  });

  it('back-to-back slots do not conflict (half-open)', () => {
    const holds = venueCellHoldsFor(FULL, slot(18, 19));
    expect(freeVenueUnits(UNITS, holds, slot(19, 20))).toHaveLength(UNITS.length);
    expect(freeVenueUnits(UNITS, holds, slot(17, 18))).toHaveLength(UNITS.length);
  });

  it('a retired unit is never free', () => {
    const retired = { ...PICKLE[0]!, status: 'retired' as const };
    expect(freeVenueUnits([retired], [], slot(9, 10))).toEqual([]);
  });

  it('units in different spaces never conflict', () => {
    expect(venueUnitsConflict(HALF_A, { id: 'x', spaceId: 'other', cells: [1] })).toBe(false);
    expect(venueUnitsConflict(HALF_A, PICKLE[1]!)).toBe(true);
    expect(venueUnitsConflict(HALF_A, HALF_B)).toBe(false);
  });

  it('auto-picks the smallest units first, so they fit together', () => {
    // Full court first in order would conflict with everything after it; the
    // pick takes the smallest footprints instead.
    const picked = pickVenueUnits(UNITS, [], slot(9, 10), 2)?.map((unit) => unit.id);
    expect(picked).toEqual(['pb-1', 'pb-2']);
    const halves = pickVenueUnits([FULL, HALF_A, HALF_B], [], slot(9, 10), 2)?.map((u) => u.id);
    expect(halves).toEqual(['half-a', 'half-b']);
  });

  it('honours the venue’s choice, and refuses one that is taken or self-overlapping', () => {
    const holds = venueCellHoldsFor(PICKLE[0]!, slot(9, 10));
    expect(
      pickVenueUnits(UNITS, holds, slot(9, 10), 2, ['pb-3', 'pb-4'])?.map((u) => u.id),
    ).toEqual(['pb-3', 'pb-4']);
    expect(pickVenueUnits(UNITS, holds, slot(9, 10), 1, ['pb-1'])).toBeNull();
    expect(pickVenueUnits(UNITS, [], slot(9, 10), 2, ['half-a', 'pb-1'])).toBeNull();
    expect(pickVenueUnits(UNITS, [], slot(9, 10), 2, ['pb-1'])).toBeNull();
  });

  it('answers null when not enough units are free', () => {
    const holds = venueCellHoldsFor(FULL, slot(9, 10));
    expect(pickVenueUnits(UNITS, holds, slot(9, 10), 1)).toBeNull();
  });
});

/*
 * The agreement that matters: `freeVenueUnits` must say exactly what the
 * exclusion constraint on `venue_cell_holds` says — a unit is taken when some
 * hold shares its space and a cell and overlaps the slot. A seeded sweep
 * against that sentence written naively (the convention `venue-booking.test.ts`
 * uses: no fast-check in this package).
 */
function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

describe('freeVenueUnits agrees with the exclusion constraint’s predicate', () => {
  it('over 2,000 random layouts and holds', () => {
    const random = rng(241);
    const int = (n: number) => Math.floor(random() * n);
    for (let run = 0; run < 2_000; run += 1) {
      const spaces = ['s1', 's2', 's3'].slice(0, 1 + int(3));
      const units: VenueUnitCells[] = Array.from({ length: 1 + int(8) }, (_, index) => {
        const cells = [...new Set(Array.from({ length: 1 + int(3) }, () => 1 + int(4)))];
        return { id: `u${index}`, spaceId: spaces[int(spaces.length)]!, cells };
      });
      const holds: VenueCellHold[] = Array.from({ length: int(6) }, () => {
        const start = int(10);
        return {
          spaceId: spaces[int(spaces.length)]!,
          cell: 1 + int(4),
          start: at(start),
          end: at(start + 1 + int(3)),
        };
      });
      const from = int(10);
      const window = slot(from, from + 1 + int(3));

      const naive = units.filter(
        (unit) =>
          !holds.some(
            (hold) =>
              hold.spaceId === unit.spaceId &&
              unit.cells.includes(hold.cell) &&
              hold.start < window.end &&
              hold.end > window.start,
          ),
      );
      expect(freeVenueUnits(units, holds, window)).toEqual(naive);

      // And anything picked is free and pairwise disjoint.
      const count = 1 + int(3);
      const picked = pickVenueUnits(units, holds, window, count);
      if (picked !== null) {
        expect(picked).toHaveLength(count);
        for (const unit of picked) expect(naive).toContain(unit);
        for (const [i, a] of picked.entries()) {
          for (const b of picked.slice(i + 1)) expect(venueUnitsConflict(a, b)).toBe(false);
        }
      }
    }
  });
});

describe('venueUnitsRequested', () => {
  const courts: VenueFieldDef = {
    key: 'courts',
    label: 'Courts needed',
    type: 'number',
    required: true,
    min: 1,
    max: 50,
    unit: 'courts',
  };
  const players: VenueFieldDef = { ...courts, key: 'players', unit: 'players' };

  it('reads the number field whose unit is the type’s unit noun', () => {
    expect(
      venueUnitsRequested(
        { unitNoun: 'court', eventFields: [players, courts] },
        { courts: 3, players: 8 },
      ),
    ).toBe(3);
    expect(venueUnitsRequested({ unitNoun: 'Court', eventFields: [courts] }, { courts: 2 })).toBe(
      2,
    );
  });

  it('is 1 with no such field or no answer', () => {
    expect(venueUnitsRequested({ unitNoun: 'room', eventFields: [courts] }, { courts: 3 })).toBe(1);
    expect(venueUnitsRequested({ unitNoun: 'court', eventFields: [courts] }, {})).toBe(1);
  });

  it('labels units the venue did not lay out', () => {
    expect(defaultVenueUnitLabel('court', 2)).toBe('Court 2');
  });
});

describe('VenueLayoutWriteSchema', () => {
  const type = '00000000-0000-4000-8000-000000000001';
  it('accepts the gym', () => {
    const parsed = VenueLayoutWriteSchema.safeParse({
      spaces: [{ id: null, ref: 'gym', name: 'Main gym', cells: 4 }],
      units: [
        { id: null, venueTypeId: type, spaceRef: 'gym', label: 'Half A', cells: [1, 2] },
        { id: null, venueTypeId: type, spaceRef: 'gym', label: 'Half B', cells: [3, 4] },
      ],
    });
    expect(parsed.success).toBe(true);
  });

  it('names the unit whose cell is outside its space, or whose space is missing', () => {
    const parsed = VenueLayoutWriteSchema.safeParse({
      spaces: [{ id: null, ref: 'gym', name: 'Main gym', cells: 2 }],
      units: [
        { id: null, venueTypeId: type, spaceRef: 'gym', label: 'A', cells: [1, 3] },
        { id: null, venueTypeId: type, spaceRef: 'hall', label: 'B', cells: [1] },
        { id: null, venueTypeId: type, spaceRef: 'gym', label: 'C', cells: [1, 1] },
      ],
    });
    expect(parsed.success).toBe(false);
    const paths = parsed.error?.issues.map((issue) => issue.path.join('.'));
    expect(paths).toEqual(['units.0.cells', 'units.1.spaceRef', 'units.2.cells']);
  });
});

describe('the facility payment (TASK-241d)', () => {
  it('is units × hours × price, rounded half up once', () => {
    expect(venueFacilityAmount({ unitPriceMinor: 2000, units: 2, durationMin: 90 })).toBe(6000);
    expect(venueFacilityAmount({ unitPriceMinor: 1, units: 1, durationMin: 30 })).toBe(1);
    expect(venueFacilityAmount({ unitPriceMinor: 1, units: 1, durationMin: 29 })).toBe(0);
    expect(venueFacilityAmount({ unitPriceMinor: 0, units: 4, durationMin: 120 })).toBe(0);
  });

  it('is a whole number and never below the exact figure less half a unit', () => {
    const random = rng(2411);
    for (let run = 0; run < 1_000; run += 1) {
      const input = {
        unitPriceMinor: Math.floor(random() * 100_000),
        units: 1 + Math.floor(random() * 10),
        durationMin: 1 + Math.floor(random() * 600),
      };
      const amount = venueFacilityAmount(input);
      const exact = (input.unitPriceMinor * input.units * input.durationMin) / 60;
      expect(Number.isInteger(amount)).toBe(true);
      expect(Math.abs(amount - exact)).toBeLessThanOrEqual(0.5);
    }
  });

  it('refunds before the cut-off, never after, and always with none', () => {
    const start = at(18);
    expect(venueFacilityRefundable(null, start, at(17))).toBe(true);
    expect(venueFacilityRefundable(24, start, new Date(start.getTime() - 24 * 3_600_000))).toBe(
      true,
    );
    expect(venueFacilityRefundable(24, start, at(17))).toBe(false);
  });

  it('never refunds an organizer under final, with resale (TASK-279, q1497)', () => {
    const start = at(18);
    const weekBefore = new Date(start.getTime() - 7 * 24 * 3_600_000);
    expect(venueFacilityRefundable(null, start, weekBefore, 'final_resale')).toBe(false);
    expect(venueFacilityRefundable(24, start, weekBefore, 'final_resale')).toBe(false);
    expect(venueFacilityRefundable(24, start, weekBefore, 'cutoff')).toBe(true);
  });
});

describe('verification tiers (TASK-241e)', () => {
  it('derives the tier from the claim and the verifications', () => {
    expect(venueTier({ ownerUserId: null, verifiedAt: null, licenseVerifiedAt: null })).toBe(
      'listed',
    );
    expect(venueTier({ ownerUserId: 'u', verifiedAt: null, licenseVerifiedAt: null })).toBe(
      'claimed',
    );
    expect(venueTier({ ownerUserId: 'u', verifiedAt: new Date(), licenseVerifiedAt: null })).toBe(
      'verified',
    );
    expect(
      venueTier({ ownerUserId: 'u', verifiedAt: new Date(), licenseVerifiedAt: new Date() }),
    ).toBe('licensed');
    expect(venueTierAtLeast('verified', 'claimed')).toBe(true);
    expect(venueTierAtLeast('claimed', 'verified')).toBe(false);
  });
});

const hall = (id: string, cells: number[], type = 'pickleball') => ({
  id,
  venueTypeId: type,
  spaceId: 'hall',
  cells,
  status: 'active',
});

describe('venuePricedUnits (prod walk, 2026-11-22)', () => {
  const layout = [
    hall('p1', [1]),
    hall('p2', [2]),
    hall('p3', [3]),
    hall('p4', [4]),
    hall('halfA', [1, 2]),
    hall('halfB', [3, 4]),
  ];

  it('prices a half court as the two courts it takes', () => {
    expect(venuePricedUnits(['halfA'], layout)).toBe(2);
    expect(venuePricedUnits(['p1'], layout)).toBe(1);
    expect(venuePricedUnits(['p3', 'p4'], layout)).toBe(2);
    expect(venuePricedUnits(['halfA', 'halfB'], layout)).toBe(4);
  });

  it('prices a full court that is the only unit of its type as one', () => {
    const gym = [{ id: 'full', venueTypeId: 'basketball', spaceId: 'gym', cells: [1, 2, 3, 4] }];
    expect(venuePricedUnits(['full'], gym)).toBe(1);
  });

  it('ignores retired units and counts an unknown id as one', () => {
    const withRetired = [...layout, { ...hall('tiny', [1]), status: 'retired' }];
    expect(venuePricedUnits(['halfA'], withRetired)).toBe(2);
    expect(venuePricedUnits(['nope'], layout)).toBe(1);
  });
});
