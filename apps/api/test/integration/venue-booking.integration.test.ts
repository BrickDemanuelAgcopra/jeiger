/**
 * Venue bookings against a real PostgreSQL (`EVT-4`, `RST-4`; PDD §8.5; P44).
 *
 * The unit specs prove the rules over a fake store; this proves what a fake can
 * only imitate:
 *
 * 1. **The capacity race.** Two acceptances for overlapping slots at a venue
 *    with room for one of them, run concurrently through the real
 *    `VenueBookingService.decide` transaction — exactly one is accepted and the
 *    other is refused with `capacity`. Without `pg_advisory_xact_lock` both
 *    transactions would count zero places held and both would commit.
 * 2. **`placesHeld`'s overlap SQL**: half-open slots, accepted rows only, other
 *    venues ignored, the booking itself excluded.
 * 3. **The migration's invariants**: one active booking per event (`23505`),
 *    `capacity_blocked` exactly while accepted, a slot that runs forwards, a
 *    proposed slot present as a pair, one theme notice per event per business.
 * 4. The migration goes back down.
 */

import { DataSource, QueryFailedError } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateVenueBookings1789002600000 } from '../../src/migrations/1789002600000-CreateVenueBookings.js';
import { VenueBookingRejectedError } from '../../src/modules/restaurant/venue-booking-errors.js';
import { VenueBookingEvents } from '../../src/modules/restaurant/venue-booking.events.js';
import { VenueBookingService } from '../../src/modules/restaurant/venue-booking.service.js';
import { VenueBookingStore } from '../../src/modules/restaurant/venue-booking.store.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const VENUE = 'dddddddd-0000-4000-8000-00000000d001';
const OTHER_VENUE = 'dddddddd-0000-4000-8000-00000000d002';
const MANAGER = 'aaaaaaaa-0000-4000-8000-00000000a002';
const EVENTS = [
  'eeeeeeee-0000-4000-8000-00000000e001',
  'eeeeeeee-0000-4000-8000-00000000e002',
  'eeeeeeee-0000-4000-8000-00000000e003',
] as const;
const START = new Date('2030-06-07T19:00:00.000Z');
const HOUR = 3_600_000;

async function sqlState(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
    return '';
  } catch (error) {
    if (error instanceof QueryFailedError) {
      return (error.driverError as { code?: string }).code ?? '';
    }
    throw error;
  }
}

describe('venue bookings', () => {
  let dataSource: DataSource;
  let store: VenueBookingStore;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    const runner = dataSource.createQueryRunner();
    try {
      await new CreateVenueBookings1789002600000().up(runner);
    } finally {
      await runner.release();
    }
  }, 180_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE venue_bookings, venue_theme_notices');
    store = new VenueBookingStore(dataSource);
  });

  const request = (
    eventId: string,
    overrides: { start?: Date; hours?: number; party?: number; venue?: string } = {},
  ) => {
    const start = overrides.start ?? START;
    return store.insert({
      eventId,
      businessId: overrides.venue ?? VENUE,
      slotStart: start,
      slotEnd: new Date(start.getTime() + (overrides.hours ?? 2) * HOUR),
      partySize: overrides.party ?? 10,
      preorder: [
        {
          productId: 'cccccccc-0000-4000-8000-00000000c001',
          name: 'Negroni',
          quantity: 1,
          unitPriceMinor: 1200,
          currency: 'GBP',
        },
      ],
    });
  };

  /**
   * A store whose **first** `placesHeld` waits before answering, so the first
   * acceptance holds its transaction open between counting and writing. That is
   * the window a race needs: without the venue lock, the second acceptance
   * counts inside it, sees nothing held, and both commit. With the lock, the
   * second waits in `lockVenue` until the first has committed.
   */
  class PausingStore extends VenueBookingStore {
    private paused = false;

    override async placesHeld(
      ...args: Parameters<VenueBookingStore['placesHeld']>
    ): Promise<number> {
      const held = await super.placesHeld(...args);
      if (!this.paused) {
        this.paused = true;
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
      return held;
    }
  }

  /** The real service, with a venue of `capacity` and every outward seam quiet. */
  function serviceWith(capacity: number, bookings: VenueBookingStore = store): VenueBookingService {
    const venues = {
      bookingProfile: async (id: string) => ({
        id,
        name: 'The Old Hall',
        bookable: true,
        capacity,
        availability: null,
        timezone: 'Europe/London',
      }),
    };
    return new VenueBookingService(
      dataSource,
      bookings,
      new VenueBookingEvents({ publish: async () => ({}) } as never),
      { factsFor: async () => undefined, titlesFor: async () => new Map() },
      {
        openSystemThread: async () => ({ conversationId: 'x', created: false }),
        postSystemLine: async () => undefined,
        businessTeam: async () => [],
        // P84b · `INB-1`: on the port, written by `modules/services` alone.
        setAiSummary: async () => undefined,
      },
      venues as never,
      { getPublic: async () => undefined } as never,
      { trigger: async () => ({}) } as never,
      { get: async () => false } as never,
      { notify: async () => 0 } as never,
      { assignmentsAt: async () => [], can: async () => false } as never,
      // P81's reservations share the room; this suite's schema has none, so none hold it.
      { reservationHoldings: async () => [] } as never,
      // Nor has it P97a's floor, so nobody is seated without a reservation.
      { openPartySeatings: async () => [] } as never,
    );
  }

  describe('the capacity race', () => {
    it('accepts exactly one of two concurrent overlapping acceptances that cannot both fit', async () => {
      const service = serviceWith(40, new PausingStore(dataSource));
      const a = await request(EVENTS[0], { party: 30 });
      const b = await request(EVENTS[1], { party: 30, start: new Date(START.getTime() + HOUR) });

      const first = service.decide(VENUE, a.id, 'accept', {}, MANAGER);
      // Start the second while the first is inside its paused count.
      await new Promise((resolve) => setTimeout(resolve, 100));
      const second = service.decide(VENUE, b.id, 'accept', {}, MANAGER);
      const outcomes = await Promise.allSettled([first, second]);

      const accepted = outcomes.filter((outcome) => outcome.status === 'fulfilled');
      const refused = outcomes.filter(
        (outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected',
      );
      expect(accepted).toHaveLength(1);
      expect(refused).toHaveLength(1);
      expect(refused[0]?.reason).toBeInstanceOf(VenueBookingRejectedError);
      expect(refused[0]?.reason).toMatchObject({ reason: 'capacity' });

      const rows = await dataSource.query<{ status: string; capacity_blocked: boolean }[]>(
        `SELECT status, capacity_blocked FROM venue_bookings ORDER BY status`,
      );
      expect(rows).toEqual([
        { status: 'accepted', capacity_blocked: true },
        { status: 'requested', capacity_blocked: false },
      ]);
    });

    it('lets both through when they fit together', async () => {
      const service = serviceWith(60);
      const a = await request(EVENTS[0], { party: 30 });
      const b = await request(EVENTS[1], { party: 30 });

      const outcomes = await Promise.allSettled([
        service.decide(VENUE, a.id, 'accept', {}, MANAGER),
        service.decide(VENUE, b.id, 'accept', {}, MANAGER),
      ]);
      expect(outcomes.map((outcome) => outcome.status)).toEqual(['fulfilled', 'fulfilled']);
    });

    it('releases the places when the accepted booking is withdrawn', async () => {
      const service = serviceWith(40);
      const a = await request(EVENTS[0], { party: 40 });
      const b = await request(EVENTS[1], { party: 10 });
      await service.decide(VENUE, a.id, 'accept', {}, MANAGER);
      await expect(service.decide(VENUE, b.id, 'accept', {}, MANAGER)).rejects.toMatchObject({
        reason: 'capacity',
      });

      await service.cancelForEvent(EVENTS[0], 'the event was cancelled', null);

      await expect(service.decide(VENUE, b.id, 'accept', {}, MANAGER)).resolves.toMatchObject({
        status: 'accepted',
      });
    });
  });

  describe('placesHeld', () => {
    it('counts accepted, overlapping bookings at this venue, excluding the one asked about', async () => {
      const accept = async (id: string) =>
        dataSource.query(
          `UPDATE venue_bookings SET status = 'accepted', capacity_blocked = true WHERE id = $1`,
          [id],
        );
      const overlapping = await request(EVENTS[0], { party: 12 });
      const backToBack = await request(EVENTS[1], {
        party: 7,
        start: new Date(START.getTime() + 2 * HOUR),
      });
      const elsewhere = await request(EVENTS[2], { party: 9, venue: OTHER_VENUE });
      await request('eeeeeeee-0000-4000-8000-00000000e004', { party: 100 }); // requested
      await accept(overlapping.id);
      await accept(backToBack.id);
      await accept(elsewhere.id);

      const end = new Date(START.getTime() + 2 * HOUR);
      expect(await store.placesHeld(VENUE, START, end, null)).toBe(12);
      expect(await store.placesHeld(VENUE, START, end, overlapping.id)).toBe(0);
      expect(await store.placesHeld(VENUE, START, new Date(end.getTime() + 1), null)).toBe(19);
      expect(
        Object.fromEntries(await store.placesHeldByVenue([VENUE, OTHER_VENUE], START, end)),
      ).toEqual({ [VENUE]: 12, [OTHER_VENUE]: 9 });
    });
  });

  describe('the migration’s invariants', () => {
    it('allows one active booking per event, and a new one once the first is closed', async () => {
      const first = await request(EVENTS[0]);
      expect(await sqlState(() => request(EVENTS[0]))).toBe('23505');

      await dataSource.query(`UPDATE venue_bookings SET status = 'declined' WHERE id = $1`, [
        first.id,
      ]);
      expect(await sqlState(() => request(EVENTS[0]))).toBe('');
    });

    it('holds capacity_blocked true exactly while accepted', async () => {
      const booking = await request(EVENTS[0]);
      expect(
        await sqlState(() =>
          dataSource.query(`UPDATE venue_bookings SET status = 'accepted' WHERE id = $1`, [
            booking.id,
          ]),
        ),
      ).toBe('23514');
      expect(
        await sqlState(() =>
          dataSource.query(`UPDATE venue_bookings SET capacity_blocked = true WHERE id = $1`, [
            booking.id,
          ]),
        ),
      ).toBe('23514');
    });

    it('refuses a backwards slot, an empty party, half a proposal and an unknown status', async () => {
      const booking = await request(EVENTS[0]);
      const update = (sql: string) => sqlState(() => dataSource.query(sql, [booking.id]));

      expect(await update(`UPDATE venue_bookings SET slot_end = slot_start WHERE id = $1`)).toBe(
        '23514',
      );
      expect(await update(`UPDATE venue_bookings SET party_size = 0 WHERE id = $1`)).toBe('23514');
      expect(
        await update(`UPDATE venue_bookings SET proposed_slot_start = now() WHERE id = $1`),
      ).toBe('23514');
      expect(await update(`UPDATE venue_bookings SET status = 'maybe' WHERE id = $1`)).toBe(
        '23514',
      );
    });

    it('stores the pre-order as JSON and reads it back', async () => {
      const booking = await request(EVENTS[0]);
      expect((await store.findById(booking.id))?.preorder).toEqual([
        {
          productId: 'cccccccc-0000-4000-8000-00000000c001',
          name: 'Negroni',
          quantity: 1,
          unitPriceMinor: 1200,
          currency: 'GBP',
        },
      ]);
    });

    it('records one theme notice per event per business', async () => {
      const notice = {
        eventId: EVENTS[0],
        businessId: OTHER_VENUE,
        productIds: ['cccccccc-0000-4000-8000-00000000c002'],
      };
      const first = await store.insertNotice(notice);
      expect(first).toMatch(/^[0-9a-f-]{36}$/u);
      expect(await store.insertNotice(notice)).toBeNull();
    });

    it('forgets a decider and keeps the decision', async () => {
      const booking = await request(EVENTS[0]);
      await dataSource.query(
        `UPDATE venue_bookings SET status = 'declined', decided_by = $2, decided_at = now() WHERE id = $1`,
        [booking.id, MANAGER],
      );
      const changed = await dataSource.transaction(async (manager) =>
        store.forgetDecider(MANAGER, manager),
      );
      expect(changed).toBe(1);
      expect(await store.findById(booking.id)).toMatchObject({
        status: 'declined',
        decidedBy: null,
      });
    });

    it('goes back down', async () => {
      const runner = dataSource.createQueryRunner();
      try {
        await new CreateVenueBookings1789002600000().down(runner);
        const tables = await dataSource.query<{ table_name: string }[]>(
          `SELECT table_name FROM information_schema.tables WHERE table_name LIKE 'venue_%'`,
        );
        expect(tables).toEqual([]);
        await new CreateVenueBookings1789002600000().up(runner);
      } finally {
        await runner.release();
      }
    });
  });
});
