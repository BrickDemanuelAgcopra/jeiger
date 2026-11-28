/**
 * The lane waitlist — TASK-243n (`RST-6`; PRD §12 q1460–q1464).
 *
 * The service over the fake booking store (whose `holdUnits` refuses an overlap
 * as the exclusion constraint does) and an in-memory line; the integration
 * suite proves the same story against PostgreSQL. The acceptance: two
 * organizers wait for a full 19:00 slot, a cancellation offers the lane to the
 * first, an unclaimed offer passes to the second, and nobody is offered a lane
 * that is still held.
 */

import { describe, expect, it, vi } from 'vitest';
import type { VenueWaitlistStatus } from '@jeiger/contracts';

import { VenueBookingEvents } from '../../../src/modules/restaurant/venue-booking.events.js';
import { VenueBookingRejectedError } from '../../../src/modules/restaurant/venue-booking-errors.js';
import {
  VenueWaitlistRefusedError,
  VenueWaitlistService,
} from '../../../src/modules/restaurant/venue-waitlist.service.js';
import type {
  NewVenueWaitlistEntry,
  VenueWaitlistEnd,
  VenueWaitlistRow,
} from '../../../src/modules/restaurant/venue-waitlist.store.js';
import {
  EVENT,
  FakeVenueBookingStore,
  ORGANIZER,
  OTHER_EVENT,
  THIRD_EVENT,
  VENUE,
  facts,
} from './support/restaurant-fakes.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = new Date('2030-06-07T19:00:00.000Z');
const NOW = new Date('2030-06-06T12:00:00.000Z');
const TYPE = '11111111-0000-4000-8000-000000000001';
const LANES = '22222222-0000-4000-8000-000000000001';
const SECOND_ORGANIZER = 'aaaaaaaa-0000-4000-8000-00000000a009';
const HOLDER_EVENT = 'eeeeeeee-0000-4000-8000-00000000e009';
const TURNAROUND = 15;
const CLAIM_MINUTES = 15;
const lane = (n: number) => ({
  id: `33333333-0000-4000-8000-00000000000${n}`,
  venueTypeId: TYPE,
  spaceId: LANES,
  cellBase: 1,
  label: `Lane ${n}`,
  cells: [n],
  status: 'active' as const,
});
const LANE_1 = lane(1);
const LANE_2 = lane(2);
const CELL_SLOT = { start: START, end: new Date(START.getTime() + 2 * HOUR + TURNAROUND * MINUTE) };

class FakeWaitlistStore {
  readonly rows: VenueWaitlistRow[] = [];

  constructor(private readonly bookings: FakeVenueBookingStore) {}

  async insert(entry: NewVenueWaitlistEntry, joinedAt: Date): Promise<VenueWaitlistRow> {
    if (await this.liveForEvent(entry.eventId)) {
      throw Object.assign(new Error('duplicate key'), { code: '23505' });
    }
    const row: VenueWaitlistRow = {
      id: `44444444-0000-4000-8000-${String(this.rows.length + 1).padStart(12, '0')}`,
      ...entry,
      status: 'waiting',
      joinedAt,
      offeredBookingId: null,
      offeredAt: null,
      offerExpiresAt: null,
      endedAt: null,
    };
    this.rows.push(row);
    return row;
  }

  async liveForEvent(eventId: string): Promise<VenueWaitlistRow | null> {
    return this.rows.find((row) => row.eventId === eventId && live(row.status)) ?? null;
  }

  async latestForEvent(eventId: string): Promise<VenueWaitlistRow | null> {
    return this.rows.findLast((row) => row.eventId === eventId) ?? null;
  }

  async liveAt(businessId: string): Promise<VenueWaitlistRow[]> {
    return this.rows.filter((row) => row.businessId === businessId && live(row.status));
  }

  async venuesWithLine(): Promise<string[]> {
    return [...new Set(this.rows.filter((row) => live(row.status)).map((row) => row.businessId))];
  }

  async markOffered(id: string, bookingId: string, at: Date, expiresAt: Date): Promise<number> {
    return this.patch(id, 'waiting', {
      status: 'offered',
      offeredBookingId: bookingId,
      offeredAt: at,
      offerExpiresAt: expiresAt,
    });
  }

  async end(id: string, status: VenueWaitlistEnd, at: Date): Promise<number> {
    const row = this.rows.find((candidate) => candidate.id === id);
    if (row === undefined || !live(row.status)) return 0;
    return this.patch(id, row.status, { status, endedAt: at, offerExpiresAt: null });
  }

  async extendOfferedHold(bookingId: string, expiresAt: Date): Promise<void> {
    const booking = this.bookings.rows.get(bookingId);
    if (booking?.status === 'held') booking.holdExpiresAt = expiresAt;
    for (const cell of this.bookings.cells) {
      if (cell.bookingId === bookingId) cell.expiresAt = expiresAt;
    }
  }

  status(eventId: string): VenueWaitlistStatus | undefined {
    return this.rows.findLast((row) => row.eventId === eventId)?.status;
  }

  private patch(id: string, from: VenueWaitlistStatus, patch: Partial<VenueWaitlistRow>): number {
    const index = this.rows.findIndex((row) => row.id === id && row.status === from);
    if (index === -1) return 0;
    this.rows[index] = { ...this.rows[index]!, ...patch };
    return 1;
  }
}

function live(status: VenueWaitlistStatus): boolean {
  return status === 'waiting' || status === 'offered';
}

interface Options {
  readonly flagOn?: boolean;
  readonly holdRefusal?: string | null;
}

function setup(options: Options = {}) {
  const bookings = new FakeVenueBookingStore();
  const line = new FakeWaitlistStore(bookings);
  const bus = { publish: vi.fn(async () => ({ id: 'e', streamId: '1-0' })) };
  const notifications = { trigger: vi.fn(async () => ({})) };
  const queues = { add: vi.fn(async () => ({})) };
  const payments = { openFor: vi.fn(async () => null) };
  const organizers: Record<string, string> = {
    [EVENT]: ORGANIZER,
    [OTHER_EVENT]: SECOND_ORGANIZER,
    [THIRD_EVENT]: ORGANIZER,
  };
  const eventFacts = vi.fn(async (eventId: string) =>
    organizers[eventId] === undefined
      ? undefined
      : facts({
          eventId,
          organizerUserId: organizers[eventId],
          startsAt: START,
          durationMin: 120,
          venueSetupTypeId: TYPE,
          unitsRequested: 1,
          partySize: 4,
        }),
  );
  const config: Record<string, number> = {
    'venue.waitlist_claim_minutes': CLAIM_MINUTES,
    'venue.hold_minutes': 10,
  };
  const service = new VenueWaitlistService(
    { transaction: async <T>(run: (manager: unknown) => Promise<T>) => run({}) } as never,
    line as never,
    bookings as never,
    { factsFor: eventFacts, titlesFor: async () => new Map() },
    {
      laneRules: async () => ({
        turnaroundMinutes: TURNAROUND,
        maxPerUnit: null,
        adjacency: 'none',
        bookingModel: 'exclusive',
      }),
      unitsOf: async () => [LANE_1, LANE_2],
    } as never,
    { isOn: async (key: string) => key === 'venue_waitlist' && options.flagOn !== false } as never,
    { get: async (key: string) => config[key] } as never,
    new VenueBookingEvents(bus as never),
    notifications as never,
    {
      options: async () => ({
        refusal: options.holdRefusal === undefined ? 'unit_taken' : options.holdRefusal,
      }),
    } as never,
    queues as never,
    payments as never,
    { bookingProfile: async () => ({ name: 'Strike Hall' }) } as never,
  );
  return { service, bookings, line, bus, notifications, queues, payments };
}

/** Both lanes taken at 19:00 by accepted bookings of two other events. */
async function fullSlot(bookings: FakeVenueBookingStore) {
  const taken = [];
  for (const [index, unit] of [LANE_1, LANE_2].entries()) {
    const row = bookings.seed({
      id: `ffffffff-2222-4000-8000-00000000000${index + 1}`,
      eventId: `eeeeeeee-2222-4000-8000-00000000000${index + 1}`,
      businessId: VENUE,
      slotStart: START,
      slotEnd: new Date(START.getTime() + 2 * HOUR),
      status: 'accepted',
      capacityBlocked: true,
    });
    // oxlint-disable-next-line no-await-in-loop -- two lanes, in order
    await bookings.holdUnits(row, [unit], CELL_SLOT, null);
    taken.push(row);
  }
  return taken;
}

/** The venue cancels a booking: its status and its cells go, as the real cancel does. */
async function cancel(bookings: FakeVenueBookingStore, bookingId: string) {
  // A cancelled booking blocks no capacity (`venue_bookings_capacity_check`).
  await bookings.update(bookingId, { status: 'cancelled', capacityBlocked: false });
  await bookings.releaseCells(bookingId);
}

const at = (minutes: number) => new Date(NOW.getTime() + minutes * MINUTE);

describe('VenueWaitlistService (TASK-243n)', () => {
  it('two organizers wait; a cancellation offers the lane to the first; unclaimed, it passes to the second', async () => {
    const { service, bookings, line, notifications, queues } = setup();
    const [first] = await fullSlot(bookings);

    const joined = await service.join(ORGANIZER, EVENT, at(0));
    expect(joined.entry).toMatchObject({ status: 'waiting', position: 1, unitsRequested: 1 });
    const second = await service.join(SECOND_ORGANIZER, OTHER_EVENT, at(1));
    expect(second.entry).toMatchObject({ status: 'waiting', position: 2 });

    // Nothing freed: nobody is offered anything.
    expect((await service.pass(VENUE, at(2))).offered).toEqual([]);

    await cancel(bookings, first!.id);
    const pass = await service.pass(VENUE, at(3));
    expect(pass.offered).toHaveLength(1);
    expect(line.status(EVENT)).toBe('offered');
    expect(line.status(OTHER_EVENT)).toBe('waiting');
    // The lane is held for the first organizer's event for the claim window.
    const offer = await bookings.findActiveForEvent(EVENT);
    expect(offer).toMatchObject({ status: 'held' });
    expect(offer?.holdExpiresAt?.getTime()).toBe(at(3 + CLAIM_MINUTES).getTime());
    expect((await bookings.unitIdsFor([offer!.id])).get(offer!.id)).toEqual([LANE_1.id]);
    // Told once, keyed on the entry, and the window is timed.
    expect(notifications.trigger).toHaveBeenCalledTimes(1);
    expect(notifications.trigger).toHaveBeenCalledWith(
      expect.objectContaining({
        templateKey: 'events.venue_waitlist_offer',
        recipients: [{ userId: ORGANIZER }],
        idempotencyKey: `venue-waitlist-offer:${joined.entry!.id}`,
      }),
    );
    expect(queues.add).toHaveBeenCalledWith(
      'restaurant',
      'venue-waitlist-offer-expiry',
      expect.objectContaining({ businessId: VENUE, entryId: joined.entry!.id }),
      expect.objectContaining({
        idempotencyKey: `venue-waitlist-offer:${joined.entry!.id}:${at(3 + CLAIM_MINUTES).toISOString()}`,
      }),
    );
    // A second pass inside the window changes nothing and tells nobody again.
    expect((await service.pass(VENUE, at(10))).offered).toEqual([]);
    expect(notifications.trigger).toHaveBeenCalledTimes(1);

    // The window closes unclaimed: the lane passes to the second organizer.
    const lapsed = await service.pass(VENUE, at(3 + CLAIM_MINUTES));
    expect(lapsed.ended).toEqual([{ entryId: joined.entry!.id, status: 'lapsed' }]);
    expect(line.status(EVENT)).toBe('lapsed');
    expect(line.status(OTHER_EVENT)).toBe('offered');
    expect((await bookings.findById(offer!.id))?.status).toBe('expired');
    const passed = await bookings.findActiveForEvent(OTHER_EVENT);
    expect((await bookings.unitIdsFor([passed!.id])).get(passed!.id)).toEqual([LANE_1.id]);
    expect(notifications.trigger).toHaveBeenLastCalledWith(
      expect.objectContaining({ recipients: [{ userId: SECOND_ORGANIZER }] }),
    );
  });

  it('never offers a lane that is still held', async () => {
    const { service, bookings, line } = setup();
    const [first] = await fullSlot(bookings);
    await service.join(ORGANIZER, EVENT, at(0));
    // The cancelled booking's lane is taken at once by somebody's live hold.
    await cancel(bookings, first!.id);
    const hold = await bookings.insertHold(
      {
        eventId: HOLDER_EVENT,
        businessId: VENUE,
        slotStart: START,
        slotEnd: new Date(START.getTime() + 2 * HOUR),
        partySize: 4,
        preorder: [],
      },
      at(20),
    );
    await bookings.holdUnits(hold, [LANE_1], CELL_SLOT, at(20));

    expect((await service.pass(VENUE, at(5))).offered).toEqual([]);
    expect(line.status(EVENT)).toBe('waiting');
    // Once that hold lapses unconfirmed, the lane is offered.
    expect((await service.pass(VENUE, at(20))).offered).toHaveLength(1);
    expect(line.status(EVENT)).toBe('offered');
  });

  it('passes over an entry that needs more lanes than freed, keeping its place', async () => {
    const { service, bookings, line } = setup();
    const [first] = await fullSlot(bookings);
    await service.join(ORGANIZER, EVENT, at(0));
    await service.join(SECOND_ORGANIZER, OTHER_EVENT, at(1));
    line.rows[0] = { ...line.rows[0]!, unitsRequested: 2 };

    await cancel(bookings, first!.id);
    await service.pass(VENUE, at(2));
    expect(line.status(EVENT)).toBe('waiting');
    expect(line.status(OTHER_EVENT)).toBe('offered');
    expect((await service.view(ORGANIZER, EVENT, at(2))).entry?.position).toBe(1);
  });

  it('claiming makes the offer the event’s hold for the hold window and opens its payment', async () => {
    const { service, bookings, line, payments } = setup();
    const [first] = await fullSlot(bookings);
    await service.join(ORGANIZER, EVENT, at(0));
    await cancel(bookings, first!.id);
    await service.pass(VENUE, at(1));

    const view = await service.claim(ORGANIZER, EVENT, at(2));
    expect(view.entry?.status).toBe('claimed');
    expect(line.status(EVENT)).toBe('claimed');
    const hold = await bookings.findActiveForEvent(EVENT);
    // max(the offer's deadline at 16, now + 10 minutes at 12).
    expect(hold?.holdExpiresAt?.getTime()).toBe(at(1 + CLAIM_MINUTES).getTime());
    expect(payments.openFor).toHaveBeenCalledTimes(1);
    // A claimed offer is not passed on when its old window would have closed.
    expect((await service.pass(VENUE, at(1 + CLAIM_MINUTES - 1))).ended).toEqual([]);
    await expect(service.claim(ORGANIZER, EVENT, at(3))).rejects.toMatchObject({
      refusal: 'no_offer',
    });
  });

  it('a claim after the window is refused and the lane goes on down the line', async () => {
    const { service, bookings, line } = setup();
    const [first] = await fullSlot(bookings);
    await service.join(ORGANIZER, EVENT, at(0));
    await service.join(SECOND_ORGANIZER, OTHER_EVENT, at(1));
    await cancel(bookings, first!.id);
    await service.pass(VENUE, at(2));

    await expect(service.claim(ORGANIZER, EVENT, at(2 + CLAIM_MINUTES))).rejects.toBeInstanceOf(
      VenueWaitlistRefusedError,
    );
    expect(line.status(EVENT)).toBe('lapsed');
    await service.pass(VENUE, at(2 + CLAIM_MINUTES));
    expect(line.status(OTHER_EVENT)).toBe('offered');
  });

  it('leaving with an offer gives the lanes back and offers them to the next at once', async () => {
    const { service, bookings, line } = setup();
    const [first] = await fullSlot(bookings);
    await service.join(ORGANIZER, EVENT, at(0));
    await service.join(SECOND_ORGANIZER, OTHER_EVENT, at(1));
    await cancel(bookings, first!.id);
    await service.pass(VENUE, at(2));
    const offered = await bookings.findActiveForEvent(EVENT);

    const view = await service.leave(ORGANIZER, EVENT, at(3));
    expect(view.entry?.status).toBe('left');
    expect((await bookings.findById(offered!.id))?.status).toBe('cancelled');
    expect(line.status(OTHER_EVENT)).toBe('offered');
    // Leaving again is not an error.
    await expect(service.leave(ORGANIZER, EVENT, at(4))).resolves.toMatchObject({
      entry: { status: 'left' },
    });
  });

  it('closes an entry whose event moved, and makes no offer while the flag is off', async () => {
    const { service, bookings, line } = setup({ flagOn: true });
    const [first] = await fullSlot(bookings);
    await service.join(ORGANIZER, EVENT, at(0));
    line.rows[0] = { ...line.rows[0]!, slotStart: new Date(START.getTime() - HOUR) };
    await cancel(bookings, first!.id);
    const pass = await service.pass(VENUE, at(1));
    expect(pass.ended).toEqual([{ entryId: line.rows[0]!.id, status: 'closed' }]);

    const off = setup({ flagOn: false });
    const [freed] = await fullSlot(off.bookings);
    off.line.rows.push({
      ...line.rows[0]!,
      slotStart: START,
      status: 'waiting',
      endedAt: null,
    });
    await cancel(off.bookings, freed!.id);
    expect((await off.service.pass(VENUE, at(1))).offered).toEqual([]);
    expect(off.line.status(EVENT)).toBe('waiting');
  });

  it('refuses a join while off, while a lane is free, for a slot not held instantly, and twice', async () => {
    await expect(
      setup({ flagOn: false }).service.join(ORGANIZER, EVENT, at(0)),
    ).rejects.toMatchObject({ refusal: 'off' });
    await expect(
      setup({ holdRefusal: null }).service.join(ORGANIZER, EVENT, at(0)),
    ).rejects.toMatchObject({ refusal: 'available' });
    await expect(
      setup({ holdRefusal: 'notice' }).service.join(ORGANIZER, EVENT, at(0)),
    ).rejects.toMatchObject({ refusal: 'not_waitable' });

    const { service, bookings } = setup();
    // The hold says unit_taken, but a lane is in fact free under the lock.
    await expect(service.join(ORGANIZER, EVENT, at(0))).rejects.toMatchObject({
      refusal: 'available',
    });
    await fullSlot(bookings);
    await service.join(ORGANIZER, EVENT, at(0));
    await expect(service.join(ORGANIZER, EVENT, at(1))).rejects.toMatchObject({
      refusal: 'already_waiting',
    });
    const view = await service.view(ORGANIZER, EVENT, at(1));
    expect(view).toMatchObject({ joinable: false, refusal: null, claimMinutes: CLAIM_MINUTES });
  });

  it('is the organizer’s alone', async () => {
    const { service } = setup();
    await expect(service.view(SECOND_ORGANIZER, EVENT, at(0))).rejects.toBeInstanceOf(
      VenueBookingRejectedError,
    );
    await expect(service.join(SECOND_ORGANIZER, EVENT, at(0))).rejects.toBeInstanceOf(
      VenueBookingRejectedError,
    );
  });
});
