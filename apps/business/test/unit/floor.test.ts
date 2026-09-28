/**
 * The floor console's pure parts (P97c · `RST-2`).
 *
 * 1. **Every control is the service's own table.** Host actions, "may a party
 *    sit here", who in the book and the line may be seated and which bookings
 *    tables may be set aside for are swept against the contracts transition
 *    tables for every status — a hand-written list agrees today and drifts on
 *    the next transition (the P81b rule).
 * 2. **The view is derived for one instant**, from the rows the page read.
 * 3. **The forms produce what the contracts schemas accept**, and a refusal
 *    names the box the host typed in.
 */

import { describe, expect, it } from 'vitest';
import {
  RESERVATION_STATUSES,
  RestaurantTableWriteSchema,
  SeatRequestSchema,
  TABLE_HOST_ACTIONS,
  TABLE_STATUSES,
  TableAssignmentWriteSchema,
  UPCOMING_RESERVATION_STATUSES,
  WAITLIST_STATUSES,
  canTransitionReservation,
  canTransitionTable,
  canTransitionWaitlist,
  tableHostActionAllowed,
  type FloorPlan,
  type RestaurantTable,
  type TableAssignment,
  type TableSeating,
  type TableSection,
} from '@jeiger/contracts';

import {
  WALK_IN,
  activePlans,
  assignableBookings,
  assignableVenueBookings,
  floorTableViews,
  isSeatable,
  keyLabel,
  parseAssignForm,
  parseClearForm,
  parseCourseForm,
  parsePlanForm,
  parseSeatForm,
  parseSectionForm,
  parseTableForm,
  partyValue,
  planFromParam,
  seatableBookings,
  seatableParties,
  seatingAt,
  statusCounts,
  tableHostActionsFor,
  tablesOn,
} from '@/lib/floor';

const PLAN = '11111111-2222-4333-8444-000000000001';
const PATIO = '11111111-2222-4333-8444-000000000002';
const T1 = '11111111-2222-4333-8444-0000000000a1';
const T2 = '11111111-2222-4333-8444-0000000000a2';
const SEATING = '11111111-2222-4333-8444-0000000000b1';
const SECTION = '11111111-2222-4333-8444-0000000000c1';
const BOOKING = '11111111-2222-4333-8444-0000000000d1';
const STAFF = '11111111-2222-4333-8444-0000000000e1';
const NOW = new Date('2026-10-01T19:00:00.000Z');
const MIN = 60_000;

function plan(overrides: Partial<FloorPlan> = {}): FloorPlan {
  return {
    id: PLAN,
    name: 'Main',
    width: 1000,
    height: 600,
    sortOrder: 0,
    archived: false,
    ...overrides,
  };
}

function table(overrides: Partial<RestaurantTable> = {}): RestaurantTable {
  return {
    id: T1,
    floorPlanId: PLAN,
    label: 'T1',
    minCovers: 1,
    maxCovers: 4,
    shape: 'square',
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    rotation: 0,
    areaId: null,
    sectionId: null,
    status: 'available',
    statusChangedAt: NOW.toISOString(),
    seatingId: null,
    archived: false,
    ...overrides,
  };
}

function seating(overrides: Partial<TableSeating> = {}): TableSeating {
  return {
    id: SEATING,
    partyKind: 'walk_in',
    reservationId: null,
    waitlistPartyId: null,
    partySize: 2,
    tableIds: [T1],
    courseStatus: null,
    visitNote: null,
    seatedAt: new Date(NOW.getTime() - 30 * MIN).toISOString(),
    expectedEndAt: null,
    clearedAt: null,
    ...overrides,
  };
}

function assignment(tableId: string, start: number, length: number): TableAssignment {
  return {
    id: `${tableId}:${String(start)}`,
    tableId,
    subjectType: 'reservation',
    subjectId: BOOKING,
    startsAt: new Date(NOW.getTime() + start * MIN).toISOString(),
    endsAt: new Date(NOW.getTime() + (start + length) * MIN).toISOString(),
    partySize: 2,
  };
}

function form(values: Record<string, string | readonly string[]>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) {
    if (typeof value === 'string') data.set(name, value);
    else for (const each of value) data.append(name, each);
  }
  return data;
}

/* --------------------------------------------------- the service's own tables */

describe('what a table offers', () => {
  it.each(TABLE_STATUSES)('from %s, exactly the host actions tableAction accepts', (status) => {
    expect(tableHostActionsFor({ status })).toEqual(
      TABLE_HOST_ACTIONS.filter((action) => tableHostActionAllowed(status, action)),
    );
  });

  it.each(TABLE_STATUSES)('from %s, a party only where the table may become seated', (status) => {
    expect(isSeatable({ status, archived: false })).toBe(canTransitionTable(status, 'seated'));
    expect(isSeatable({ status, archived: true })).toBe(false);
  });

  it('offers mark-clean on a table being cleared and never on a free one', () => {
    expect(tableHostActionsFor({ status: 'cleaning' })).toEqual(['mark_clean']);
    expect(tableHostActionsFor({ status: 'available' })).toEqual(['block']);
    expect(tableHostActionsFor({ status: 'seated' })).toEqual([]);
  });
});

describe('who may be seated or set aside', () => {
  it.each(RESERVATION_STATUSES)(
    'a booking %s is offered to seat iff it may become seated',
    (status) => {
      expect(seatableBookings([{ status }])).toHaveLength(
        canTransitionReservation(status, 'seated') ? 1 : 0,
      );
    },
  );

  it.each(WAITLIST_STATUSES)('a party %s is offered to seat iff it may become seated', (status) => {
    expect(seatableParties([{ status }])).toHaveLength(
      canTransitionWaitlist(status, 'seated') ? 1 : 0,
    );
  });

  it.each(RESERVATION_STATUSES)(
    'a booking %s may have tables set aside iff it is upcoming and not over',
    (status) => {
      const later = new Date(NOW.getTime() + 60 * MIN).toISOString();
      const earlier = new Date(NOW.getTime() - MIN).toISOString();
      const upcoming = (UPCOMING_RESERVATION_STATUSES as readonly string[]).includes(status);
      expect(assignableBookings([{ status, endsAt: later }], NOW)).toHaveLength(upcoming ? 1 : 0);
      expect(assignableBookings([{ status, endsAt: earlier }], NOW)).toHaveLength(0);
    },
  );

  it('sets tables aside only for an accepted venue booking that has not ended', () => {
    const later = new Date(NOW.getTime() + MIN).toISOString();
    expect(assignableVenueBookings([{ status: 'accepted', slotEnd: later }], NOW)).toHaveLength(1);
    expect(assignableVenueBookings([{ status: 'requested', slotEnd: later }], NOW)).toHaveLength(0);
    expect(
      assignableVenueBookings([{ status: 'accepted', slotEnd: NOW.toISOString() }], NOW),
    ).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ the view */

describe('the floor at one instant', () => {
  it('opens the rooms in the business’s order and falls back from a stale id', () => {
    const plans = [
      plan({ id: PATIO, name: 'Patio', sortOrder: 2 }),
      plan(),
      plan({ id: T2, name: 'Old', archived: true }),
    ];
    expect(activePlans(plans).map((room) => room.name)).toEqual(['Main', 'Patio']);
    expect(planFromParam(plans, PATIO)?.id).toBe(PATIO);
    expect(planFromParam(plans, T2)?.id).toBe(PLAN);
    expect(planFromParam(plans, undefined)?.id).toBe(PLAN);
    expect(planFromParam([], undefined)).toBeNull();
  });

  it('lists a room’s tables in service, T2 before T10', () => {
    const tables = [
      table({ id: T1, label: 'T10' }),
      table({ id: T2, label: 'T2' }),
      table({ id: SEATING, label: 'T3', archived: true }),
      table({ id: SECTION, label: 'P1', floorPlanId: PATIO }),
    ];
    expect(tablesOn(tables, PLAN).map((row) => row.label)).toEqual(['T2', 'T10']);
  });

  it('finds the open seating at a seated table and never a cleared one', () => {
    expect(seatingAt(table({ seatingId: SEATING }), [seating()])?.id).toBe(SEATING);
    expect(
      seatingAt(table({ seatingId: SEATING }), [seating({ clearedAt: NOW.toISOString() })]),
    ).toBeNull();
    expect(seatingAt(table(), [seating()])).toBeNull();
  });

  it('draws each table with its section, its seating and what it is set aside for', () => {
    const section: TableSection = {
      id: SECTION,
      name: 'Window',
      colour: '#112233',
      staffUserId: null,
      archived: false,
    };
    const views = floorTableViews(
      {
        tables: [
          table({ status: 'seated', seatingId: SEATING, sectionId: SECTION }),
          table({ id: T2, label: 'T2' }),
        ],
        sections: [section],
        seatings: [seating()],
      },
      PLAN,
      [assignment(T2, -10, 90), assignment(T1, 60, 90)],
      NOW,
    );
    expect(views.map((view) => view.table.label)).toEqual(['T1', 'T2']);
    expect(views[0]?.section?.name).toBe('Window');
    expect(views[0]?.seating?.id).toBe(SEATING);
    expect(views[0]?.bookings.current).toBeNull();
    expect(views[0]?.bookings.next?.tableId).toBe(T1);
    expect(views[1]?.bookings.current?.tableId).toBe(T2);
  });

  it('counts every status, a zero included', () => {
    expect(statusCounts([table(), table({ status: 'seated' }), table()])).toEqual({
      available: 2,
      seated: 1,
      cleaning: 0,
      blocked: 0,
    });
  });

  it('reads a catalogue key it has no words for as its own name', () => {
    expect(keyLabel('mains', { mains: 'Mains' })).toBe('Mains');
    expect(keyLabel('window_seat', {})).toBe('Window seat');
    expect(keyLabel('x', { x: '' })).toBe('X');
  });
});

/* ------------------------------------------------------------------ the forms */

describe('the room form', () => {
  it('produces a plan, the order left to the schema’s default when empty', () => {
    const parsed = parsePlanForm(
      form({ name: 'Main', width: '1000', height: '600', sortOrder: '' }),
    );
    expect(parsed).toEqual({
      ok: true,
      data: { name: 'Main', width: 1000, height: 600, sortOrder: 0 },
    });
  });

  it('names the box that is not a number', () => {
    const parsed = parsePlanForm(
      form({ name: 'Main', width: 'wide', height: '600', sortOrder: '' }),
    );
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.failure.fieldErrors[0]?.path).toBe('width');
  });

  it('carries the schema’s refusal of a room with no size', () => {
    const parsed = parsePlanForm(form({ name: 'Main', width: '', height: '600', sortOrder: '' }));
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.failure.fieldErrors.some((error) => error.path === 'width')).toBe(true);
  });
});

describe('the section form', () => {
  it('carries a stored server back unchanged, and none as null', () => {
    expect(
      parseSectionForm(form({ name: 'Window', colour: '#112233', staffUserId: STAFF })),
    ).toEqual({ ok: true, data: { name: 'Window', colour: '#112233', staffUserId: STAFF } });
    expect(parseSectionForm(form({ name: 'Bar', colour: '#aabbcc', staffUserId: '' }))).toEqual({
      ok: true,
      data: { name: 'Bar', colour: '#aabbcc', staffUserId: null },
    });
  });

  it('refuses a colour that is not #rrggbb, on the box', () => {
    const parsed = parseSectionForm(form({ name: 'Bar', colour: 'red', staffUserId: '' }));
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.failure.fieldErrors[0]?.path).toBe('colour');
  });
});

describe('the table form', () => {
  const FIELDS = {
    floorPlanId: PLAN,
    label: 'T1',
    minCovers: '',
    maxCovers: '4',
    shape: 'round',
    x: '10',
    y: '20',
    width: '80',
    height: '80',
    rotation: '',
    areaId: '',
    sectionId: SECTION,
  };

  it('produces what the contracts schema accepts, empty boxes left to its defaults', () => {
    const parsed = parseTableForm(form(FIELDS));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(RestaurantTableWriteSchema.safeParse(parsed.data).success).toBe(true);
    expect(parsed.data).toMatchObject({
      minCovers: 1,
      rotation: 0,
      areaId: null,
      sectionId: SECTION,
    });
  });

  it('names the box that is not a number', () => {
    const parsed = parseTableForm(form({ ...FIELDS, x: 'left' }));
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.failure.fieldErrors[0]?.path).toBe('x');
  });

  it('carries the schema’s refusal of fewest above most, on the most box', () => {
    const parsed = parseTableForm(form({ ...FIELDS, minCovers: '6' }));
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.failure.fieldErrors[0]?.path).toBe('maxCovers');
  });
});

describe('the seat form', () => {
  it('seats a walk-in by size at the ticked tables', () => {
    const parsed = parseSeatForm(form({ party: WALK_IN, partySize: '3', tableId: [T1, T2] }));
    expect(parsed).toEqual({
      ok: true,
      data: { tableIds: [T1, T2], party: { kind: 'walk_in', partySize: 3 } },
    });
    if (parsed.ok) expect(SeatRequestSchema.safeParse(parsed.data).success).toBe(true);
  });

  it('seats a booking or a party from the line by its id', () => {
    expect(
      parseSeatForm(form({ party: partyValue('reservation', BOOKING), tableId: [T1] })),
    ).toEqual({
      ok: true,
      data: { tableIds: [T1], party: { kind: 'reservation', reservationId: BOOKING } },
    });
    expect(parseSeatForm(form({ party: partyValue('waitlist', BOOKING), tableId: [T1] }))).toEqual({
      ok: true,
      data: { tableIds: [T1], party: { kind: 'waitlist', partyId: BOOKING } },
    });
  });

  it('asks a walk-in’s size on its own box', () => {
    const parsed = parseSeatForm(form({ party: WALK_IN, partySize: '', tableId: [T1] }));
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.failure.fieldErrors[0]?.path).toBe('partySize');
  });

  it('puts “no table ticked” and a forged party on the boxes the host sees', () => {
    const none = parseSeatForm(form({ party: WALK_IN, partySize: '2' }));
    expect(none.ok).toBe(false);
    if (!none.ok) expect(none.failure.fieldErrors.map((error) => error.path)).toContain('tableId');

    const forged = parseSeatForm(form({ party: 'somebody:else', tableId: [T1] }));
    expect(forged.ok).toBe(false);
    if (!forged.ok)
      expect(forged.failure.fieldErrors.map((error) => error.path)).toContain('party');
  });
});

describe('clearing, courses and setting aside', () => {
  it('clears to cleaning or straight back, nothing else', () => {
    expect(parseClearForm(form({ nextStatus: 'cleaning' }))).toEqual({
      ok: true,
      data: { nextStatus: 'cleaning' },
    });
    expect(parseClearForm(form({ nextStatus: 'available' })).ok).toBe(true);
    expect(parseClearForm(form({ nextStatus: 'blocked' })).ok).toBe(false);
  });

  it('reads an empty course as none, and refuses a key that is not one', () => {
    expect(parseCourseForm(form({ courseStatus: '' }))).toEqual({
      ok: true,
      data: { courseStatus: null },
    });
    expect(parseCourseForm(form({ courseStatus: 'mains' }))).toEqual({
      ok: true,
      data: { courseStatus: 'mains' },
    });
    expect(parseCourseForm(form({ courseStatus: 'Main Course!' })).ok).toBe(false);
  });

  it('sets the ticked tables aside, or the whole room — never both', () => {
    const tables = parseAssignForm(
      form({
        subject: `reservation:${BOOKING}`,
        scope: 'tables',
        floorPlanId: PLAN,
        tableId: [T1],
      }),
    );
    expect(tables).toEqual({
      ok: true,
      data: { subjectType: 'reservation', subjectId: BOOKING, tableIds: [T1] },
    });
    const room = parseAssignForm(
      form({
        subject: `venue_booking:${BOOKING}`,
        scope: 'room',
        floorPlanId: PLAN,
        tableId: [T1],
      }),
    );
    expect(room).toEqual({
      ok: true,
      data: { subjectType: 'venue_booking', subjectId: BOOKING, floorPlanId: PLAN },
    });
    for (const parsed of [tables, room]) {
      if (parsed.ok) expect(TableAssignmentWriteSchema.safeParse(parsed.data).success).toBe(true);
    }
  });

  it('asks for a table when none is ticked, on the tables', () => {
    const parsed = parseAssignForm(
      form({ subject: `reservation:${BOOKING}`, scope: 'tables', floorPlanId: PLAN }),
    );
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.failure.fieldErrors.map((error) => error.path)).toContain('tableId');
  });
});
