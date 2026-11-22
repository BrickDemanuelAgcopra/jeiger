/**
 * TASK-241a/b acceptance (`RST-5`, PRD §12 q1348, ADR-180 §1–2): accepting a
 * request gives it courts — the venue's pick or the first free ones — over a
 * gym laid out as a full court, two half courts and four pickleball courts, and
 * a court sharing a cell with one already held is refused `unit_taken`.
 *
 * The fake store refuses an overlapping cell as `venue_cell_holds_no_overlap`
 * does (23P01); `venue-cell-holds.integration.test.ts` proves the constraint
 * itself against PostgreSQL.
 */

import { describe, expect, it } from 'vitest';

import type { VenueUnitFacts } from '../../../src/modules/business/venue/venue-units.service.js';
import { VenueBookingRejectedError } from '../../../src/modules/restaurant/venue-booking-errors.js';
import {
  EVENT,
  MANAGER,
  NOW,
  OTHER_EVENT,
  OTHER_VENUE,
  THIRD_EVENT,
  VENUE,
  bookingRow,
  facts,
  harness,
} from './support/restaurant-fakes.js';

const PICKLEBALL = '11111111-0000-4000-8000-000000000001';
const BASKETBALL = '11111111-0000-4000-8000-000000000002';
const GYM = '22222222-0000-4000-8000-000000000001';

function unit(
  id: string,
  venueTypeId: string,
  cells: number[],
  overrides: Partial<VenueUnitFacts> = {},
): VenueUnitFacts {
  return {
    id,
    venueTypeId,
    spaceId: GYM,
    cellBase: 7,
    label: id,
    cells,
    status: 'active',
    position: 0,
    ...overrides,
  };
}

const UNITS: VenueUnitFacts[] = [
  unit('full', BASKETBALL, [1, 2, 3, 4]),
  unit('half-a', BASKETBALL, [1, 2]),
  unit('half-b', BASKETBALL, [3, 4]),
  unit('pb-1', PICKLEBALL, [1]),
  unit('pb-2', PICKLEBALL, [2]),
  unit('pb-3', PICKLEBALL, [3]),
  unit('pb-4', PICKLEBALL, [4]),
];

async function reasonOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    if (error instanceof VenueBookingRejectedError) return error.reason;
    throw error;
  }
  throw new Error('expected a refusal');
}

function setup(options: { unitsOn?: boolean } = {}) {
  const h = harness({ units: UNITS, unitsOn: options.unitsOn ?? true });
  h.facts.set(EVENT, facts({ venueSetupTypeId: PICKLEBALL, unitsRequested: 2, partySize: 4 }));
  h.facts.set(
    OTHER_EVENT,
    facts({ eventId: OTHER_EVENT, venueSetupTypeId: BASKETBALL, unitsRequested: 1, partySize: 4 }),
  );
  h.facts.set(
    THIRD_EVENT,
    facts({ eventId: THIRD_EVENT, venueSetupTypeId: PICKLEBALL, unitsRequested: 2, partySize: 4 }),
  );
  return h;
}

describe('courts on acceptance (TASK-241a)', () => {
  it('assigns the first free courts the set-up asks for', async () => {
    const { service, store } = setup();
    const booking = store.seed(bookingRow({ partySize: 4 }));

    await service.decide(VENUE, booking.id, 'accept', {}, MANAGER, NOW);

    expect(store.bookingUnits.get(booking.id)).toEqual(['pb-1', 'pb-2']);
    expect(store.cells.map((cell) => cell.cell).toSorted()).toEqual([1, 2]);
    const read = await service.forBusiness(VENUE, booking.id);
    expect(read.unitIds).toEqual(['pb-1', 'pb-2']);
  });

  it('takes the venue’s pick, and refuses one that is not free', async () => {
    const { service, store } = setup();
    const first = store.seed(bookingRow({ partySize: 4 }));
    await service.decide(VENUE, first.id, 'accept', { unitIds: ['pb-3', 'pb-4'] }, MANAGER, NOW);
    expect(store.bookingUnits.get(first.id)).toEqual(['pb-3', 'pb-4']);

    const second = store.seed(bookingRow({ eventId: THIRD_EVENT, partySize: 4 }));
    expect(
      await reasonOf(() =>
        service.decide(VENUE, second.id, 'accept', { unitIds: ['pb-3', 'pb-1'] }, MANAGER, NOW),
      ),
    ).toBe('unit_taken');
    // Nothing was written for the refused one.
    expect(store.bookingUnits.has(second.id)).toBe(false);
    expect((await store.findById(second.id))?.status).toBe('requested');
  });

  it('a half court held blocks the pickleball courts under it and leaves the others (TASK-241b)', async () => {
    const { service, store } = setup();
    const half = store.seed(bookingRow({ eventId: OTHER_EVENT, partySize: 4 }));
    await service.decide(VENUE, half.id, 'accept', { unitIds: ['half-a'] }, MANAGER, NOW);

    const pickle = store.seed(bookingRow({ partySize: 4 }));
    expect(
      await reasonOf(() =>
        service.decide(VENUE, pickle.id, 'accept', { unitIds: ['pb-1', 'pb-3'] }, MANAGER, NOW),
      ),
    ).toBe('unit_taken');
    await service.decide(VENUE, pickle.id, 'accept', {}, MANAGER, NOW);
    expect(store.bookingUnits.get(pickle.id)).toEqual(['pb-3', 'pb-4']);
  });

  it('refuses when fewer courts are free than the set-up asks for', async () => {
    const { service, store } = setup();
    const full = store.seed(bookingRow({ eventId: OTHER_EVENT, partySize: 4 }));
    await service.decide(VENUE, full.id, 'accept', { unitIds: ['full'] }, MANAGER, NOW);

    const pickle = store.seed(bookingRow({ partySize: 4 }));
    expect(await reasonOf(() => service.decide(VENUE, pickle.id, 'accept', {}, MANAGER, NOW))).toBe(
      'unit_taken',
    );
  });

  it('withdrawing an accepted booking frees its courts', async () => {
    const { service, store } = setup();
    const booking = store.seed(bookingRow({ partySize: 4 }));
    await service.decide(VENUE, booking.id, 'accept', {}, MANAGER, NOW);
    expect(store.cells).toHaveLength(2);

    await service.cancelForEvent(EVENT, 'the organizer cancelled', null);
    expect(store.cells).toHaveLength(0);
    // The unit list stays as history.
    expect(store.bookingUnits.get(booking.id)).toEqual(['pb-1', 'pb-2']);
  });

  it('assigns nothing with `venue_units` off, as before units existed', async () => {
    const { service, store } = setup({ unitsOn: false });
    const booking = store.seed(bookingRow({ partySize: 4 }));
    const accepted = await service.decide(VENUE, booking.id, 'accept', {}, MANAGER, NOW);
    expect(accepted.status).toBe('accepted');
    expect(store.cells).toHaveLength(0);
  });

  it('assigns nothing to an event with no set-up', async () => {
    const { service, store, facts: eventFacts } = setup();
    eventFacts.set(EVENT, facts({ partySize: 4 }));
    const booking = store.seed(bookingRow({ partySize: 4 }));
    await service.decide(VENUE, booking.id, 'accept', {}, MANAGER, NOW);
    expect(store.cells).toHaveLength(0);
  });

  it('a lapsed hold does not block (it is deleted under the lock first)', async () => {
    const { service, store } = setup();
    const other = store.seed(bookingRow({ eventId: THIRD_EVENT, status: 'cancelled' }));
    await store.holdUnits(
      other,
      [UNITS[3]!, UNITS[4]!],
      { start: other.slotStart, end: other.slotEnd },
      new Date(NOW.getTime() - 1),
    );
    const booking = store.seed(bookingRow({ partySize: 4 }));
    await service.decide(VENUE, booking.id, 'accept', {}, MANAGER, NOW);
    expect(store.bookingUnits.get(booking.id)).toEqual(['pb-1', 'pb-2']);
  });
});

describe('the court picker on Accept (TASK-241a follow-up)', () => {
  it('lists the set-up type’s courts, free or not for the slot, and how many it asks for', async () => {
    const { service, store } = setup();
    const half = store.seed(bookingRow({ eventId: OTHER_EVENT, partySize: 4 }));
    await service.decide(VENUE, half.id, 'accept', { unitIds: ['half-a'] }, MANAGER, NOW);

    const pickle = store.seed(bookingRow({ partySize: 4 }));
    const choices = await service.unitChoices(VENUE, pickle.id, NOW);
    expect(choices?.requested).toBe(2);
    expect(choices?.units.map((choice) => [choice.id, choice.free])).toEqual([
      ['pb-1', false],
      ['pb-2', false],
      ['pb-3', true],
      ['pb-4', true],
    ]);
  });

  it('answers null when units are not in play, and refuses another venue’s booking', async () => {
    const { service, store } = setup({ unitsOn: false });
    const booking = store.seed(bookingRow({ partySize: 4 }));
    expect(await service.unitChoices(VENUE, booking.id, NOW)).toBeNull();
    await expect(service.unitChoices(OTHER_VENUE, booking.id, NOW)).rejects.toThrow(
      'No such venue booking',
    );
  });

  it('answers null for a booking already answered', async () => {
    const { service, store } = setup();
    const booking = store.seed(bookingRow({ partySize: 4, status: 'declined' }));
    expect(await service.unitChoices(VENUE, booking.id, NOW)).toBeNull();
  });
});
