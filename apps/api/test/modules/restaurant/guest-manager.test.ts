/**
 * The Guest Manager (P97a · `RST-2`; feature map §22 row 3; ADR-130): floor-plan
 * CRUD, the table machine driven by the floor, the add-on gate on setup and not
 * on work, one transaction moving the floor and the party, assignments read
 * from the booking's owner, and what a seated walk-in holds (PRD §12 q535).
 *
 * The engine and the services are the shipped code; the stores are the
 * harness's maps (`FakeGuestManagerStore` beside `FakeRestaurantStore`).
 */

import { describe, expect, it } from 'vitest';

import {
  BUSINESS,
  GUEST,
  HOST,
  MAIN_AREA,
  NOW,
  at,
  confirmBody,
  harness,
  holdBody,
  type Harness,
} from './support/restaurant-suite-harness.js';

const OTHER_BUSINESS = '99999999-9999-4999-8999-999999999999';
const STRANGER = '88888888-8888-4888-8888-888888888888';
const VENUE_BOOKING = 'abababab-abab-4bab-8bab-abababababab';

async function plan(h: Harness, name = 'Main floor') {
  return h.floor.createPlan(BUSINESS, { name, width: 1000, height: 600 }, HOST);
}

async function table(
  h: Harness,
  floorPlanId: string,
  label: string,
  overrides: Record<string, unknown> = {},
) {
  return h.floor.createTable(BUSINESS, {
    floorPlanId,
    label,
    maxCovers: 4,
    shape: 'square',
    x: 0,
    y: 0,
    width: 60,
    height: 60,
    areaId: MAIN_AREA,
    ...overrides,
  });
}

/** A confirmed booking taken by phone for 19:00 tomorrow. */
async function booking(h: Harness, partySize = 2, startsAt = at('19:00')) {
  return h.reservations.hostCreate(
    BUSINESS,
    {
      startsAt: startsAt.toISOString(),
      partySize,
      areaId: null,
      guaranteeArea: false,
      guestName: 'Grace',
      phone: '+447700900777',
      email: null,
      specialRequests: null,
    },
    HOST,
    NOW,
  );
}

describe('setting up the floor (the add-on)', () => {
  it('draws a plan, a section and tables, and reads them back as one floor', async () => {
    const h = harness({ frontOfHouse: [HOST] });
    const main = await plan(h);
    const section = await h.floor.createSection(BUSINESS, {
      name: 'Window',
      colour: '#2f6fed',
      staffUserId: HOST,
    });
    const t1 = await table(h, main.id, 'T1', { sectionId: section.id });

    const floor = await h.floor.floor(BUSINESS, NOW);
    expect(floor).toMatchObject({
      plans: [{ id: main.id, name: 'Main floor', width: 1000, height: 600, archived: false }],
      sections: [{ id: section.id, name: 'Window', staffUserId: HOST }],
      tables: [
        {
          id: t1.id,
          label: 'T1',
          status: 'available',
          seatingId: null,
          sectionId: section.id,
          areaId: MAIN_AREA,
        },
      ],
      seatings: [],
      courseStatuses: ['ordered', 'starters', 'mains', 'dessert', 'check', 'paid'],
      now: NOW.toISOString(),
    });
    // Every setup write serialises on the room.
    expect(h.store.locks).toContain(`venue:${BUSINESS}`);
  });

  it('asks the owner’s plan, and refuses setup when it does not include the Guest Manager', async () => {
    const h = harness({ allows: { guest_manager: false } });
    await expect(plan(h)).rejects.toMatchObject({
      reason: 'not_eligible',
      details: { featureKey: 'guest_manager' },
    });
    // TASK-268: drawing the floor is setup, so a listing waiting for review may.
    expect(h.capabilities.assertGuestManager).toHaveBeenCalledWith(BUSINESS, { setup: true });
  });

  it('keeps archiving, seating and clearing open after the add-on lapses', async () => {
    const allows = { guest_manager: true };
    const h = harness({ allows });
    const main = await plan(h);
    const t1 = await table(h, main.id, 'T1');
    const t2 = await table(h, main.id, 'T2', { x: 100 });
    allows.guest_manager = false;

    const seated = await h.seating.seat(
      BUSINESS,
      { tableIds: [t1.id], party: { kind: 'walk_in', partySize: 2 } },
      HOST,
      NOW,
    );
    await h.seating.clear(BUSINESS, seated.id, {}, HOST, NOW);
    await h.floor.archiveTable(BUSINESS, t2.id, NOW);
    await expect(table(h, main.id, 'T3', { x: 200 })).rejects.toMatchObject({
      reason: 'not_eligible',
    });
  });

  it('refuses a table outside its plan, an area or section that is not the business’s, and a duplicate label', async () => {
    const h = harness();
    const main = await plan(h);
    await expect(table(h, main.id, 'T1', { x: 950 })).rejects.toMatchObject({
      reason: 'invalid',
      details: { field: 'x' },
    });
    await expect(table(h, main.id, 'T1', { areaId: STRANGER })).rejects.toMatchObject({
      reason: 'invalid',
      details: { field: 'areaId' },
    });
    await expect(table(h, main.id, 'T1', { sectionId: STRANGER })).rejects.toMatchObject({
      reason: 'invalid',
      details: { field: 'sectionId' },
    });
    await expect(table(h, STRANGER, 'T1')).rejects.toMatchObject({
      reason: 'invalid',
      details: { field: 'floorPlanId' },
    });
    await table(h, main.id, 'T1');
    await expect(table(h, main.id, 't1', { x: 100 })).rejects.toMatchObject({
      reason: 'duplicate_name',
      details: { field: 'label' },
    });
  });

  it('refuses a body the contracts schema refuses, as a field error', async () => {
    const h = harness();
    const main = await plan(h);
    await expect(table(h, main.id, 'T1', { minCovers: 6, maxCovers: 4 })).rejects.toMatchObject({
      reason: 'invalid',
      details: { field: 'maxCovers' },
    });
  });

  it('will not shrink a plan out from under its tables', async () => {
    const h = harness();
    const main = await plan(h);
    await table(h, main.id, 'T1', { x: 900, width: 80 });
    await expect(
      h.floor.updatePlan(BUSINESS, main.id, { name: 'Main', width: 900, height: 600 }, HOST),
    ).rejects.toMatchObject({ reason: 'invalid', details: { field: 'width', width: 980 } });
    await expect(
      h.floor.updatePlan(BUSINESS, main.id, { name: 'Main', width: 980, height: 600 }, HOST),
    ).resolves.toMatchObject({ width: 980 });
  });

  it('names only somebody who runs this front of house as a section’s server', async () => {
    const h = harness({ frontOfHouse: [HOST] });
    await expect(
      h.floor.createSection(BUSINESS, { name: 'Bar', colour: '#000000', staffUserId: STRANGER }),
    ).rejects.toMatchObject({ reason: 'invalid', details: { field: 'staffUserId' } });
    const bar = await h.floor.createSection(BUSINESS, { name: 'Bar', colour: '#000000' });
    await expect(
      h.floor.updateSection(BUSINESS, bar.id, {
        name: 'Bar',
        colour: '#ffffff',
        staffUserId: HOST,
      }),
    ).resolves.toMatchObject({ staffUserId: HOST, colour: '#ffffff' });
  });

  it('archives a section and leaves its tables in no section', async () => {
    const h = harness();
    const main = await plan(h);
    const bar = await h.floor.createSection(BUSINESS, { name: 'Bar', colour: '#000000' });
    const t1 = await table(h, main.id, 'T1', { sectionId: bar.id });
    await h.floor.archiveSection(BUSINESS, bar.id, NOW);
    const floor = await h.floor.floor(BUSINESS, NOW);
    expect(floor.tables.find((row) => row.id === t1.id)?.sectionId).toBeNull();
    expect(floor.sections).toEqual([expect.objectContaining({ id: bar.id, archived: true })]);
  });

  it('caps the plans a business keeps', async () => {
    const h = harness();
    // In order: the cap is counted per write, as the real one is under the venue lock.
    // oxlint-disable-next-line no-await-in-loop
    for (let n = 0; n < 20; n += 1) await plan(h, `Room ${n}`);
    await expect(plan(h, 'One too many')).rejects.toMatchObject({
      reason: 'floor_limit',
      details: { max: 20 },
    });
  });

  it('treats another business’s plan as missing', async () => {
    const h = harness();
    const main = await plan(h);
    await expect(
      h.floor.updatePlan(OTHER_BUSINESS, main.id, { name: 'X', width: 10, height: 10 }, HOST),
    ).rejects.toMatchObject({ reason: 'not_found' });
    await expect(h.floor.archivePlan(OTHER_BUSINESS, main.id, NOW)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });
});

describe('archiving what is in use', () => {
  it('refuses a seated table and one set aside for a booking ahead, and archives a plan with its tables', async () => {
    const h = harness();
    const main = await plan(h);
    const t1 = await table(h, main.id, 'T1');
    const t2 = await table(h, main.id, 'T2', { x: 100 });

    const seated = await h.seating.seat(
      BUSINESS,
      { tableIds: [t1.id], party: { kind: 'walk_in', partySize: 2 } },
      HOST,
      NOW,
    );
    await expect(h.floor.archiveTable(BUSINESS, t1.id, NOW)).rejects.toMatchObject({
      reason: 'table_in_use',
      details: { tableIds: [t1.id] },
    });

    const tomorrow = await booking(h);
    await h.seating.assign(
      BUSINESS,
      { subjectType: 'reservation', subjectId: tomorrow.id, tableIds: [t2.id] },
      HOST,
      NOW,
    );
    await expect(h.floor.archiveTable(BUSINESS, t2.id, NOW)).rejects.toMatchObject({
      reason: 'table_in_use',
    });
    await expect(h.floor.archivePlan(BUSINESS, main.id, NOW)).rejects.toMatchObject({
      reason: 'table_in_use',
    });

    await h.seating.clear(BUSINESS, seated.id, { nextStatus: 'available' }, HOST, NOW);
    await h.reservations.hostAction(BUSINESS, tomorrow.id, 'cancel', null, HOST, NOW);
    await h.floor.archivePlan(BUSINESS, main.id, NOW);
    const floor = await h.floor.floor(BUSINESS, NOW);
    expect(floor.plans[0]?.archived).toBe(true);
    expect(floor.tables.every((row) => row.archived)).toBe(true);
  });
});

describe('seating a party', () => {
  it('seats a walk-in at combined tables and expects them to leave by the business’s durations', async () => {
    const h = harness();
    const main = await plan(h);
    const t1 = await table(h, main.id, 'T1');
    const t2 = await table(h, main.id, 'T2', { x: 100 });

    const seated = await h.seating.seat(
      BUSINESS,
      { tableIds: [t1.id, t2.id], party: { kind: 'walk_in', partySize: 6 } },
      HOST,
      at('18:00'),
    );
    expect(seated).toMatchObject({
      partyKind: 'walk_in',
      reservationId: null,
      waitlistPartyId: null,
      partySize: 6,
      tableIds: [t1.id, t2.id].toSorted(),
      seatedAt: at('18:00').toISOString(),
      // Six is in the "up to 8" rule: 120 minutes.
      expectedEndAt: at('20:00').toISOString(),
      courseStatus: null,
      clearedAt: null,
    });
    const floor = await h.floor.floor(BUSINESS, at('18:00'));
    expect(floor.tables.map((row) => [row.status, row.seatingId])).toEqual([
      ['seated', seated.id],
      ['seated', seated.id],
    ]);
  });

  it('seats a confirmed booking in the same transaction, taking the venue before the booking', async () => {
    const h = harness();
    const main = await plan(h);
    const t1 = await table(h, main.id, 'T1');
    const tomorrow = await booking(h);
    h.store.locks.length = 0;

    const seated = await h.seating.seat(
      BUSINESS,
      { tableIds: [t1.id], party: { kind: 'reservation', reservationId: tomorrow.id } },
      HOST,
      at('19:05'),
    );
    expect(seated).toMatchObject({
      partyKind: 'reservation',
      reservationId: tomorrow.id,
      partySize: 2,
      // A booking is expected to leave when its booking ends.
      expectedEndAt: tomorrow.endsAt,
    });
    expect(h.store.reservations.get(tomorrow.id)?.status).toBe('seated');
    expect(h.store.locks.slice(0, 3)).toEqual([
      `venue:${BUSINESS}`,
      `reservation:${tomorrow.id}`,
      `table:${t1.id}`,
    ]);
    expect(h.published()).toContainEqual(
      expect.objectContaining({
        name: 'reservation.updated',
        payload: expect.objectContaining({ change: 'seated', status: 'seated' }),
      }),
    );
  });

  it('takes a waitlist party out of the line, and advances the head', async () => {
    const h = harness();
    const main = await plan(h);
    const t1 = await table(h, main.id, 'T1');
    const first = await h.waitlist.hostAdd(BUSINESS, { partySize: 3, guestName: 'Ada' }, HOST, NOW);
    await h.waitlist.hostAdd(BUSINESS, { partySize: 2, guestName: 'Bea' }, HOST, NOW);

    const seated = await h.seating.seat(
      BUSINESS,
      { tableIds: [t1.id], party: { kind: 'waitlist', partyId: first.id } },
      HOST,
      NOW,
    );
    expect(seated).toMatchObject({
      partyKind: 'waitlist',
      waitlistPartyId: first.id,
      partySize: 3,
    });
    expect(h.store.parties.get(first.id)?.status).toBe('seated');
    expect(h.store.locks).toContain(`waitlist:${BUSINESS}`);
    expect(h.published()).toContainEqual(
      expect.objectContaining({
        name: 'waitlist.updated',
        payload: expect.objectContaining({ change: 'seated' }),
      }),
    );
  });

  it('refuses before anything moves: a busy table, a table too small, another business’s booking', async () => {
    const h = harness();
    const main = await plan(h);
    const t1 = await table(h, main.id, 'T1', { maxCovers: 2 });
    const t2 = await table(h, main.id, 'T2', { x: 100 });
    await h.seating.tableAction(BUSINESS, t2.id, { action: 'block' }, NOW);
    const tomorrow = await booking(h, 4);

    await expect(
      h.seating.seat(
        BUSINESS,
        { tableIds: [t1.id], party: { kind: 'reservation', reservationId: tomorrow.id } },
        HOST,
        NOW,
      ),
    ).rejects.toMatchObject({ reason: 'table_refused', details: { refusal: 'too_large' } });
    await expect(
      h.seating.seat(
        BUSINESS,
        { tableIds: [t2.id], party: { kind: 'walk_in', partySize: 2 } },
        HOST,
        NOW,
      ),
    ).rejects.toMatchObject({
      reason: 'table_refused',
      details: { refusal: 'table_unavailable', tableIds: [t2.id] },
    });
    // Nothing moved.
    expect(h.store.reservations.get(tomorrow.id)?.status).toBe('confirmed');
    expect(h.floorStore.seatings.size).toBe(0);

    await expect(
      h.seating.seat(
        OTHER_BUSINESS,
        { tableIds: [t1.id], party: { kind: 'reservation', reservationId: tomorrow.id } },
        HOST,
        NOW,
      ),
    ).rejects.toMatchObject({ reason: 'not_found' });
  });

  it('refuses a malformed seating as a field error', async () => {
    const h = harness();
    await expect(
      h.seating.seat(BUSINESS, { tableIds: [], party: { kind: 'walk_in' } }, HOST, NOW),
    ).rejects.toMatchObject({ reason: 'invalid' });
  });
});

describe('the course and clearing', () => {
  it('moves the course through the configured list only, and not after the party left', async () => {
    const h = harness();
    const main = await plan(h);
    const t1 = await table(h, main.id, 'T1');
    const seated = await h.seating.seat(
      BUSINESS,
      { tableIds: [t1.id], party: { kind: 'walk_in', partySize: 2 } },
      HOST,
      NOW,
    );
    await expect(
      h.seating.course(BUSINESS, seated.id, { courseStatus: 'mains' }),
    ).resolves.toMatchObject({ courseStatus: 'mains' });
    await expect(
      h.seating.course(BUSINESS, seated.id, { courseStatus: 'cheese' }),
    ).rejects.toMatchObject({ reason: 'invalid', details: { field: 'courseStatus' } });
    await expect(
      h.seating.course(BUSINESS, seated.id, { courseStatus: null }),
    ).resolves.toMatchObject({ courseStatus: null });

    await h.seating.clear(BUSINESS, seated.id, {}, HOST, NOW);
    await expect(
      h.seating.course(BUSINESS, seated.id, { courseStatus: 'paid' }),
    ).rejects.toMatchObject({ reason: 'invalid_transition' });
    await expect(h.seating.clear(BUSINESS, seated.id, {}, HOST, NOW)).rejects.toMatchObject({
      reason: 'invalid_transition',
    });
  });

  it('sends the tables to be bussed, then back to the floor; clearing a booking completes it', async () => {
    const h = harness();
    const main = await plan(h);
    const t1 = await table(h, main.id, 'T1');
    const tomorrow = await booking(h);
    const seated = await h.seating.seat(
      BUSINESS,
      { tableIds: [t1.id], party: { kind: 'reservation', reservationId: tomorrow.id } },
      HOST,
      at('19:00'),
    );

    const cleared = await h.seating.clear(BUSINESS, seated.id, {}, HOST, at('20:20'));
    expect(cleared.clearedAt).toBe(at('20:20').toISOString());
    expect(h.store.reservations.get(tomorrow.id)?.status).toBe('completed');
    // P85d: a completed visit asks its guest how it went — the host action's own after-half.
    expect(h.timers.scheduleSurvey).toHaveBeenCalledWith(
      expect.objectContaining({ id: tomorrow.id }),
    );
    let floor = await h.floor.floor(BUSINESS, at('20:20'));
    expect(floor.tables[0]).toMatchObject({ status: 'cleaning', seatingId: null });
    expect(floor.seatings).toEqual([]);

    await expect(
      h.seating.tableAction(BUSINESS, t1.id, { action: 'block' }, at('20:21')),
    ).rejects.toMatchObject({ reason: 'invalid_transition', details: { from: 'cleaning' } });
    await h.seating.tableAction(BUSINESS, t1.id, { action: 'mark_clean' }, at('20:25'));
    floor = await h.floor.floor(BUSINESS, at('20:25'));
    expect(floor.tables[0]).toMatchObject({
      status: 'available',
      statusChangedAt: at('20:25').toISOString(),
    });
  });

  it('leaves a booking the host already completed from the book alone', async () => {
    const h = harness();
    const main = await plan(h);
    const t1 = await table(h, main.id, 'T1');
    const tomorrow = await booking(h);
    const seated = await h.seating.seat(
      BUSINESS,
      { tableIds: [t1.id], party: { kind: 'reservation', reservationId: tomorrow.id } },
      HOST,
      at('19:00'),
    );
    await h.reservations.hostAction(BUSINESS, tomorrow.id, 'complete', null, HOST, at('20:00'));
    await expect(
      h.seating.clear(BUSINESS, seated.id, { nextStatus: 'available' }, HOST, at('20:05')),
    ).resolves.toMatchObject({ clearedAt: at('20:05').toISOString() });
  });

  it('blocks and unblocks a table only from its own status', async () => {
    const h = harness();
    const main = await plan(h);
    const t1 = await table(h, main.id, 'T1');
    await expect(
      h.seating.tableAction(BUSINESS, t1.id, { action: 'unblock' }, NOW),
    ).rejects.toMatchObject({ reason: 'invalid_transition' });
    await expect(
      h.seating.tableAction(BUSINESS, t1.id, { action: 'block' }, NOW),
    ).resolves.toMatchObject({ status: 'blocked' });
    await expect(
      h.seating.tableAction(BUSINESS, t1.id, { action: 'mark_clean' }, NOW),
    ).rejects.toMatchObject({ reason: 'invalid_transition' });
    await expect(
      h.seating.tableAction(BUSINESS, t1.id, { action: 'unblock' }, NOW),
    ).resolves.toMatchObject({ status: 'available' });
    await expect(
      h.seating.tableAction(BUSINESS, STRANGER, { action: 'block' }, NOW),
    ).rejects.toMatchObject({ reason: 'not_found' });
  });
});

describe('setting tables aside', () => {
  it('reads each booking’s slot from its owner and refuses an overlapping second booking on the table', async () => {
    const h = harness();
    const main = await plan(h);
    const t1 = await table(h, main.id, 'T1');
    const seven = await booking(h, 2, at('19:00'));
    const eight = await booking(h, 2, at('20:00'));
    const late = await booking(h, 2, at('20:30'));

    const assigned = await h.seating.assign(
      BUSINESS,
      { subjectType: 'reservation', subjectId: seven.id, tableIds: [t1.id] },
      HOST,
      NOW,
    );
    expect(assigned).toEqual([
      expect.objectContaining({
        tableId: t1.id,
        subjectId: seven.id,
        startsAt: seven.startsAt,
        endsAt: seven.endsAt,
        partySize: 2,
      }),
    ]);
    await expect(
      h.seating.assign(
        BUSINESS,
        { subjectType: 'reservation', subjectId: eight.id, tableIds: [t1.id] },
        HOST,
        NOW,
      ),
    ).rejects.toMatchObject({ reason: 'table_refused', details: { refusal: 'overlap' } });
    // 19:00 + 90 minutes ends at 20:30: half-open, so the 20:30 booking fits.
    await expect(
      h.seating.assign(
        BUSINESS,
        { subjectType: 'reservation', subjectId: late.id, tableIds: [t1.id] },
        HOST,
        NOW,
      ),
    ).resolves.toHaveLength(1);
    // Assigning again is idempotent.
    await h.seating.assign(
      BUSINESS,
      { subjectType: 'reservation', subjectId: seven.id, tableIds: [t1.id] },
      HOST,
      NOW,
    );
    expect(await h.seating.assignments(BUSINESS, {}, NOW)).toHaveLength(2);
    expect(
      await h.seating.assignments(BUSINESS, { from: at('20:40'), to: at('23:00') }, NOW),
    ).toEqual([expect.objectContaining({ subjectId: late.id })]);
  });

  it('frees a table the moment its booking is cancelled — no job, no hook', async () => {
    const h = harness();
    const main = await plan(h);
    const t1 = await table(h, main.id, 'T1');
    const seven = await booking(h);
    const other = await booking(h);
    await h.seating.assign(
      BUSINESS,
      { subjectType: 'reservation', subjectId: seven.id, tableIds: [t1.id] },
      HOST,
      NOW,
    );
    await h.reservations.hostAction(BUSINESS, seven.id, 'cancel', null, HOST, NOW);
    await expect(
      h.seating.assign(
        BUSINESS,
        { subjectType: 'reservation', subjectId: other.id, tableIds: [t1.id] },
        HOST,
        NOW,
      ),
    ).resolves.toHaveLength(1);
    await expect(
      h.seating.assign(
        BUSINESS,
        { subjectType: 'reservation', subjectId: seven.id, tableIds: [t1.id] },
        HOST,
        NOW,
      ),
    ).rejects.toMatchObject({ reason: 'not_assignable' });
  });

  it('releases a booking’s tables when the guest moves it to another slot', async () => {
    const h = harness();
    const main = await plan(h);
    const t1 = await table(h, main.id, 'T1');
    const held = await h.reservations.hold({ userId: GUEST, flags: {} }, BUSINESS, holdBody(), NOW);
    const mine = await h.reservations.confirm(
      { userId: GUEST, flags: {} },
      held.id,
      confirmBody(),
      NOW,
    );
    await h.seating.assign(
      BUSINESS,
      { subjectType: 'reservation', subjectId: mine.id, tableIds: [t1.id] },
      HOST,
      NOW,
    );
    await h.reservations.modify(
      { userId: GUEST, flags: {} },
      mine.id,
      { startsAt: at('20:00').toISOString() },
      NOW,
    );
    expect(await h.seating.assignments(BUSINESS, {}, NOW)).toEqual([]);
  });

  it('sets a whole room aside for an accepted venue booking, asking only that the tables are free', async () => {
    const h = harness({
      acceptedVenueBookings: [
        { id: VENUE_BOOKING, start: at('18:00'), end: at('23:00'), partySize: 40 },
      ],
    });
    const room = await plan(h, 'Private room');
    const t1 = await table(h, room.id, 'P1');
    const t2 = await table(h, room.id, 'P2', { x: 100 });

    const assigned = await h.seating.assign(
      BUSINESS,
      { subjectType: 'venue_booking', subjectId: VENUE_BOOKING, floorPlanId: room.id },
      HOST,
      NOW,
    );
    expect(assigned.map((row) => row.tableId).toSorted()).toEqual([t1.id, t2.id].toSorted());
    // The same forty on named tables asks covers, and eight do not seat them.
    await expect(
      h.seating.assign(
        BUSINESS,
        { subjectType: 'venue_booking', subjectId: VENUE_BOOKING, tableIds: [t1.id, t2.id] },
        HOST,
        NOW,
      ),
    ).rejects.toMatchObject({ reason: 'table_refused', details: { refusal: 'too_large' } });
    await expect(
      h.seating.assign(
        BUSINESS,
        { subjectType: 'venue_booking', subjectId: STRANGER, floorPlanId: room.id },
        HOST,
        NOW,
      ),
    ).rejects.toMatchObject({ reason: 'not_assignable' });
  });

  it('is the add-on: refused without it, and releasing is never gated', async () => {
    const allows = { guest_manager: true };
    const h = harness({ allows });
    const main = await plan(h);
    const t1 = await table(h, main.id, 'T1');
    const seven = await booking(h);
    const [assigned] = await h.seating.assign(
      BUSINESS,
      { subjectType: 'reservation', subjectId: seven.id, tableIds: [t1.id] },
      HOST,
      NOW,
    );
    allows.guest_manager = false;
    await expect(
      h.seating.assign(
        BUSINESS,
        { subjectType: 'reservation', subjectId: seven.id, tableIds: [t1.id] },
        HOST,
        NOW,
      ),
    ).rejects.toMatchObject({ reason: 'not_eligible' });
    await h.seating.unassign(BUSINESS, assigned!.id);
    await expect(h.seating.unassign(BUSINESS, assigned!.id)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });
});

describe('what a seated party with no reservation holds (PRD §12 q535)', () => {
  it('takes covers from its area until it is expected to leave, and gives them back when cleared', async () => {
    const h = harness();
    const main = await plan(h);
    const big = await table(h, main.id, 'T1', { maxCovers: 8 });
    const phoneBooking = (partySize: number) =>
      h.reservations.hostCreate(
        BUSINESS,
        {
          startsAt: at('18:15').toISOString(),
          partySize,
          areaId: MAIN_AREA,
          guaranteeArea: true,
          guestName: 'Late',
          phone: '+447700900555',
          email: null,
          specialRequests: null,
        },
        HOST,
        at('18:00'),
      );

    const walkIn = await h.seating.seat(
      BUSINESS,
      { tableIds: [big.id], party: { kind: 'walk_in', partySize: 8 } },
      HOST,
      at('18:00'),
    );
    // The dining room has ten covers: eight are sitting down, so four do not fit.
    await expect(phoneBooking(4)).rejects.toMatchObject({ reason: 'slot_refused' });
    await expect(phoneBooking(2)).resolves.toMatchObject({ areaId: MAIN_AREA });

    await h.seating.clear(BUSINESS, walkIn.id, {}, HOST, at('18:05'));
    await expect(phoneBooking(4)).resolves.toMatchObject({ areaId: MAIN_AREA });
  });
});
