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

import { venueExtensionClashes } from '@jeiger/contracts';
import { DataSource, QueryFailedError } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateVenueBookings1789002600000 } from '../../src/migrations/1789002600000-CreateVenueBookings.js';
import { VenueCellHolds1789013010000 } from '../../src/migrations/1789013010000-VenueCellHolds.js';
import { VenueBookingHolds1789013030000 } from '../../src/migrations/1789013030000-VenueBookingHolds.js';
import { VenueBookingPayments1789013050000 } from '../../src/migrations/1789013050000-VenueBookingPayments.js';
import { VenueTeePlaces1789013110000 } from '../../src/migrations/1789013110000-VenueTeePlaces.js';
import { VenueTeePlacesRoute1789013190000 } from '../../src/migrations/1789013190000-VenueTeePlacesRoute.js';
import { VenueBookingExtras1789013130000 } from '../../src/migrations/1789013130000-VenueBookingExtras.js';
import { VenueBookingQuotes1789013140000 } from '../../src/migrations/1789013140000-VenueBookingQuotes.js';
import { VenueQuoteShotgun1789013220000 } from '../../src/migrations/1789013220000-VenueQuoteShotgun.js';
import { VenueRainChecks1789013150000 } from '../../src/migrations/1789013150000-VenueRainChecks.js';
import { VenueLeagues1789013230000 } from '../../src/migrations/1789013230000-VenueLeagues.js';
import { VenueTournamentBookings1789015110000 } from '../../src/migrations/1789015110000-VenueTournamentBookings.js';
import { VenueTournamentLanes1789015210000 } from '../../src/migrations/1789015210000-VenueTournamentLanes.js';
import { VenueBookingExtensions1789015600000 } from '../../src/migrations/1789015600000-VenueBookingExtensions.js';
import { VenueDynamicPricing1789016300000 } from '../../src/migrations/1789016300000-VenueDynamicPricing.js';
import { VenueWaitlist1789016200000 } from '../../src/migrations/1789016200000-VenueWaitlist.js';
import { VenuePaymentPolicy1789017900000 } from '../../src/migrations/1789017900000-VenuePaymentPolicy.js';
import { VenueManualPayments1789017920000 } from '../../src/migrations/1789017920000-VenueManualPayments.js';
import { VenueBlocks1789017950000 } from '../../src/migrations/1789017950000-VenueBlocks.js';
import { VenueUnitDetails1789017960000 } from '../../src/migrations/1789017960000-VenueUnitDetails.js';
import { VenueRuleConsents1789017970000 } from '../../src/migrations/1789017970000-VenueRuleConsents.js';
import { VenuePromoCodes1789017980000 } from '../../src/migrations/1789017980000-VenuePromoCodes.js';
import { WidenVenueLeagueRefusals1789017990000 } from '../../src/migrations/1789017990000-WidenVenueLeagueRefusals.js';
import type { VenuePricingTerms } from '../../src/modules/business/venue/venue-pricing.service.js';
import { VenueBookingPriceService } from '../../src/modules/restaurant/venue-booking-price.service.js';
import { VenueHoldService } from '../../src/modules/restaurant/venue-hold.service.js';
import { VenueBookingPaymentService } from '../../src/modules/restaurant/venue-booking-payment.service.js';
import { VenueBookingRejectedError } from '../../src/modules/restaurant/venue-booking-errors.js';
import { VenueBookingEvents } from '../../src/modules/restaurant/venue-booking.events.js';
import { VenueBookingExtensionService } from '../../src/modules/restaurant/venue-booking-extension.service.js';
import { VenueBookingExtensionStore } from '../../src/modules/restaurant/venue-booking-extension.store.js';
import { VenueBookingService } from '../../src/modules/restaurant/venue-booking.service.js';
import { VenueBookingStore } from '../../src/modules/restaurant/venue-booking.store.js';
import { VenueLeagueStore } from '../../src/modules/restaurant/venue-league.store.js';
import { VenueTeeStore } from '../../src/modules/restaurant/venue-tee.store.js';
import { VenueWaitlistService } from '../../src/modules/restaurant/venue-waitlist.service.js';
import { VenueWaitlistStore } from '../../src/modules/restaurant/venue-waitlist.store.js';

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

/** The SQLSTATE a database call failed with, or undefined when it succeeded (TASK-241b). */
const sqlstate = async (run: () => Promise<unknown>): Promise<string | undefined> => {
  try {
    await run();
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  }
};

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
      // TASK-241a/b: the units a booking holds and the cells they take.
      await new VenueCellHolds1789013010000().up(runner);
      // TASK-241c: holds.
      await new VenueBookingHolds1789013030000().up(runner);
      // TASK-241d: court payments reference the booking.
      await new VenueBookingPayments1789013050000().up(runner);
      // TASK-243c: a booking's lifecycle frees and keeps its tee-time places.
      await new VenueTeePlaces1789013110000().up(runner);
      // TASK-243j: which nine a booking starts on, and its turn.
      await new VenueTeePlacesRoute1789013190000().up(runner);
      // TASK-243d: the extras a booking took.
      await new VenueBookingExtras1789013130000().up(runner);
      // TASK-243e: a request's quotes.
      await new VenueBookingQuotes1789013140000().up(runner);
      // TASK-243l: a quote's shotgun start.
      await new VenueQuoteShotgun1789013220000().up(runner);
      // TASK-243f: rain checks keyed by the booking.
      await new VenueRainChecks1789013150000().up(runner);
      // TASK-243m: league weeks name their booking; the payment sweep skips them.
      await new VenueLeagues1789013230000().up(runner);
      // TASK-247b: a booking's subject is an event or a tournament.
      await new VenueTournamentBookings1789015110000().up(runner);
      // TASK-247c: a tournament's hold may name lanes and who asked.
      await new VenueTournamentLanes1789015210000().up(runner);
      // TASK-243o: a booking's session extensions.
      await new VenueBookingExtensions1789015600000().up(runner);
      // TASK-243p: an offer's rates and tiers, and the price copied onto a booking.
      await new VenueDynamicPricing1789016300000().up(runner);
      // TASK-243n: the lane waitlist.
      await new VenueWaitlist1789016200000().up(runner);
      // TASK-279: a court payment copies the offer's cancellation policy.
      await new VenuePaymentPolicy1789017900000().up(runner);
      // TASK-282: the QR rail and its proof on court payments.
      await new VenueManualPayments1789017920000().up(runner);
      // TASK-284: the venue's own hours (blocks) take cells as bookings do.
      await new VenueBlocks1789017950000().up(runner);
      // TASK-285: what each court says about itself.
      await new VenueUnitDetails1789017960000().up(runner);
      // TASK-286: the court rules an organizer agreed to.
      await new VenueRuleConsents1789017970000().up(runner);
      // TASK-287: promo codes and the discount a booking took.
      await new VenuePromoCodes1789017980000().up(runner);
      await new WidenVenueLeagueRefusals1789017990000().up(runner);
    } finally {
      await runner.release();
    }
  }, 180_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeEach(async () => {
    await dataSource.query(
      // CASCADE: every later venue table (tee places, extras, quotes, rain checks, tournament holds)
      // references venue_bookings, and TRUNCATE refuses one left out of the list.
      'TRUNCATE venue_waitlist_entries, venue_booking_prices, venue_offer_pricing, venue_booking_extensions, venue_league_weeks, venue_leagues, venue_booking_payments, venue_cell_holds, venue_booking_units, venue_bookings, venue_theme_notices CASCADE',
    );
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
      // TASK-241a: courts and the venue_units flag, off unless a test says otherwise.
      { unitsOf: async () => [] } as never,
      { isOn: async () => false } as never,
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

  /*
   * TASK-241a/b (`RST-5`, ADR-180 §2): `venue_cell_holds_no_overlap` refuses a
   * cell held twice over overlapping half-open slots — the rule a gym used as a
   * full court, two halves and four pickleball courts depends on.
   */
  describe('the cell exclusion constraint', () => {
    const GYM = '22222222-0000-4000-8000-000000000001';
    const HALF_A = {
      id: '33333333-0000-4000-8000-00000000000a',
      spaceId: GYM,
      cellBase: 5,
      cells: [1, 2],
    };
    const PB_1 = {
      id: '33333333-0000-4000-8000-0000000000b1',
      spaceId: GYM,
      cellBase: 5,
      cells: [1],
    };
    const PB_3 = {
      id: '33333333-0000-4000-8000-0000000000b3',
      spaceId: GYM,
      cellBase: 5,
      cells: [3],
    };

    const hold = async (
      booking: { id: string; businessId: string },
      units: (typeof HALF_A)[],
      slot: { start: Date; end: Date },
      expiresAt: Date | null = null,
    ) =>
      dataSource.transaction(async (manager) =>
        store.holdUnits(booking, units, slot, expiresAt, manager),
      );

    it('refuses a unit sharing a cell over an overlapping slot (23P01)', async () => {
      const a = await request(EVENTS[0]);
      const b = await request(EVENTS[1]);
      const slot = { start: START, end: new Date(START.getTime() + HOUR) };
      await hold(a, [HALF_A], slot);
      expect(await sqlstate(() => hold(b, [PB_1], slot))).toBe('23P01');
      // A cell the half court does not cover is free.
      await hold(b, [PB_3], slot);
      expect(await store.unitIdsFor([a.id, b.id])).toEqual(
        new Map([
          [a.id, [HALF_A.id]],
          [b.id, [PB_3.id]],
        ]),
      );
    });

    it('lets back-to-back slots share a cell (half-open)', async () => {
      const a = await request(EVENTS[0]);
      const b = await request(EVENTS[1]);
      await hold(a, [PB_1], { start: START, end: new Date(START.getTime() + HOUR) });
      await hold(b, [PB_1], {
        start: new Date(START.getTime() + HOUR),
        end: new Date(START.getTime() + 2 * HOUR),
      });
      const holds = await store.cellHolds(
        VENUE,
        START,
        new Date(START.getTime() + 2 * HOUR),
        START,
      );
      expect(holds).toHaveLength(2);
    });

    it('frees the cells on release, and a lapsed hold once deleted', async () => {
      const a = await request(EVENTS[0]);
      const b = await request(EVENTS[1]);
      const slot = { start: START, end: new Date(START.getTime() + HOUR) };
      const lapsed = new Date(START.getTime() - HOUR);
      await hold(a, [PB_1], slot, lapsed);

      // Still in the table, so still refused, until it is deleted — the
      // constraint cannot see the clock.
      expect(await sqlstate(() => hold(b, [PB_1], slot))).toBe('23P01');
      expect(await store.cellHolds(VENUE, slot.start, slot.end, START)).toEqual([]);
      await dataSource.transaction(async (manager) =>
        store.deleteLapsedHolds(VENUE, START, manager),
      );
      await hold(b, [PB_1], slot);

      await dataSource.transaction(async (manager) => store.releaseCells(b.id, manager));
      expect(await store.cellHolds(VENUE, slot.start, slot.end, START)).toEqual([]);
    });

    it('TASK-241c: a hold needs a deadline, and counts as the event’s standing booking', async () => {
      const a = await request(EVENTS[0]);
      expect(
        await sqlstate(() =>
          dataSource.query(`UPDATE venue_bookings SET status = 'held' WHERE id = $1`, [a.id]),
        ),
      ).toBe('23514');
      await dataSource.query(
        `UPDATE venue_bookings SET status = 'held', hold_expires_at = now() + interval '10 minutes'
          WHERE id = $1`,
        [a.id],
      );
      // A request for the same event while the hold stands is the second standing booking.
      expect(await sqlstate(() => request(EVENTS[0]))).toBe('23505');
      // Written `expired`, it no longer stands.
      await dataSource.transaction(async (manager) =>
        store.expireLapsedHolds(EVENTS[0], new Date(Date.now() + 3_600_000), manager),
      );
      expect((await store.findById(a.id))?.status).toBe('expired');
      await request(EVENTS[0]);
    });

    it('refuses an empty or closed slot range', async () => {
      const a = await request(EVENTS[0]);
      expect(
        await sqlstate(() =>
          dataSource.query(
            `INSERT INTO venue_cell_holds (booking_id, business_id, space_id, cell, cell_key, slot)
             VALUES ($1, $2, $3, 1, int8range(1, 2), tstzrange($4, $4, '[]'))`,
            [a.id, VENUE, GYM, START],
          ),
        ),
      ).toBe('23514');
    });
  });

  /**
   * TASK-243m (`RST-6`): league billing's SQL — the weeks' claims, the charge
   * schedule's reads, one league per series, and the facility payment's
   * "withdraw unpaid" pass leaving a league week standing.
   */
  describe('league weeks', () => {
    const ORGANIZER = 'aaaaaaaa-0000-4000-8000-00000000a001';
    const TYPE = '11111111-0000-4000-8000-000000000001';
    const SERIES = '22222222-0000-4000-8000-000000000001';
    const NOW = new Date('2030-06-01T12:00:00.000Z');
    const DAY = 24 * HOUR;

    async function accepted(eventId: string, start: Date = START) {
      const booking = await request(eventId, { start });
      await dataSource.query(
        `UPDATE venue_bookings SET status = 'accepted', capacity_blocked = true WHERE id = $1`,
        [booking.id],
      );
      return booking;
    }

    async function duePayment(booking: { id: string; eventId: string | null }, dueAt: Date) {
      await dataSource.query(
        `INSERT INTO venue_booking_payments
           (booking_id, event_id, business_id, payer_user_id, units, duration_min,
            unit_price_minor, amount_minor, currency, slot_start, slot_end, due_at)
         VALUES ($1, $2, $3, $4, 2, 120, 2000, 8000, 'USD', $5, $6, $7)`,
        [
          booking.id,
          booking.eventId,
          VENUE,
          ORGANIZER,
          START,
          new Date(START.getTime() + 2 * HOUR),
          dueAt,
        ],
      );
    }

    const newLeague = async (leagues: VenueLeagueStore) =>
      leagues.insertLeague({
        seriesId: SERIES,
        businessId: VENUE,
        organizerUserId: ORGANIZER,
        venueTypeId: TYPE,
        weeks: 2,
        chargeLeadHours: 72,
        retryHours: [24, 48],
      });

    it('is one league per series that is not cancelled, and a week is written once', async () => {
      const leagues = new VenueLeagueStore(dataSource);
      const league = await newLeague(leagues);
      expect(league).toMatchObject({ status: 'active', weeks: 2, retryHours: [24, 48] });
      expect(await sqlstate(async () => newLeague(leagues))).toBe('23505');

      const chargeAt = new Date(START.getTime() - 72 * HOUR);
      const weeks = [{ weekNo: 1, eventId: EVENTS[0], startsAt: START, chargeAt }];
      await leagues.insertWeeks(league.id, weeks);
      await leagues.insertWeeks(league.id, weeks);
      expect(await leagues.weeksOf(league.id)).toHaveLength(1);
      expect(await leagues.leaguesMissingWeeks(10)).toHaveLength(1);
      expect(await leagues.chargeAtFor(EVENTS[0])).toEqual(chargeAt);

      await dataSource.transaction(async (manager) =>
        leagues.cancelLeague(league.id, ORGANIZER, NOW, manager),
      );
      // Cancelled: its weeks are no league's to charge, and the series may start another.
      expect(await leagues.chargeAtFor(EVENTS[0])).toBeNull();
      expect((await newLeague(leagues)).status).toBe('active');
      expect((await leagues.forSeries(SERIES))?.status).toBe('active');
    });

    it('claims a week once, books it, charges it on schedule and leaves it unpaid when spent', async () => {
      const leagues = new VenueLeagueStore(dataSource);
      const league = await newLeague(leagues);
      const chargeAt = new Date(START.getTime() - 72 * HOUR);
      await leagues.insertWeeks(league.id, [
        { weekNo: 1, eventId: EVENTS[0], startsAt: START, chargeAt },
        { weekNo: 2, eventId: EVENTS[1], startsAt: new Date(START.getTime() + 7 * DAY), chargeAt },
      ]);
      const [week] = await leagues.weeksToBook(NOW, 10);
      const lease = new Date(NOW.getTime() + 15 * 60_000);
      expect(await leagues.claimToBook(week!.id, lease, NOW)).toBe(true);
      expect(await leagues.claimToBook(week!.id, lease, NOW)).toBe(false);
      expect((await leagues.weeksToBook(NOW, 10)).map((row) => row.eventId)).toEqual([EVENTS[1]]);

      const booking = await accepted(EVENTS[0]);
      await duePayment(booking, chargeAt);
      await leagues.setBooked(week!.id, booking.id, chargeAt, NOW);
      const second = (await leagues.weeksOf(league.id))[1]!;
      await leagues.setRefused(second.id, 'unit_taken', NOW);

      // Not before its instant; due at it; a second claim in the same run is refused.
      expect(await leagues.weeksToCharge(new Date(chargeAt.getTime() - 1), 10)).toEqual([]);
      const due = await leagues.weeksToCharge(chargeAt, 10);
      expect(due.map((row) => row.eventId)).toEqual([EVENTS[0]]);
      expect(due[0]).toMatchObject({
        bookingStatus: 'accepted',
        paymentStatus: 'due',
        amountMinor: 8000,
        currency: 'USD',
      });
      // A charge lease runs from the claim's own instant, as the sweep takes one.
      const chargeLease = new Date(chargeAt.getTime() + 15 * 60_000);
      expect(await leagues.claimToCharge(week!.id, chargeLease, chargeAt)).toBe(true);
      expect(await leagues.claimToCharge(week!.id, chargeLease, chargeAt)).toBe(false);

      await leagues.setFailed(week!.id, 'card_declined', 3, null, chargeAt);
      expect(await leagues.weeksToCharge(new Date(START.getTime() + 30 * DAY), 10)).toEqual([]);
      const [unpaid] = await leagues.weeksOf(league.id);
      expect(unpaid).toMatchObject({
        attempts: 3,
        nextAttemptAt: null,
        lastFailure: 'card_declined',
      });

      // Every week has started with nothing left to try: the league is over.
      expect(await leagues.leaguesToEnd(new Date(START.getTime() + 8 * DAY), 10)).toEqual([
        league.id,
      ]);
      expect(await leagues.leaguesToEnd(NOW, 10)).toEqual([]);
    });

    it('the facility payment never withdraws a league week left unpaid', async () => {
      const leagues = new VenueLeagueStore(dataSource);
      const league = await newLeague(leagues);
      const past = new Date(Date.now() - HOUR);
      const leagueBooking = await accepted(EVENTS[0]);
      const plainBooking = await accepted(EVENTS[1], new Date(START.getTime() + 4 * HOUR));
      await duePayment(leagueBooking, past);
      await duePayment(plainBooking, past);
      await leagues.insertWeeks(league.id, [
        { weekNo: 1, eventId: EVENTS[0], startsAt: START, chargeAt: past },
      ]);
      const [week] = await leagues.weeksOf(league.id);
      await leagues.setBooked(week!.id, leagueBooking.id, past, new Date());

      const cancelForEvent = vi.fn();
      const payments = new VenueBookingPaymentService(
        dataSource,
        store,
        { confirmHold: vi.fn(), cancelForEvent } as never,
        { factsFor: async () => undefined, titlesFor: async () => new Map() } as never,
        {} as never,
        { isOn: async () => true } as never,
        { get: async () => 24 } as never,
        { checkout: vi.fn(), refund: vi.fn(), reconcile: vi.fn() } as never,
        { findById: async () => null } as never,
        { resolveFee: async () => ({ feeAmount: 0, row: null }) } as never,
        { payableAccount: async () => null } as never,
        { createTransfer: vi.fn() } as never,
      );
      await payments.sweep(new Date(), 50);

      expect(cancelForEvent).toHaveBeenCalledTimes(1);
      expect(cancelForEvent).toHaveBeenCalledWith(EVENTS[1], expect.any(String), null);
      const rows = await dataSource.query<{ booking_id: string; status: string }[]>(
        `SELECT booking_id, status FROM venue_booking_payments`,
      );
      expect(new Map(rows.map((row) => [row.booking_id, row.status]))).toEqual(
        new Map([
          [leagueBooking.id, 'due'],
          [plainBooking.id, 'void'],
        ]),
      );
    });
  });

  /*
   * TASK-241d (`EVT-22`, ADR-180 §5): the organizer prepays the court. The
   * payment's terms are fixed on its row at opening, one row per booking; a
   * succeeded charge pays it and confirms a hold; money for a booking that no
   * longer stands is refunded; a cancellation refunds only before the cut-off.
   */
  describe('the facility payment', () => {
    const ORGANIZER = 'aaaaaaaa-0000-4000-8000-00000000a001';
    const TYPE = '11111111-0000-4000-8000-000000000001';
    const TX = '99999999-0000-4000-8000-000000000001';

    function paymentsWith(options: { ledgerStatus?: string; cutoff?: number | null } = {}) {
      const confirmHold = vi.fn(async (row: { id: string }) => ({ ...row, status: 'accepted' }));
      const refund = vi.fn(async () => ({
        refundTransactionId: TX.replace('9999', '8888'),
        amount: 0,
      }));
      const service = new VenueBookingPaymentService(
        dataSource,
        store,
        { confirmHold, cancelForEvent: vi.fn() } as never,
        {
          factsFor: async (eventId: string) => ({
            eventId,
            organizerUserId: ORGANIZER,
            venueSetupTypeId: TYPE,
            unitsRequested: 2,
          }),
          titlesFor: async () => new Map(),
        } as never,
        {
          courtPrice: async () => ({
            unitPriceMinor: 2000,
            currency: 'GBP',
            cancelCutoffHours: options.cutoff === undefined ? 24 : options.cutoff,
          }),
        } as never,
        { isOn: async () => true } as never,
        { get: async () => 24 } as never,
        { checkout: vi.fn(), refund } as never,
        {
          findById: async () => ({ id: TX, status: options.ledgerStatus ?? 'succeeded' }),
        } as never,
        { resolveFee: async () => ({ feeAmount: 300, row: null }) } as never,
        { payableAccount: async () => null } as never,
        { createTransfer: vi.fn() } as never,
      );
      return { service, confirmHold, refund };
    }

    async function held(eventId: string) {
      const booking = await request(eventId, { hours: 1.5 });
      await dataSource.query(
        `UPDATE venue_bookings SET status = 'held', hold_expires_at = now() + interval '10 minutes'
          WHERE id = $1`,
        [booking.id],
      );
      return (await store.findById(booking.id))!;
    }

    it('opens once per booking with its terms fixed: 2 courts × 1.5 h × 20.00 = 60.00', async () => {
      const { service } = paymentsWith();
      const booking = await held(EVENTS[0]);
      const facts = {
        eventId: EVENTS[0],
        organizerUserId: ORGANIZER,
        venueSetupTypeId: TYPE,
        unitsRequested: 2,
      };
      const due = new Date(Date.now() + 600_000);
      const first = await service.openFor(booking, facts as never, due);
      const second = await service.openFor(booking, facts as never, due);
      expect(first).toMatchObject({ status: 'due', units: 2, durationMin: 90, currency: 'GBP' });
      expect(Number(first?.amountMinor)).toBe(6000);
      expect(Number(first?.feeMinor)).toBe(300);
      expect(second?.id).toBe(first?.id);
      expect(await service.dueFor(EVENTS[0], new Date())).not.toBeNull();
    });

    it('a succeeded charge pays it and confirms the hold; Send is no longer refused', async () => {
      const { service, confirmHold } = paymentsWith();
      const booking = await held(EVENTS[0]);
      const opened = await service.openFor(
        booking,
        {
          eventId: EVENTS[0],
          organizerUserId: ORGANIZER,
          venueSetupTypeId: TYPE,
          unitsRequested: 2,
        } as never,
        new Date(Date.now() + 600_000),
      );
      await dataSource.query(
        `UPDATE venue_booking_payments SET transaction_id = $2 WHERE id = $1`,
        [opened!.id, TX],
      );
      await service.settle(TX);
      await service.settle(TX);
      expect(confirmHold).toHaveBeenCalledTimes(1);
      expect(await service.prepaid(booking.id)).toBe(true);
      expect(await service.dueFor(EVENTS[0], new Date())).toBeNull();
    });

    it('refunds money that arrives for a booking that no longer stands', async () => {
      const { service, refund, confirmHold } = paymentsWith();
      const booking = await held(EVENTS[0]);
      const opened = await service.openFor(
        booking,
        {
          eventId: EVENTS[0],
          organizerUserId: ORGANIZER,
          venueSetupTypeId: TYPE,
          unitsRequested: 2,
        } as never,
        new Date(Date.now() + 600_000),
      );
      await dataSource.query(
        `UPDATE venue_booking_payments SET transaction_id = $2 WHERE id = $1`,
        [opened!.id, TX],
      );
      await dataSource.query(
        `UPDATE venue_bookings SET status = 'cancelled', hold_expires_at = NULL WHERE id = $1`,
        [booking.id],
      );
      await service.settle(TX);
      expect(confirmHold).not.toHaveBeenCalled();
      expect(refund).toHaveBeenCalledWith(TX, 6000, null);
    });

    it('a withdrawn booking voids a due payment and refunds a paid one only before the cut-off', async () => {
      const early = paymentsWith({ cutoff: 24 });
      const booking = await held(EVENTS[0]);
      const opened = await early.service.openFor(
        booking,
        {
          eventId: EVENTS[0],
          organizerUserId: ORGANIZER,
          venueSetupTypeId: TYPE,
          unitsRequested: 2,
        } as never,
        new Date(Date.now() + 600_000),
      );
      await early.service.onBookingEnded(booking.id, 'cancelled');
      expect(
        (
          await dataSource.query(`SELECT status FROM venue_booking_payments WHERE id = $1`, [
            opened!.id,
          ])
        )[0].status,
      ).toBe('void');

      await dataSource.query(
        `UPDATE venue_booking_payments SET status = 'paid', paid_at = now(), transaction_id = $2 WHERE id = $1`,
        [opened!.id, TX],
      );
      // START is years ahead: well before a 24-hour cut-off.
      await early.service.onBookingEnded(booking.id, 'cancelled');
      expect(early.refund).toHaveBeenCalledTimes(1);

      const late = paymentsWith({ cutoff: 24 });
      await dataSource.query(
        `UPDATE venue_booking_payments SET status = 'paid', refund_transaction_id = NULL WHERE id = $1`,
        [opened!.id],
      );
      await late.service.onBookingEnded(
        booking.id,
        'cancelled',
        new Date(START.getTime() - 3_600_000),
      );
      expect(late.refund).not.toHaveBeenCalled();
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

  describe('tee places on two nines (TASK-243j)', () => {
    const GOLF = 'dddddddd-0000-4000-8000-00000000d0aa';
    const EIGHT = new Date('2030-06-07T08:00:00.000Z');
    const TEN_TEN = new Date('2030-06-07T10:10:00.000Z');

    it('reads a round at its start and, on the back nine, at its turn — and nothing else', async () => {
      await dataSource.query('TRUNCATE venue_tee_places');
      const tee = new VenueTeeStore(dataSource);
      const [turning, back, elsewhere] = await Promise.all([
        request(EVENTS[0], { start: EIGHT }),
        request(EVENTS[1], { start: TEN_TEN }),
        request(EVENTS[2], { start: new Date(TEN_TEN.getTime() + HOUR) }),
      ]);
      const place = (
        bookingId: string,
        teeTime: Date,
        nine: 'front' | 'back',
        turnTime: Date | null,
        holes: 9 | 18,
      ) =>
        dataSource.transaction((manager) =>
          tee.insert(
            {
              bookingId,
              businessId: VENUE,
              venueTypeId: GOLF,
              teeTime,
              places: 2,
              exclusive: false,
              holes,
              nine,
              turnTime,
              expiresAt: null,
            },
            manager,
          ),
        );
      await place(turning.id, EIGHT, 'front', TEN_TEN, 18);
      await place(back.id, TEN_TEN, 'back', null, 9);
      await place(elsewhere.id, new Date(TEN_TEN.getTime() + HOUR), 'front', null, 9);

      const atTenTen = await tee.heldBetween(
        VENUE,
        GOLF,
        TEN_TEN,
        new Date(TEN_TEN.getTime() + 1),
        START,
        null,
      );
      expect(atTenTen.map((row) => row.bookingId).toSorted()).toEqual(
        [turning.id, back.id].toSorted(),
      );
      expect(atTenTen.find((row) => row.bookingId === turning.id)).toMatchObject({
        nine: 'front',
        turnTime: TEN_TEN,
        holes: 18,
      });
      expect(await tee.forBooking(back.id)).toMatchObject({ nine: 'back', turnTime: null });

      // A row written by the release before (no route given) starts on hole 1 and turns nowhere.
      await dataSource.query(`UPDATE venue_tee_places SET turn_time = NULL WHERE booking_id = $1`, [
        turning.id,
      ]);
      expect(
        await tee.heldBetween(VENUE, GOLF, TEN_TEN, new Date(TEN_TEN.getTime() + 1), START, null),
      ).toHaveLength(1);
      expect(
        await sqlstate(() =>
          dataSource.query(
            `UPDATE venue_tee_places SET start_nine = 'middle' WHERE booking_id = $1`,
            [back.id],
          ),
        ),
      ).toBe('23514');
    });
  });

  /**
   * TASK-243o (`RST-6`): a session extension against the real exclusion
   * constraint — the booking's own cell holds lengthened in place, 23P01 the
   * judge, nothing else moved, and a priced court owing the extra time.
   */
  describe('session extensions', () => {
    const ORGANIZER = 'aaaaaaaa-0000-4000-8000-00000000a001';
    const TYPE = '11111111-0000-4000-8000-000000000001';
    const LANES = '22222222-0000-4000-8000-000000000003';
    const LANE_3 = {
      id: '33333333-0000-4000-8000-0000000000c3',
      spaceId: LANES,
      cellBase: 7,
      cells: [3],
    };
    const LANE_4 = {
      id: '33333333-0000-4000-8000-0000000000c4',
      spaceId: LANES,
      cellBase: 7,
      cells: [4],
    };
    const TURNAROUND_MS = 15 * 60_000;
    const MINUTE = 60_000;

    const eventFacts = async (eventId: string) => ({
      eventId,
      organizerUserId: ORGANIZER,
      venueSetupTypeId: TYPE,
      unitsRequested: 2,
    });

    function paymentService(): VenueBookingPaymentService {
      return new VenueBookingPaymentService(
        dataSource,
        store,
        { confirmHold: vi.fn(), cancelForEvent: vi.fn() } as never,
        { factsFor: eventFacts, titlesFor: async () => new Map() } as never,
        {
          courtPrice: async () => ({
            unitPriceMinor: 2000,
            currency: 'GBP',
            cancelCutoffHours: 24,
          }),
        } as never,
        { isOn: async () => true } as never,
        { get: async () => 24 } as never,
        { checkout: vi.fn(), refund: vi.fn() } as never,
        { findById: async () => null } as never,
        { resolveFee: async () => ({ feeAmount: 300, row: null }) } as never,
        { payableAccount: async () => null } as never,
        { createTransfer: vi.fn() } as never,
      );
    }

    function extensionsWith(payments?: VenueBookingPaymentService): VenueBookingExtensionService {
      return new VenueBookingExtensionService(
        dataSource,
        store,
        new VenueBookingExtensionStore(dataSource),
        { factsFor: eventFacts, titlesFor: async () => new Map() } as never,
        { isOn: async () => true } as never,
        new VenueBookingEvents({ publish: async () => ({}) } as never),
        payments,
      );
    }

    /** An accepted lane booking whose lanes are held to its end plus the turnaround. */
    async function acceptedOn(
      eventId: string,
      units: (typeof LANE_3)[],
      start: Date = START,
      hours = 2,
    ) {
      const booking = await request(eventId, { start, hours });
      await store.update(booking.id, { status: 'accepted', capacityBlocked: true });
      await dataSource.transaction(async (manager) =>
        store.holdUnits(
          booking,
          units,
          { start, end: new Date(booking.slotEnd.getTime() + TURNAROUND_MS) },
          null,
          manager,
        ),
      );
      return (await store.findById(booking.id))!;
    }

    const heldEnds = async (bookingId: string): Promise<number[]> =>
      (
        await dataSource.query<{ upper: Date }[]>(
          `SELECT upper(slot) AS upper FROM venue_cell_holds WHERE booking_id = $1 ORDER BY cell`,
          [bookingId],
        )
      ).map((row) => new Date(row.upper).getTime());

    it('extends a 2-hour booking by 30 minutes when the next one starts after the new end plus turnaround', async () => {
      const booking = await acceptedOn(EVENTS[0], [LANE_3, LANE_4]);
      // 19:00–21:00, held to 21:15. The next booking starts at 22:00.
      const next = await acceptedOn(
        EVENTS[1],
        [LANE_3, LANE_4],
        new Date(START.getTime() + 3 * HOUR),
      );
      const nextEnds = await heldEnds(next.id);

      const extension = await extensionsWith().extendForVenue(
        VENUE,
        booking.id,
        30,
        MANAGER,
        new Date(),
      );

      expect(extension).toMatchObject({ minutes: 30, by: 'venue', payment: 'none' });
      const newEnd = START.getTime() + 2.5 * HOUR;
      expect((await store.findById(booking.id))?.slotEnd.getTime()).toBe(newEnd);
      expect(await heldEnds(booking.id)).toEqual([newEnd + TURNAROUND_MS, newEnd + TURNAROUND_MS]);
      // No other booking moved.
      expect(await heldEnds(next.id)).toEqual(nextEnds);
      expect((await store.findById(next.id))?.slotEnd).toEqual(next.slotEnd);
      expect(await store.extendedMinutes(booking.id)).toBe(30);
    });

    it('is refused unit_taken by the constraint when the next one starts inside it, and nothing moves', async () => {
      const booking = await acceptedOn(EVENTS[0], [LANE_3, LANE_4]);
      // The next booking on lane 4 starts at 21:30: inside 21:15–21:45.
      await acceptedOn(EVENTS[1], [LANE_4], new Date(START.getTime() + 2.5 * HOUR));
      const before = await heldEnds(booking.id);

      const refused = await extensionsWith()
        .extendForVenue(VENUE, booking.id, 30, MANAGER, new Date())
        .catch((error: unknown) => error);

      expect((refused as { refusal?: string }).refusal).toBe('unit_taken');
      expect((await store.findById(booking.id))?.slotEnd).toEqual(booking.slotEnd);
      expect(await heldEnds(booking.id)).toEqual(before);
      expect(
        await dataSource.query(`SELECT 1 FROM venue_booking_extensions WHERE booking_id = $1`, [
          booking.id,
        ]),
      ).toEqual([]);
    });

    it('agrees with the contracts predicate wherever the next booking starts', async () => {
      for (const offset of [0, 5, 15, 29, 30, 31, 45, 90]) {
        // oxlint-disable-next-line no-await-in-loop -- one database state per case
        await dataSource.query(
          'TRUNCATE venue_booking_extensions, venue_booking_payments, venue_cell_holds, venue_booking_units, venue_bookings CASCADE',
        );
        // oxlint-disable-next-line no-await-in-loop -- one database state per case
        const booking = await acceptedOn(EVENTS[0], [LANE_3]);
        const cellEnd = new Date(booking.slotEnd.getTime() + TURNAROUND_MS);
        // The next booking's lane is held from `offset` minutes after this one's held end.
        // oxlint-disable-next-line no-await-in-loop -- one database state per case
        const next = await request(EVENTS[1], {
          start: new Date(cellEnd.getTime() + offset * MINUTE),
          hours: 1,
        });
        // oxlint-disable-next-line no-await-in-loop -- one database state per case
        await dataSource.transaction(async (manager) =>
          store.holdUnits(
            next,
            [LANE_3],
            { start: next.slotStart, end: next.slotEnd },
            null,
            manager,
          ),
        );
        // oxlint-disable-next-line no-await-in-loop -- one database state per case
        const holds = await store.cellHolds(
          VENUE,
          cellEnd,
          new Date(cellEnd.getTime() + 30 * MINUTE),
          new Date(),
        );
        const predicted = venueExtensionClashes(
          [{ spaceId: LANES, cell: 3 }],
          holds.filter((hold) => hold.start.getTime() >= cellEnd.getTime()),
          cellEnd,
          30,
        );
        // oxlint-disable-next-line no-await-in-loop -- one database state per case
        const outcome = await extensionsWith()
          .extendForVenue(VENUE, booking.id, 30, MANAGER, new Date())
          .then(
            () => 'extended',
            (error: unknown) => (error as { refusal?: string }).refusal,
          );
        expect(outcome, `next booking ${offset} min after the held end`).toBe(
          predicted ? 'unit_taken' : 'extended',
        );
        expect(predicted).toBe(offset < 30);
      }
    });

    it('a lapsed hold on the lane does not refuse it', async () => {
      const booking = await acceptedOn(EVENTS[0], [LANE_3]);
      const lapsed = await request(EVENTS[1], { start: new Date(START.getTime() + 2.5 * HOUR) });
      await dataSource.transaction(async (manager) =>
        store.holdUnits(
          lapsed,
          [LANE_3],
          { start: lapsed.slotStart, end: lapsed.slotEnd },
          new Date(Date.now() - 60_000),
          manager,
        ),
      );
      await expect(
        extensionsWith().extendForVenue(VENUE, booking.id, 30, MANAGER, new Date()),
      ).resolves.toMatchObject({ minutes: 30 });
    });

    it('a priced court owes more: added to a due payment, owed beside a paid one', async () => {
      const payments = paymentService();
      const booking = await acceptedOn(EVENTS[0], [LANE_3, LANE_4]);
      const opened = await payments.openFor(
        booking,
        (await eventFacts(EVENTS[0])) as never,
        new Date(Date.now() + 3_600_000),
      );
      // 2 lanes × 2 h × 20.00 = 80.00.
      expect(Number(opened?.amountMinor)).toBe(8000);

      const added = await extensionsWith(payments).extendForOrganizer(
        ORGANIZER,
        EVENTS[0],
        30,
        new Date(),
      );
      expect(added).toMatchObject({
        by: 'organizer',
        payment: 'added',
        amountMinor: 2000,
        currency: 'GBP',
      });
      const [due] = await dataSource.query<
        { amount_minor: string; duration_min: number; slot_end: Date }[]
      >(`SELECT amount_minor, duration_min, slot_end FROM venue_booking_payments WHERE id = $1`, [
        opened!.id,
      ]);
      expect(Number(due!.amount_minor)).toBe(10_000);
      expect(Number(due!.duration_min)).toBe(150);
      expect(new Date(due!.slot_end).getTime()).toBe(START.getTime() + 2.5 * HOUR);

      await dataSource.query(
        `UPDATE venue_booking_payments SET status = 'paid', paid_at = now() WHERE id = $1`,
        [opened!.id],
      );
      const owed = await extensionsWith(payments).extendForOrganizer(
        ORGANIZER,
        EVENTS[0],
        15,
        new Date(),
      );
      expect(owed).toMatchObject({ payment: 'owed', amountMinor: 1000, currency: 'GBP' });
      const [paid] = await dataSource.query<{ amount_minor: string; slot_end: Date }[]>(
        `SELECT amount_minor, slot_end FROM venue_booking_payments WHERE id = $1`,
        [opened!.id],
      );
      expect(Number(paid!.amount_minor)).toBe(10_000);
      expect(new Date(paid!.slot_end).getTime()).toBe(START.getTime() + 2.75 * HOUR);
    });

    it('refuses an extension row whose end does not follow from its minutes, or money without an amount', async () => {
      const booking = await acceptedOn(EVENTS[0], [LANE_3]);
      expect(
        await sqlstate(() =>
          dataSource.query(
            `INSERT INTO venue_booking_extensions
               (booking_id, business_id, minutes, previous_end, new_end, by_party, payment)
             VALUES ($1, $2, 30, $3, $3, 'venue', 'none')`,
            [booking.id, VENUE, booking.slotEnd],
          ),
        ),
      ).toBe('23514');
      expect(
        await sqlstate(() =>
          dataSource.query(
            `INSERT INTO venue_booking_extensions
               (booking_id, business_id, minutes, previous_end, new_end, by_party, payment)
             VALUES ($1, $2, 30, $3, $3::timestamptz + interval '30 minutes', 'venue', 'added')`,
            [booking.id, VENUE, booking.slotEnd],
          ),
        ),
      ).toBe('23514');
    });
  });

  /*
   * TASK-243p (`RST-6`, `RST-7`, `MON-3`; PRD §12 q1465–q1469): the real hold
   * prices the slot by the one rule under the venue lock, copies the price onto
   * the booking (`venue_booking_prices`), and the facility payment it opens
   * charges that copy.
   */
  describe('dynamic pricing', () => {
    const ORGANIZER = 'aaaaaaaa-0000-4000-8000-00000000a001';
    const LANES = '11111111-0000-4000-8000-000000000002';
    const HALL = '22222222-0000-4000-8000-000000000002';
    /** Friday 7 June 2030, 19:00 in London (18:00 UTC); Wednesday 5 June, 19:00. */
    const FRIDAY_19 = new Date('2030-06-07T18:00:00.000Z');
    const WEDNESDAY_19 = new Date('2030-06-05T18:00:00.000Z');
    const LANE_UNITS = [1, 2, 3, 4].map((cell) => ({
      id: `33333333-0000-4000-8000-00000000020${cell}`,
      venueTypeId: LANES,
      spaceId: HALL,
      cellBase: 9,
      label: `Lane ${cell}`,
      cells: [cell],
      status: 'active' as const,
      position: cell,
    }));
    const TERMS: VenuePricingTerms = {
      baseMinor: 2000,
      currency: 'GBP',
      cancelCutoffHours: 24,
      timeZone: 'Europe/London',
      rates: [{ days: [5], from: '18:00', to: '22:00', priceMinor: 3000 }],
      demandTiers: null,
      floorBp: 5_000,
      maxBp: 20_000,
    };

    function holdsWith(startsAt: Date, terms: VenuePricingTerms) {
      const facts = {
        eventId: EVENTS[0],
        type: 'meetup',
        status: 'published',
        state: 'Draft',
        title: 'League night',
        organizerUserId: ORGANIZER,
        venueBusinessId: VENUE,
        startsAt,
        durationMin: 120,
        timezone: 'Europe/London',
        partySize: 8,
        themeProductIds: [],
        venueSetupTypeId: LANES,
        unitsRequested: 2,
      };
      const events = {
        factsFor: async (eventId: string) => (eventId === EVENTS[0] ? facts : undefined),
        titlesFor: async () => new Map(),
      };
      const offers = {
        externalBookingUrl: async () => null,
        courtRules: async () => [],
        instantOffer: async () => ({ instantBook: true, minNoticeHours: 0, tier: 'verified' }),
        courtPrice: async () => ({
          unitPriceMinor: terms.baseMinor,
          currency: 'GBP',
          cancelCutoffHours: 24,
        }),
      };
      const flags = { isOn: async () => true };
      const settings: Record<string, unknown> = {
        'venue.hold_minutes': 10,
        'venue.instant_book_min_tier': 'verified',
      };
      const config = { get: async (key: string) => settings[key] ?? 24 };
      const prices = new VenueBookingPriceService(dataSource, {
        termsFor: async () => terms,
      } as never);
      const payments = new VenueBookingPaymentService(
        dataSource,
        store,
        { confirmHold: vi.fn(), cancelForEvent: vi.fn() } as never,
        events as never,
        offers as never,
        flags as never,
        config as never,
        { checkout: vi.fn(), refund: vi.fn() } as never,
        { findById: async () => null } as never,
        { resolveFee: async () => ({ feeAmount: 0, row: null }) } as never,
        { payableAccount: async () => null } as never,
        { createTransfer: vi.fn() } as never,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        prices,
      );
      const holds = new VenueHoldService(
        dataSource,
        store,
        events as never,
        offers as never,
        {
          unitsOf: async () => LANE_UNITS,
          laneRules: async () => ({
            turnaroundMinutes: 0,
            maxPerUnit: null,
            adjacency: 'none',
            bookingModel: 'exclusive',
          }),
        } as never,
        flags as never,
        config as never,
        new VenueBookingEvents({ publish: async () => ({}) } as never),
        payments,
        undefined,
        undefined,
        prices,
      );
      return { holds, payments };
    }

    const charged = async () =>
      dataSource.query<{ amount_minor: string; units: number; unit_price_minor: string }[]>(
        `SELECT amount_minor, units, unit_price_minor FROM venue_booking_payments`,
      );
    const copied = async () =>
      dataSource.query<
        { amount_minor: string; multiplier_bp: number; occupancy_bp: number | null }[]
      >(`SELECT amount_minor, multiplier_bp, occupancy_bp FROM venue_booking_prices`);

    it('a Friday 19:00 hold charges the higher Friday-evening rate: 2 lanes × 2 h × 30.00', async () => {
      const { holds } = holdsWith(FRIDAY_19, TERMS);
      const options = await holds.hold(ORGANIZER, EVENTS[0], {}, new Date());
      expect(options.price).toMatchObject({ amountMinor: 12_000, locked: true, currency: 'GBP' });
      expect((await copied()).map((row) => Number(row.amount_minor))).toEqual([12_000]);
      const [payment] = await charged();
      expect(Number(payment?.amount_minor)).toBe(12_000);
      expect(payment?.units).toBe(2);
      // The average per unit-hour an extension is priced at (q1468).
      expect(Number(payment?.unit_price_minor)).toBe(3000);
    });

    it('the same hold on a Wednesday charges the weekday price: 2 × 2 × 20.00', async () => {
      const { holds } = holdsWith(WEDNESDAY_19, TERMS);
      await holds.hold(ORGANIZER, EVENTS[0], {}, new Date());
      expect(Number((await charged())[0]?.amount_minor)).toBe(8_000);
    });

    it('an offer with no rates charges its single price as today', async () => {
      const { holds } = holdsWith(FRIDAY_19, { ...TERMS, rates: [] });
      await holds.hold(ORGANIZER, EVENTS[0], {}, new Date());
      expect(Number((await charged())[0]?.amount_minor)).toBe(8_000);
    });

    it('demand: half the lanes already held prices the hold at ×1.5, locked on the booking', async () => {
      // Another event's accepted booking holds lanes 1 and 2 over the slot.
      const other = await request(EVENTS[1], { start: FRIDAY_19 });
      await dataSource.transaction(async (manager) =>
        store.holdUnits(
          other,
          LANE_UNITS.slice(0, 2),
          { start: FRIDAY_19, end: new Date(FRIDAY_19.getTime() + 2 * HOUR) },
          null,
          manager,
        ),
      );
      const terms: VenuePricingTerms = {
        ...TERMS,
        rates: [],
        demandTiers: [{ fromOccupancyPct: 50, multiplierBp: 15_000 }],
      };
      const { holds } = holdsWith(FRIDAY_19, terms);

      const quoted = await holds.options(ORGANIZER, EVENTS[0], new Date());
      expect(quoted.price).toMatchObject({
        amountMinor: 12_000,
        multiplierBp: 15_000,
        demand: true,
        locked: false,
      });

      await holds.hold(ORGANIZER, EVENTS[0], {}, new Date());
      expect(
        (await copied()).map((row) => [
          Number(row.amount_minor),
          Number(row.multiplier_bp),
          Number(row.occupancy_bp),
        ]),
      ).toEqual([[12_000, 15_000, 5_000]]);
      expect(Number((await charged())[0]?.amount_minor)).toBe(12_000);
    });

    it('the copy is the price: a later change of rates never reprices the booking', async () => {
      const { holds } = holdsWith(FRIDAY_19, TERMS);
      await holds.hold(ORGANIZER, EVENTS[0], {}, new Date());
      const [booking] = await dataSource.query<{ id: string }[]>(
        `SELECT id FROM venue_bookings WHERE event_id = $1`,
        [EVENTS[0]],
      );
      const cheaper = new VenueBookingPriceService(dataSource, {
        termsFor: async () => ({ ...TERMS, rates: [] }),
      } as never);
      expect((await cheaper.copyOf(booking!.id))?.quote.amountMinor).toBe(12_000);
    });
  });

  /**
   * TASK-243n (`RST-6`; PRD §12 q1460–q1464): the lane waitlist against the real
   * tables — the venue lock, the live cell holds and the exclusion constraint.
   * The acceptance: two organizers wait for a full 19:00 slot, a cancellation
   * offers the lane to the first, an unclaimed offer passes to the second, and
   * nobody is offered a lane that is still held.
   */
  describe('the lane waitlist', () => {
    const FIRST_ORGANIZER = 'aaaaaaaa-0000-4000-8000-00000000a011';
    const SECOND_ORGANIZER = 'aaaaaaaa-0000-4000-8000-00000000a012';
    const WAITING = [
      'eeeeeeee-0000-4000-8000-00000000e101',
      'eeeeeeee-0000-4000-8000-00000000e102',
    ] as const;
    const HOLDER = 'eeeeeeee-0000-4000-8000-00000000e109';
    const TYPE = '11111111-0000-4000-8000-000000000001';
    const LANES = '22222222-0000-4000-8000-000000000003';
    const lane = (n: number) => ({
      id: `33333333-0000-4000-8000-0000000000c${n}`,
      venueTypeId: TYPE,
      spaceId: LANES,
      cellBase: 7,
      label: `Lane ${n}`,
      cells: [n],
      status: 'active' as const,
    });
    const LANE_3 = lane(3);
    const LANE_4 = lane(4);
    const TURNAROUND_MS = 15 * 60_000;
    const CLAIM_MINUTES = 15;
    const MINUTE = 60_000;
    const T0 = new Date('2030-06-06T12:00:00.000Z');
    const at = (minutes: number) => new Date(T0.getTime() + minutes * MINUTE);
    const CELL_SLOT = { start: START, end: new Date(START.getTime() + 2 * HOUR + TURNAROUND_MS) };

    function waitlist() {
      const organizers: Record<string, string> = {
        [WAITING[0]]: FIRST_ORGANIZER,
        [WAITING[1]]: SECOND_ORGANIZER,
      };
      const notifications = { trigger: vi.fn(async () => ({})) };
      const service = new VenueWaitlistService(
        dataSource,
        new VenueWaitlistStore(dataSource),
        store,
        {
          factsFor: async (eventId: string) =>
            organizers[eventId] === undefined
              ? undefined
              : {
                  eventId,
                  type: 'meetup',
                  status: 'published',
                  state: 'Confirmed',
                  title: 'Friday bowling',
                  organizerUserId: organizers[eventId],
                  venueBusinessId: VENUE,
                  startsAt: START,
                  durationMin: 120,
                  timezone: 'Europe/London',
                  partySize: 4,
                  themeProductIds: [],
                  venueSetupTypeId: TYPE,
                  unitsRequested: 1,
                },
          titlesFor: async () => new Map(),
        } as never,
        {
          laneRules: async () => ({
            turnaroundMinutes: 15,
            maxPerUnit: null,
            adjacency: 'none',
            bookingModel: 'exclusive',
          }),
          unitsOf: async () => [LANE_3, LANE_4],
        } as never,
        { isOn: async (key: string) => key === 'venue_waitlist' } as never,
        {
          get: async (key: string) =>
            ({ 'venue.waitlist_claim_minutes': CLAIM_MINUTES, 'venue.hold_minutes': 10 })[key],
        } as never,
        new VenueBookingEvents({ publish: async () => ({}) } as never),
        notifications as never,
        // The instant hold's own answer for a full slot.
        { options: async () => ({ refusal: 'unit_taken' }) } as never,
        undefined,
        undefined,
        { bookingProfile: async () => ({ name: 'Strike Hall' }) } as never,
      );
      return { service, notifications };
    }

    /** Both lanes taken 19:00–21:00 (held to 21:15) by two accepted bookings. */
    async function fullSlot() {
      const booked = [];
      for (const [index, unit] of [LANE_3, LANE_4].entries()) {
        // oxlint-disable-next-line no-await-in-loop -- two lanes, in order
        const booking = await request(EVENTS[index]!, { start: START, hours: 2 });
        // oxlint-disable-next-line no-await-in-loop -- as above
        await store.update(booking.id, { status: 'accepted', capacityBlocked: true });
        // oxlint-disable-next-line no-await-in-loop -- as above
        await dataSource.transaction(async (manager) =>
          store.holdUnits(booking, [unit], CELL_SLOT, null, manager),
        );
        booked.push(booking);
      }
      return booked;
    }

    /** The venue cancels a booking, as the real cancel does: its status, and its cells freed. */
    async function cancel(bookingId: string) {
      await dataSource.transaction(async (manager) => {
        await store.update(bookingId, { status: 'cancelled', capacityBlocked: false }, manager);
        await store.releaseCells(bookingId, manager);
      });
    }

    const statusOf = async (eventId: string): Promise<string | undefined> =>
      (
        await dataSource.query<{ status: string }[]>(
          `SELECT status FROM venue_waitlist_entries WHERE event_id = $1
            ORDER BY joined_at DESC LIMIT 1`,
          [eventId],
        )
      )[0]?.status;

    /** The units held by the event's standing booking, through the real cell holds. */
    const heldUnitsOf = async (eventId: string): Promise<string[]> => {
      const booking = await store.findActiveForEvent(eventId);
      if (booking === null) return [];
      return (await store.unitIdsFor([booking.id])).get(booking.id) ?? [];
    };

    it('two organizers wait; a cancellation offers the lane to the first; unclaimed, it passes to the second', async () => {
      const { service, notifications } = waitlist();
      const [first] = await fullSlot();

      expect((await service.join(FIRST_ORGANIZER, WAITING[0], at(0))).entry).toMatchObject({
        status: 'waiting',
        position: 1,
      });
      expect((await service.join(SECOND_ORGANIZER, WAITING[1], at(1))).entry).toMatchObject({
        status: 'waiting',
        position: 2,
      });
      expect((await service.pass(VENUE, at(2))).offered).toEqual([]);

      await cancel(first!.id);
      expect((await service.pass(VENUE, at(3))).offered).toHaveLength(1);
      expect(await statusOf(WAITING[0])).toBe('offered');
      expect(await statusOf(WAITING[1])).toBe('waiting');
      expect(await heldUnitsOf(WAITING[0])).toEqual([LANE_3.id]);
      const offer = await store.findActiveForEvent(WAITING[0]);
      expect(offer).toMatchObject({ status: 'held' });
      expect(offer?.holdExpiresAt?.getTime()).toBe(at(3 + CLAIM_MINUTES).getTime());
      // The offered lane's cells expire with the offer.
      const [cell] = await dataSource.query<{ expires_at: Date }[]>(
        `SELECT expires_at FROM venue_cell_holds WHERE booking_id = $1`,
        [offer!.id],
      );
      expect(new Date(cell!.expires_at).getTime()).toBe(at(3 + CLAIM_MINUTES).getTime());
      expect(notifications.trigger).toHaveBeenCalledTimes(1);

      // Inside the window nothing moves.
      expect((await service.pass(VENUE, at(10))).offered).toEqual([]);

      // Unclaimed: the first offer lapses and the lane passes to the second, in one pass.
      const lapsed = await service.pass(VENUE, at(3 + CLAIM_MINUTES));
      expect(lapsed.ended.map((end) => end.status)).toEqual(['lapsed']);
      expect(lapsed.offered).toHaveLength(1);
      expect(await statusOf(WAITING[0])).toBe('lapsed');
      expect((await store.findById(offer!.id))?.status).toBe('expired');
      expect(await statusOf(WAITING[1])).toBe('offered');
      expect(await heldUnitsOf(WAITING[1])).toEqual([LANE_3.id]);
      expect(notifications.trigger).toHaveBeenLastCalledWith(
        expect.objectContaining({
          templateKey: 'events.venue_waitlist_offer',
          recipients: [{ userId: SECOND_ORGANIZER }],
        }),
      );
    });

    it('nobody is offered a lane that is still held', async () => {
      const { service } = waitlist();
      const [first] = await fullSlot();
      await service.join(FIRST_ORGANIZER, WAITING[0], at(0));

      // The cancelled lane is held at once by another event's hold, live until 20 minutes in.
      await cancel(first!.id);
      await dataSource.transaction(async (manager) => {
        const hold = await store.insertHold(
          {
            eventId: HOLDER,
            businessId: VENUE,
            slotStart: START,
            slotEnd: new Date(START.getTime() + 2 * HOUR),
            partySize: 4,
            preorder: [],
          },
          at(20),
          manager,
        );
        await store.holdUnits(hold, [LANE_3], CELL_SLOT, at(20), manager);
      });

      expect((await service.pass(VENUE, at(5))).offered).toEqual([]);
      expect(await statusOf(WAITING[0])).toBe('waiting');
      expect(await heldUnitsOf(WAITING[0])).toEqual([]);

      // Lapsed unconfirmed, the hold's lane is offered.
      expect((await service.pass(VENUE, at(20))).offered).toHaveLength(1);
      expect(await heldUnitsOf(WAITING[0])).toEqual([LANE_3.id]);
    });

    it('a claimed offer is the event’s hold for the hold window, and is not passed on', async () => {
      const { service } = waitlist();
      const [first] = await fullSlot();
      await service.join(FIRST_ORGANIZER, WAITING[0], at(0));
      await service.join(SECOND_ORGANIZER, WAITING[1], at(1));
      await cancel(first!.id);
      await service.pass(VENUE, at(2));

      const claimed = await service.claim(FIRST_ORGANIZER, WAITING[0], at(3));
      expect(claimed.entry?.status).toBe('claimed');
      // max(the offer's deadline at 17, now + 10 minutes at 13).
      const hold = await store.findActiveForEvent(WAITING[0]);
      expect(hold?.holdExpiresAt?.getTime()).toBe(at(2 + CLAIM_MINUTES).getTime());

      await service.pass(VENUE, at(16));
      expect(await statusOf(WAITING[1])).toBe('waiting');
      expect(await heldUnitsOf(WAITING[0])).toEqual([LANE_3.id]);
    });

    it('refuses a second live entry for an event, and an offer without its deadline', async () => {
      const { service } = waitlist();
      await fullSlot();
      await service.join(FIRST_ORGANIZER, WAITING[0], at(0));
      expect(
        await sqlstate(() =>
          dataSource.query(
            `INSERT INTO venue_waitlist_entries
               (event_id, business_id, venue_type_id, slot_start, slot_end, units_requested)
             VALUES ($1, $2, $3, $4, $5, 1)`,
            [WAITING[0], VENUE, TYPE, START, new Date(START.getTime() + 2 * HOUR)],
          ),
        ),
      ).toBe('23505');
      expect(
        await sqlstate(() =>
          dataSource.query(
            `UPDATE venue_waitlist_entries SET status = 'offered' WHERE event_id = $1`,
            [WAITING[0]],
          ),
        ),
      ).toBe('23514');
      expect(
        await sqlstate(() =>
          dataSource.query(
            `UPDATE venue_waitlist_entries SET status = 'parked' WHERE event_id = $1`,
            [WAITING[0]],
          ),
        ),
      ).toBe('23514');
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
        await new WidenVenueLeagueRefusals1789017990000().down(runner);
        await new VenuePromoCodes1789017980000().down(runner);
        await new VenueRuleConsents1789017970000().down(runner);
        await new VenueUnitDetails1789017960000().down(runner);
        await new VenueBlocks1789017950000().down(runner);
        await new VenueManualPayments1789017920000().down(runner);
        await new VenuePaymentPolicy1789017900000().down(runner);
        await new VenueWaitlist1789016200000().down(runner);
        await new VenueDynamicPricing1789016300000().down(runner);
        await new VenueBookingExtensions1789015600000().down(runner);
        await new VenueTournamentLanes1789015210000().down(runner);
        await new VenueTournamentBookings1789015110000().down(runner);
        await new VenueLeagues1789013230000().down(runner);
        await new VenueRainChecks1789013150000().down(runner);
        await new VenueQuoteShotgun1789013220000().down(runner);
        await new VenueBookingQuotes1789013140000().down(runner);
        await new VenueBookingExtras1789013130000().down(runner);
        await new VenueTeePlacesRoute1789013190000().down(runner);
        await new VenueTeePlaces1789013110000().down(runner);
        await new VenueBookingPayments1789013050000().down(runner);
        await new VenueBookingHolds1789013030000().down(runner);
        await new VenueCellHolds1789013010000().down(runner);
        await new CreateVenueBookings1789002600000().down(runner);
        const tables = await dataSource.query<{ table_name: string }[]>(
          `SELECT table_name FROM information_schema.tables WHERE table_name LIKE 'venue_%'`,
        );
        expect(tables).toEqual([]);
        await new CreateVenueBookings1789002600000().up(runner);
        await new VenueCellHolds1789013010000().up(runner);
        await new VenueBookingHolds1789013030000().up(runner);
        await new VenueBookingPayments1789013050000().up(runner);
        await new VenueTeePlaces1789013110000().up(runner);
        await new VenueTeePlacesRoute1789013190000().up(runner);
        await new VenueBookingExtras1789013130000().up(runner);
        await new VenueBookingQuotes1789013140000().up(runner);
        await new VenueQuoteShotgun1789013220000().up(runner);
        await new VenueRainChecks1789013150000().up(runner);
        await new VenueLeagues1789013230000().up(runner);
        await new VenueTournamentBookings1789015110000().up(runner);
        await new VenueTournamentLanes1789015210000().up(runner);
        await new VenueBookingExtensions1789015600000().up(runner);
        await new VenueDynamicPricing1789016300000().up(runner);
        await new VenueWaitlist1789016200000().up(runner);
        await new VenuePaymentPolicy1789017900000().up(runner);
        await new VenueManualPayments1789017920000().up(runner);
        await new VenueBlocks1789017950000().up(runner);
        await new VenueUnitDetails1789017960000().up(runner);
        await new VenueRuleConsents1789017970000().up(runner);
        await new VenuePromoCodes1789017980000().up(runner);
        await new WidenVenueLeagueRefusals1789017990000().up(runner);
      } finally {
        await runner.release();
      }
    });
  });
});
