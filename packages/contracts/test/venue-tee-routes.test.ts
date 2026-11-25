/**
 * TASK-243j (`RST-7`, ADR-181 §3): which tee times a round occupies. An 18-hole
 * round from hole 1 on a course with a turn holds its places at its start and
 * at the back-nine tee time it reaches; every other round holds only its start.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  teeHoldingsAt,
  teeOtherNine,
  teeRouteFit,
  teeTurnTime,
  VenueTeeSheetSchema,
  type VenueTeeRouteHolding,
} from '../src/venue-tee-sheets.js';

const EIGHT = new Date('2027-03-10T08:00:00.000Z');
const TEN_TEN = new Date('2027-03-10T10:10:00.000Z');
const SHEET = {
  playersPerTeeTime: 4,
  minPlayers: 1,
  pairing: 'open' as const,
  intervalMin: 10,
  turnMin: 130,
};

function row(partial: Partial<VenueTeeRouteHolding>): VenueTeeRouteHolding {
  return {
    teeTime: EIGHT,
    nine: 'front',
    turnTime: null,
    places: 1,
    exclusive: false,
    ...partial,
  };
}

describe('teeTurnTime', () => {
  it('is the start plus the turn for 18 holes from hole 1', () => {
    expect(teeTurnTime(SHEET, EIGHT, 18, 'front')).toEqual(TEN_TEN);
  });

  it('rounds up to the sheet’s interval', () => {
    expect(teeTurnTime({ ...SHEET, turnMin: 121 }, EIGHT, 18, 'front')).toEqual(TEN_TEN);
    expect(teeTurnTime({ ...SHEET, intervalMin: 8 }, EIGHT, 18, 'front')).toEqual(
      new Date('2027-03-10T10:16:00.000Z'),
    );
  });

  it('is null for 9 holes, a back-nine start, or no turn', () => {
    expect(teeTurnTime(SHEET, EIGHT, 9, 'front')).toBeNull();
    expect(teeTurnTime(SHEET, EIGHT, 9, 'back')).toBeNull();
    expect(teeTurnTime({ ...SHEET, turnMin: null }, EIGHT, 18, 'front')).toBeNull();
    expect(teeTurnTime({ intervalMin: 10 }, EIGHT, 18, 'front')).toBeNull();
  });

  it('always lands on a tee time of the start’s grid, at or after the turn', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 4, max: 60 }),
        fc.integer({ min: 60, max: 300 }),
        (interval, turn) => {
          const at = teeTurnTime({ intervalMin: interval, turnMin: turn }, EIGHT, 18, 'front');
          const minutes = ((at?.getTime() ?? 0) - EIGHT.getTime()) / 60_000;
          return minutes % interval === 0 && minutes >= turn && minutes < turn + interval;
        },
      ),
    );
  });
});

describe('teeHoldingsAt', () => {
  it('counts a turning round on the back nine at its turn, never on the front', () => {
    const turning = row({ places: 4, turnTime: TEN_TEN });
    expect(teeHoldingsAt([turning], TEN_TEN, 'back')).toEqual([turning]);
    expect(teeHoldingsAt([turning], TEN_TEN, 'front')).toEqual([]);
    expect(teeHoldingsAt([turning], EIGHT, 'front')).toEqual([turning]);
    expect(teeHoldingsAt([turning], EIGHT, 'back')).toEqual([]);
  });
});

describe('teeRouteFit', () => {
  const base = { sheet: SHEET, teeTime: EIGHT, places: 2, exclusive: false } as const;

  it('an 18-hole round checks its turn and answers it', () => {
    expect(teeRouteFit({ ...base, held: [], nine: 'front', holes: 18 })).toEqual({
      ok: true,
      exclusive: false,
      turnTime: TEN_TEN,
    });
    const backFull = row({ teeTime: TEN_TEN, nine: 'back', places: 3 });
    expect(teeRouteFit({ ...base, held: [backFull], nine: 'front', holes: 18 })).toEqual({
      ok: false,
      refusal: 'tee_full',
    });
    // Nine holes from hole 1 never reach it.
    expect(teeRouteFit({ ...base, held: [backFull], nine: 'front', holes: 9 })).toMatchObject({
      ok: true,
      turnTime: null,
    });
  });

  it('a back-nine start counts the rounds turning there', () => {
    const turning = row({ places: 3, turnTime: TEN_TEN });
    expect(
      teeRouteFit({ ...base, teeTime: TEN_TEN, held: [turning], nine: 'back', holes: 9 }),
    ).toEqual({ ok: false, refusal: 'tee_full' });
    expect(
      teeRouteFit({
        ...base,
        teeTime: TEN_TEN,
        held: [turning],
        nine: 'back',
        holes: 9,
        places: 1,
      }),
    ).toEqual({ ok: true, exclusive: false, turnTime: null });
  });

  it('a whole tee time stays whole at the turn', () => {
    const sheet = { ...SHEET, pairing: 'exclusive_option' as const };
    const someone = row({ teeTime: TEN_TEN, nine: 'back', places: 1 });
    expect(
      teeRouteFit({ ...base, sheet, held: [someone], nine: 'front', holes: 18, exclusive: true }),
    ).toEqual({ ok: false, refusal: 'tee_full' });
  });

  it('refuses a route the course does not run', () => {
    expect(teeRouteFit({ ...base, held: [], nine: 'back', holes: 18 })).toEqual({
      ok: false,
      refusal: 'route_not_offered',
    });
    expect(
      teeRouteFit({
        ...base,
        sheet: { ...SHEET, turnMin: null },
        held: [],
        nine: 'back',
        holes: 9,
      }),
    ).toEqual({ ok: false, refusal: 'route_not_offered' });
  });

  it('without a turn it is the TASK-243c rule at the start alone', () => {
    const sheet = { ...SHEET, turnMin: null };
    const elsewhere = row({ teeTime: TEN_TEN, nine: 'back', places: 4 });
    expect(teeRouteFit({ ...base, sheet, held: [elsewhere], nine: 'front', holes: 18 })).toEqual({
      ok: true,
      exclusive: false,
      turnTime: null,
    });
  });
});

describe('VenueTeeSheetSchema turn', () => {
  const sheet = {
    firstTee: '07:00',
    lastTee: '16:00',
    intervalMin: 10,
    days: [1, 2, 3],
    playersPerTeeTime: 4,
    minPlayers: 1,
    pairing: 'open',
    products: [{ holes: 18, pricePerPlayerMinor: null }],
  };

  it('takes a sheet with no turn, a null one, and one in range', () => {
    expect(VenueTeeSheetSchema.safeParse(sheet).success).toBe(true);
    expect(VenueTeeSheetSchema.safeParse({ ...sheet, turnMin: null }).success).toBe(true);
    expect(VenueTeeSheetSchema.safeParse({ ...sheet, turnMin: 130 }).success).toBe(true);
  });

  it('refuses a turn out of range', () => {
    expect(VenueTeeSheetSchema.safeParse({ ...sheet, turnMin: 30 }).success).toBe(false);
    expect(VenueTeeSheetSchema.safeParse({ ...sheet, turnMin: 400 }).success).toBe(false);
  });
});

describe('crossover (TASK-243k)', () => {
  const CROSS = { ...SHEET, crossover: true };
  const base = { sheet: CROSS, teeTime: EIGHT, places: 2, exclusive: false } as const;

  it('turns an 18-hole round from hole 10 onto hole 1, only on a crossover sheet', () => {
    expect(teeTurnTime(CROSS, EIGHT, 18, 'back')).toEqual(TEN_TEN);
    expect(teeTurnTime(SHEET, EIGHT, 18, 'back')).toBeNull();
    expect(teeTurnTime(CROSS, EIGHT, 9, 'back')).toBeNull();
    expect(teeOtherNine('back')).toBe('front');
    expect(teeOtherNine('front')).toBe('back');
  });

  it('holds a crossing round on hole 1 at its turn, never on hole 10', () => {
    const crossing = row({ nine: 'back', places: 4, turnTime: TEN_TEN });
    expect(teeHoldingsAt([crossing], TEN_TEN, 'front')).toEqual([crossing]);
    expect(teeHoldingsAt([crossing], TEN_TEN, 'back')).toEqual([]);
    expect(teeHoldingsAt([crossing], EIGHT, 'back')).toEqual([crossing]);
  });

  it('checks the front nine at the turn of a hole-10 round', () => {
    const frontFull = row({ teeTime: TEN_TEN, nine: 'front', places: 3 });
    expect(teeRouteFit({ ...base, held: [frontFull], nine: 'back', holes: 18 })).toEqual({
      ok: false,
      refusal: 'tee_full',
    });
    expect(teeRouteFit({ ...base, held: [], nine: 'back', holes: 18 })).toEqual({
      ok: true,
      exclusive: false,
      turnTime: TEN_TEN,
    });
  });

  it('the sheet refuses crossover without a turn', () => {
    const sheet = {
      firstTee: '07:00',
      lastTee: '16:00',
      intervalMin: 10,
      days: [1],
      playersPerTeeTime: 4,
      minPlayers: 1,
      pairing: 'open',
      products: [{ holes: 18, pricePerPlayerMinor: null }],
    };
    expect(VenueTeeSheetSchema.safeParse({ ...sheet, crossover: true }).success).toBe(false);
    expect(VenueTeeSheetSchema.safeParse({ ...sheet, crossover: true, turnMin: 130 }).success).toBe(
      true,
    );
  });
});
