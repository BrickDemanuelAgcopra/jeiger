/**
 * The Guest Manager's rules (P97a · `RST-2`; feature map §22 row 3; ADR-130):
 * the table machine swept over every pair, the seating and assignment fits
 * against naive references, and what an open seating holds (PRD §12 q535).
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  RestaurantTableWriteSchema,
  SeatRequestSchema,
  TABLE_HOST_ACTIONS,
  TABLE_HOST_ACTION_FROM,
  TABLE_HOST_ACTION_STATUS,
  TABLE_STATUSES,
  TableAssignmentWriteSchema,
  canTransitionTable,
  openSeatingHoldings,
  peakOccupancy,
  seatingAreaOf,
  seatingExpectedEnd,
  seatingFit,
  tableAssignmentFit,
  tableBookingsAt,
  tableFitsPlan,
  tableHostActionAllowed,
  type OpenSeating,
  type TableCommitment,
  type TableFacts,
  type TableStatus,
} from '../src/index.js';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const C = '00000000-0000-4000-8000-00000000000c';
const MIN = 60_000;
const T0 = new Date('2026-10-01T18:00:00.000Z');

function at(minutes: number): Date {
  return new Date(T0.getTime() + minutes * MIN);
}

function table(id: string, overrides: Partial<TableFacts> = {}): TableFacts {
  return { id, minCovers: 1, maxCovers: 4, status: 'available', archived: false, ...overrides };
}

describe('the table machine', () => {
  const allowed: Record<TableStatus, TableStatus[]> = {
    available: ['seated', 'blocked'],
    seated: ['cleaning', 'available'],
    cleaning: ['available'],
    blocked: ['available'],
  };

  it.each(TABLE_STATUSES.flatMap((from) => TABLE_STATUSES.map((to) => [from, to] as const)))(
    '%s → %s is decided by the table',
    (from, to) => {
      expect(canTransitionTable(from, to)).toBe(allowed[from].includes(to));
    },
  );

  it('never lets a table go from blocked or cleaning straight to seated', () => {
    expect(canTransitionTable('blocked', 'seated')).toBe(false);
    expect(canTransitionTable('cleaning', 'seated')).toBe(false);
  });

  it.each(TABLE_STATUSES.flatMap((status) => TABLE_HOST_ACTIONS.map((a) => [status, a] as const)))(
    'host action from %s: %s is allowed only from its own status',
    (status, action) => {
      const expected =
        TABLE_HOST_ACTION_FROM[action] === status &&
        allowed[status].includes(TABLE_HOST_ACTION_STATUS[action]);
      expect(tableHostActionAllowed(status, action)).toBe(expected);
    },
  );

  it('keeps each host action reachable from exactly one status', () => {
    for (const action of TABLE_HOST_ACTIONS) {
      const from = TABLE_STATUSES.filter((status) => tableHostActionAllowed(status, action));
      expect(from, action).toEqual([TABLE_HOST_ACTION_FROM[action]]);
    }
  });
});

describe('the write shapes', () => {
  const base = {
    floorPlanId: A,
    label: 'T1',
    maxCovers: 4,
    shape: 'round',
    x: 0,
    y: 0,
    width: 10,
    height: 10,
  };

  it('fills the defaults and refuses a table whose fewest exceed its most', () => {
    expect(RestaurantTableWriteSchema.parse(base)).toMatchObject({
      minCovers: 1,
      rotation: 0,
      areaId: null,
      sectionId: null,
    });
    const refused = RestaurantTableWriteSchema.safeParse({ ...base, minCovers: 6 });
    expect(refused.success).toBe(false);
    expect(refused.error?.issues[0]?.path).toEqual(['maxCovers']);
  });

  it('refuses a field it does not take', () => {
    expect(RestaurantTableWriteSchema.safeParse({ ...base, status: 'seated' }).success).toBe(false);
  });

  it('refuses a seating that names one table twice', () => {
    const body = { tableIds: [A, A], party: { kind: 'walk_in', partySize: 2 } };
    expect(SeatRequestSchema.safeParse(body).success).toBe(false);
  });

  it('takes named tables or a floor plan for an assignment, never both or neither', () => {
    const subject = { subjectType: 'reservation', subjectId: A };
    expect(TableAssignmentWriteSchema.safeParse({ ...subject, tableIds: [B] }).success).toBe(true);
    expect(TableAssignmentWriteSchema.safeParse({ ...subject, floorPlanId: C }).success).toBe(true);
    expect(
      TableAssignmentWriteSchema.safeParse({ ...subject, tableIds: [B], floorPlanId: C }).success,
    ).toBe(false);
    expect(TableAssignmentWriteSchema.safeParse(subject).success).toBe(false);
  });

  it('keeps a table inside its floor plan', () => {
    expect(tableFitsPlan({ x: 90, y: 0, width: 10, height: 10 }, { width: 100, height: 50 })).toBe(
      true,
    );
    expect(tableFitsPlan({ x: 91, y: 0, width: 10, height: 10 }, { width: 100, height: 50 })).toBe(
      false,
    );
  });
});

describe('seatingFit', () => {
  it('seats a party at available tables that hold it together', () => {
    const tables = [table(A, { maxCovers: 4 }), table(B, { maxCovers: 2 })];
    expect(seatingFit([A, B], tables, 6)).toEqual({ ok: true });
    expect(seatingFit([A, B], tables, 7)).toEqual({
      ok: false,
      refusal: 'too_large',
      tableIds: [],
    });
  });

  it('names every table that is not available', () => {
    const tables = [table(A, { status: 'seated' }), table(B, { status: 'blocked' }), table(C)];
    expect(seatingFit([A, B, C], tables, 2)).toEqual({
      ok: false,
      refusal: 'table_unavailable',
      tableIds: [A, B],
    });
  });

  it('refuses an unknown or archived table before anything else', () => {
    expect(seatingFit([A, B], [table(A, { archived: true })], 2)).toEqual({
      ok: false,
      refusal: 'table_unavailable',
      tableIds: [A, B],
    });
  });

  it('keeps a single table’s smallest party and drops it for a combination', () => {
    const tables = [table(A, { minCovers: 4, maxCovers: 6 }), table(B, { minCovers: 4 })];
    expect(seatingFit([A], tables, 2)).toEqual({ ok: false, refusal: 'too_small', tableIds: [A] });
    expect(seatingFit([A, B], tables, 2)).toEqual({ ok: true });
  });
});

describe('tableAssignmentFit', () => {
  const window = { start: at(0), end: at(90) };

  it('lets a blocked table be set aside ahead — it may be back in service by then', () => {
    expect(tableAssignmentFit([A], [table(A, { status: 'blocked' })], 2, window, [])).toEqual({
      ok: true,
    });
  });

  it('treats slots as half-open: a table freed at the start is free', () => {
    const taken = [{ tableId: A, start: at(-90), end: at(0) }];
    expect(tableAssignmentFit([A], [table(A)], 2, window, taken)).toEqual({ ok: true });
  });

  it('names the tables that clash', () => {
    const taken = [
      { tableId: A, start: at(60), end: at(150) },
      { tableId: C, start: at(0), end: at(90) },
    ];
    expect(tableAssignmentFit([A, B], [table(A), table(B)], 2, window, taken)).toEqual({
      ok: false,
      refusal: 'overlap',
      tableIds: [A],
    });
  });

  it('agrees with the naive definition of a clash for arbitrary commitments', () => {
    const ids = [A, B, C];
    const commitment = fc
      .record({
        tableId: fc.constantFrom(...ids),
        start: fc.integer({ min: -300, max: 300 }),
        length: fc.integer({ min: 1, max: 240 }),
      })
      .map(({ tableId, start, length }): TableCommitment => ({
        tableId,
        start: at(start),
        end: at(start + length),
      }));
    fc.assert(
      fc.property(
        fc.subarray(ids, { minLength: 1 }),
        fc.array(commitment, { maxLength: 12 }),
        fc.integer({ min: -300, max: 300 }),
        fc.integer({ min: 1, max: 240 }),
        (requested, taken, start, length) => {
          const slot = { start: at(start), end: at(start + length) };
          const tables = ids.map((id) => table(id, { maxCovers: 20 }));
          const fit = tableAssignmentFit(requested, tables, 2, slot, taken);
          // Naive: minute by minute, is any requested table committed in both?
          const clash = new Set<string>();
          for (const c of taken) {
            if (!requested.includes(c.tableId)) continue;
            for (let m = start; m < start + length; m += 1) {
              const instant = at(m).getTime();
              if (instant >= c.start.getTime() && instant < c.end.getTime()) clash.add(c.tableId);
            }
          }
          if (clash.size === 0) expect(fit).toEqual({ ok: true });
          else {
            expect(fit.ok).toBe(false);
            expect(fit.ok ? [] : [...fit.tableIds].toSorted()).toEqual([...clash].toSorted());
          }
        },
      ),
    );
  });
});

/** The earliest start among some slots, or `null` — the naive reference's "which one". */
function earliest(rows: readonly { readonly startsAt: string }[]): number | null {
  return rows.length === 0 ? null : Math.min(...rows.map((row) => Date.parse(row.startsAt)));
}

describe('tableBookingsAt — "reserved" derived for one instant (P97c)', () => {
  const slot = (tableId: string, start: number, length: number) => ({
    id: `${tableId}:${String(start)}`,
    tableId,
    startsAt: at(start).toISOString(),
    endsAt: at(start + length).toISOString(),
  });

  it('is reserved while a slot holds now, and half-open like the fit', () => {
    const slots = [slot(A, 0, 90)];
    expect(tableBookingsAt(A, slots, at(0)).current?.id).toBe(`${A}:0`);
    expect(tableBookingsAt(A, slots, at(89)).current?.id).toBe(`${A}:0`);
    expect(tableBookingsAt(A, slots, at(90))).toEqual({ current: null, next: null });
    expect(tableBookingsAt(A, slots, at(-1))).toEqual({ current: null, next: slots[0] });
  });

  it('reads only its own table, and names the earliest next booking', () => {
    const slots = [slot(B, 10, 60), slot(A, 240, 60), slot(A, 120, 60)];
    expect(tableBookingsAt(A, slots, at(0))).toEqual({ current: null, next: slots[2] });
    expect(tableBookingsAt(C, slots, at(0))).toEqual({ current: null, next: null });
  });

  it('agrees with the naive definition for arbitrary slots', () => {
    const ids = [A, B];
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            tableId: fc.constantFrom(...ids),
            start: fc.integer({ min: -300, max: 300 }),
            length: fc.integer({ min: 1, max: 240 }),
          }),
          { maxLength: 10 },
        ),
        fc.integer({ min: -300, max: 300 }),
        (raw, nowMinutes) => {
          const slots = raw.map((row, index) => ({
            ...slot(row.tableId, row.start, row.length),
            index,
          }));
          const now = at(nowMinutes).getTime();
          const mine = slots.filter((row) => row.tableId === A);
          const holding = mine.filter(
            (row) => Date.parse(row.startsAt) <= now && now < Date.parse(row.endsAt),
          );
          const later = mine.filter((row) => Date.parse(row.startsAt) > now);
          const got = tableBookingsAt(A, slots, at(nowMinutes));
          expect(got.current === null ? null : Date.parse(got.current.startsAt)).toBe(
            earliest(holding),
          );
          expect(got.next === null ? null : Date.parse(got.next.startsAt)).toBe(earliest(later));
        },
      ),
    );
  });
});

describe('what an open seating holds (q535)', () => {
  const durations = [
    { maxParty: 2, minutes: 60 },
    { maxParty: 6, minutes: 90 },
  ];

  it('expects a party to stay its duration, the longest when it is beyond every rule, and says so when there is none', () => {
    expect(seatingExpectedEnd(durations, 2, T0)).toEqual(at(60));
    expect(seatingExpectedEnd(durations, 5, T0)).toEqual(at(90));
    expect(seatingExpectedEnd(durations, 12, T0)).toEqual(at(90));
    expect(seatingExpectedEnd([], 2, T0)).toBeNull();
  });

  it('counts a party in the area its tables share, else in the room', () => {
    expect(seatingAreaOf([A, A])).toBe(A);
    expect(seatingAreaOf([A, B])).toBeNull();
    expect(seatingAreaOf([A, null])).toBeNull();
    expect(seatingAreaOf([])).toBeNull();
  });

  const seating = (overrides: Partial<OpenSeating>): OpenSeating => ({
    partyKind: 'walk_in',
    partySize: 3,
    areaId: A,
    seatedAt: at(0),
    expectedEndAt: at(90),
    ...overrides,
  });

  it('skips a reservation’s seating — the reservation already holds its covers', () => {
    expect(openSeatingHoldings([seating({ partyKind: 'reservation' })], at(10))).toEqual([]);
  });

  it('holds a walk-in and a waitlist party until they are expected to leave', () => {
    const held = openSeatingHoldings(
      [seating({}), seating({ partyKind: 'waitlist', areaId: null, partySize: 2 })],
      at(10),
    );
    expect(held).toEqual([
      { start: at(0), end: at(90), partySize: 3, areaId: A },
      { start: at(0), end: at(90), partySize: 2, areaId: null },
    ]);
  });

  it('keeps a party that overstayed, or has no expected end, in the room now', () => {
    const now = at(200);
    for (const expectedEndAt of [at(90), null]) {
      const [holding] = openSeatingHoldings([seating({ expectedEndAt })], now);
      expect(holding?.end.getTime()).toBe(now.getTime() + MIN);
      expect(
        peakOccupancy(openSeatingHoldings([seating({ expectedEndAt })], now), now, at(290)),
      ).toBe(3);
    }
  });

  it('never ends a holding before it starts, whatever the clock says', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 600 }),
        fc.option(fc.integer({ min: 0, max: 600 }), { nil: null }),
        (nowMinutes, endMinutes) => {
          const [holding] = openSeatingHoldings(
            [seating({ expectedEndAt: endMinutes === null ? null : at(endMinutes) })],
            at(nowMinutes),
          );
          expect(holding).toBeDefined();
          expect(holding!.end.getTime()).toBeGreaterThan(holding!.start.getTime());
          expect(holding!.end.getTime()).toBeGreaterThan(at(nowMinutes).getTime());
        },
      ),
    );
  });
});
