import { describe, expect, it } from 'vitest';

import {
  EMPTY_SCHEDULE,
  GAME_SPORTS,
  pickVenueUnits,
  venueCalendarDays,
  venueCalendarSchedule,
  venueHoldSlot,
  venueTypeKeyOfSport,
  VENUE_TYPE_SEED,
  VENUE_TYPE_SEED_GOLF_BOWLING,
  type BusinessSchedule,
  type VenueCalendarInput,
  type VenueCellHold,
  type VenueUnitCells,
} from '../src/index.js';

/*
 * A Manila club (UTC+8, no DST) open Monday 08:00–12:00: four one-hour starts.
 * 2026-12-14 is a Monday; 08:00 there is 00:00Z.
 */
const MONDAY = '2026-12-14';
const SCHEDULE: BusinessSchedule = {
  ...EMPTY_SCHEDULE,
  weekly: { '1': [{ opens: '08:00', closes: '12:00' }] },
};
const COURTS: VenueUnitCells[] = [
  { id: 'c1', spaceId: 's1', cells: [0] },
  { id: 'c2', spaceId: 's1', cells: [1] },
];
const z = (hour: number, minute = 0): Date => new Date(Date.UTC(2026, 11, 14, hour - 8, minute));
const hold = (cell: number, from: Date, to: Date): VenueCellHold => ({
  spaceId: 's1',
  cell,
  start: from,
  end: to,
});

function input(overrides: Partial<VenueCalendarInput> = {}): VenueCalendarInput {
  return {
    schedule: SCHEDULE,
    timezone: 'Asia/Manila',
    from: MONDAY,
    days: 1,
    slotMinutes: 60,
    durationMin: 60,
    turnaroundMinutes: 0,
    adjacency: 'none',
    unitsNeeded: 1,
    units: COURTS,
    holds: [],
    minNoticeHours: null,
    maxAdvanceDays: null,
    now: new Date(Date.UTC(2026, 11, 10)),
    withSlots: true,
    ...overrides,
  };
}

const states = (overrides: Partial<VenueCalendarInput>): string[] =>
  (venueCalendarDays(input(overrides))[0]?.slots ?? []).map((slot) => slot.state);

describe('venueCalendarDays (TASK-280, EVT-25)', () => {
  it('offers each start of the window that the duration still fits', () => {
    const [day] = venueCalendarDays(input());
    expect(day?.state).toBe('open');
    expect(day?.slots?.map((slot) => slot.start)).toEqual([
      z(8).toISOString(),
      z(9).toISOString(),
      z(10).toISOString(),
      z(11).toISOString(),
    ]);
    expect(day?.slots?.[0]?.freeUnitIds).toEqual(['c1', 'c2']);
    expect(states({ durationMin: 120 })).toEqual(['free', 'free', 'free']);
    expect(states({ slotMinutes: 30, durationMin: 90 })).toHaveLength(6);
  });

  it('calls a start taken when too few courts are free, and names the free ones', () => {
    const holds = [hold(0, z(9), z(10))];
    const [day] = venueCalendarDays(input({ holds }));
    expect(day?.slots?.[1]).toMatchObject({ state: 'free', freeUnitIds: ['c2'] });
    expect(states({ holds, unitsNeeded: 2 })).toEqual(['free', 'taken', 'free', 'free']);
  });

  it('reads open, limited and full from the free share of bookable starts', () => {
    const both = (from: Date, to: Date): VenueCellHold[] => [hold(0, from, to), hold(1, from, to)];
    expect(venueCalendarDays(input({ holds: both(z(8), z(10)) }))[0]?.state).toBe('open');
    expect(venueCalendarDays(input({ holds: both(z(8), z(11)) }))[0]).toMatchObject({
      state: 'limited',
      bookableStarts: 4,
      freeStarts: 1,
    });
    expect(venueCalendarDays(input({ holds: both(z(8), z(12)) }))[0]?.state).toBe('full');
  });

  it('is closed on a day with no window and on a blackout date', () => {
    expect(venueCalendarDays(input({ from: '2026-12-13' }))[0]).toMatchObject({
      state: 'closed',
      slots: [],
    });
    const blackout = venueCalendarSchedule(
      { weekly: SCHEDULE.weekly, blackoutDates: [MONDAY] },
      EMPTY_SCHEDULE,
    );
    expect(venueCalendarDays(input({ schedule: blackout }))[0]?.state).toBe('closed');
  });

  it('marks past starts, those inside the notice and those beyond the window unavailable', () => {
    expect(states({ now: z(9, 30) })).toEqual(['unavailable', 'unavailable', 'free', 'free']);
    expect(states({ now: z(7), minNoticeHours: 2 })).toEqual([
      'unavailable',
      'free',
      'free',
      'free',
    ]);
    expect(venueCalendarDays(input({ now: z(13) }))[0]?.state).toBe('unavailable');
    expect(
      venueCalendarDays(input({ now: new Date(Date.UTC(2026, 10, 1)), maxAdvanceDays: 30 }))[0]
        ?.state,
    ).toBe('unavailable');
  });

  it('keeps the turnaround clear after the asked slot, as a hold does', () => {
    // Court 1 is held from 10:00; a 09:00 hour plus 30 minutes of turnaround reaches it.
    const holds = [hold(0, z(10), z(11))];
    const [day] = venueCalendarDays(input({ holds, turnaroundMinutes: 30 }));
    expect(day?.slots?.[1]).toMatchObject({ state: 'free', freeUnitIds: ['c2'] });
    expect(states({ holds, turnaroundMinutes: 30, unitsNeeded: 2 })[1]).toBe('taken');
  });

  it('takes a shared floor into account: a held half court blocks the full court', () => {
    const gym: VenueUnitCells[] = [
      { id: 'full', spaceId: 's1', cells: [0, 1] },
      { id: 'half-a', spaceId: 's1', cells: [0] },
      { id: 'half-b', spaceId: 's1', cells: [1] },
    ];
    const [day] = venueCalendarDays(input({ units: gym, holds: [hold(0, z(8), z(9))] }));
    expect(day?.slots?.[0]?.freeUnitIds).toEqual(['half-b']);
  });

  it('leaves retired units out and lists slots only when asked', () => {
    const units: VenueUnitCells[] = [{ ...COURTS[0]!, status: 'retired' }, COURTS[1]!];
    expect(venueCalendarDays(input({ units }))[0]?.slots?.[0]?.freeUnitIds).toEqual(['c2']);
    const days = venueCalendarDays(input({ days: 7, withSlots: false }));
    expect(days).toHaveLength(7);
    expect(days.every((day) => day.slots === undefined)).toBe(true);
    expect(days.map((day) => day.date)[6]).toBe('2026-12-20');
  });

  it('calls free only what a hold of the same units can take', () => {
    const holds = [hold(0, z(8), z(9, 30)), hold(1, z(10), z(12))];
    for (const unitsNeeded of [1, 2]) {
      for (const turnaroundMinutes of [0, 30]) {
        const slots =
          venueCalendarDays(input({ holds, unitsNeeded, turnaroundMinutes }))[0]?.slots ?? [];
        for (const slot of slots) {
          const cellSlot = venueHoldSlot(
            { start: new Date(slot.start), end: new Date(slot.end) },
            turnaroundMinutes,
          );
          const picked = pickVenueUnits(COURTS, holds, cellSlot, unitsNeeded);
          expect(slot.state === 'free', `${slot.start} ×${unitsNeeded}`).toBe(picked !== null);
        }
      }
    }
  });
});

describe('venueTypeKeyOfSport (TASK-281)', () => {
  it('names only seeded venue types', () => {
    for (const sport of GAME_SPORTS) {
      const key = venueTypeKeyOfSport(sport);
      if (key !== null)
        expect(
          [...VENUE_TYPE_SEED, ...VENUE_TYPE_SEED_GOLF_BOWLING].map((type) => type.key),
          sport,
        ).toContain(key);
    }
    expect(venueTypeKeyOfSport('pickleball')).toBe('pickleball-court');
    expect(venueTypeKeyOfSport('padel')).toBeNull();
    expect(venueTypeKeyOfSport(null)).toBeNull();
  });
});
