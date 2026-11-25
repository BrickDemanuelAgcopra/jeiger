/**
 * League billing — TASK-243m (`RST-6`, `RST-7`; PRD §12 q1351, ADR-181 §5).
 *
 * `VenueLeagueService` over an in-memory store and fakes of the booking, hold
 * and payment services it drives. The acceptance case: a ten-week bowling
 * league books ten weeks, charges each once on schedule, stops after the tenth,
 * and a week whose card keeps failing is left unpaid while its booking and the
 * league go on. The SQL is the integration suite's (`venue-booking`).
 */

import {
  venueLeagueNextAttemptAt,
  type VenueHoldRefusal,
  type VenueLeagueBookingRefusal,
  type VenueLeagueStatus,
} from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { VenueHoldRefusedError } from '../../../src/modules/restaurant/venue-hold.service.js';
import type {
  NewVenueLeague,
  NewVenueLeagueWeek,
  VenueLeagueRow,
  VenueLeagueWeekRow,
} from '../../../src/modules/restaurant/venue-league.store.js';
import {
  VenueLeagueRejectedError,
  VenueLeagueService,
} from '../../../src/modules/restaurant/venue-league.service.js';

const HOUR = 3_600_000;
const WEEK = 7 * 24 * HOUR;
const ORGANIZER = 'aaaaaaaa-0000-4000-8000-00000000a001';
const VENUE = 'bbbbbbbb-0000-4000-8000-00000000b001';
const TYPE = 'cccccccc-0000-4000-8000-00000000c001';
const SERIES = 'dddddddd-0000-4000-8000-00000000d001';
const FIRST_START = new Date('2026-12-01T19:00:00.000Z');
const NOW = new Date('2026-11-25T12:00:00.000Z');
const PRICE = 4_000;
const eventIdOf = (week: number): string =>
  `eeeeeeee-0000-4000-8000-${String(week).padStart(12, '0')}`;

interface MutableWeek {
  id: string;
  leagueId: string;
  weekNo: number;
  eventId: string;
  startsAt: Date;
  bookingId: string | null;
  bookingRefusal: VenueLeagueBookingRefusal | null;
  chargeAt: Date;
  attempts: number;
  nextAttemptAt: Date | null;
  attemptTransactionId: string | null;
  lastFailure: string | null;
}

interface Booking {
  id: string;
  eventId: string;
  status: string;
}

interface Payment {
  bookingId: string;
  status: 'due' | 'paid' | 'void' | 'refunded';
  amountMinor: number;
}

interface Charge {
  week: number;
  at: Date;
  key: string;
  succeeded: boolean;
}

/** The week an event id stands for: the fakes mint occurrence ids ending in their week number. */
const weekNoOf = (eventId: string): number => Number(eventId.slice(-12));

function world(
  options: {
    readonly weeks?: number;
    readonly rrule?: string;
    readonly savedCard?: boolean;
    /** Weeks whose card is declined on every attempt. */
    readonly declined?: readonly number[];
    /** Weeks whose lanes are taken. */
    readonly taken?: readonly number[];
    /** How many of the dates exist (the series' materialised window); all by default. */
    readonly visible?: { value: number };
  } = {},
) {
  const count = options.weeks ?? 10;
  const leagues = new Map<string, VenueLeagueRow & { status: VenueLeagueStatus }>();
  const weeks = new Map<string, MutableWeek>();
  const bookings = new Map<string, Booking>();
  const payments = new Map<string, Payment>();
  const charges: Charge[] = [];
  const cancelled: string[] = [];
  let ids = 0;
  const id = (prefix: string): string =>
    `${prefix}-0000-4000-8000-${String((ids += 1)).padStart(12, '0')}`;

  const activeBooking = (eventId: string): Booking | null =>
    [...bookings.values()].find(
      (row) => row.eventId === eventId && ['held', 'accepted', 'requested'].includes(row.status),
    ) ?? null;
  const joined = (week: MutableWeek): VenueLeagueWeekRow => {
    const booking = week.bookingId === null ? null : (bookings.get(week.bookingId) ?? null);
    const payment = week.bookingId === null ? null : (payments.get(week.bookingId) ?? null);
    return {
      ...week,
      bookingStatus: booking?.status ?? null,
      paymentStatus: payment?.status ?? null,
      amountMinor: payment?.amountMinor ?? null,
      currency: payment === null ? null : 'USD',
    };
  };
  const leagueWeeks = (leagueId: string): MutableWeek[] =>
    [...weeks.values()]
      .filter((week) => week.leagueId === leagueId)
      .toSorted((a, b) => a.weekNo - b.weekNo);

  const store = {
    transaction: async <T>(run: (manager: unknown) => Promise<T>): Promise<T> => run({}),
    insertLeague: async (league: NewVenueLeague) => {
      if (
        [...leagues.values()].some(
          (row) => row.seriesId === league.seriesId && row.status !== 'cancelled',
        )
      ) {
        throw Object.assign(new Error('duplicate'), { code: '23505' });
      }
      const row = {
        ...league,
        id: id('11111111'),
        status: 'active' as VenueLeagueStatus,
        createdAt: NOW,
        cancelledAt: null,
      };
      leagues.set(row.id, row);
      return row;
    },
    insertWeeks: async (leagueId: string, rows: readonly NewVenueLeagueWeek[]) => {
      for (const row of rows) {
        if (leagueWeeks(leagueId).some((week) => week.weekNo === row.weekNo)) continue;
        const week: MutableWeek = {
          ...row,
          id: id('22222222'),
          leagueId,
          bookingId: null,
          bookingRefusal: null,
          attempts: 0,
          nextAttemptAt: null,
          attemptTransactionId: null,
          lastFailure: null,
        };
        weeks.set(week.id, week);
      }
    },
    forSeries: async (seriesId: string) =>
      [...leagues.values()]
        .filter((row) => row.seriesId === seriesId)
        .toSorted(
          (a, b) => Number(a.status === 'cancelled') - Number(b.status === 'cancelled'),
        )[0] ?? null,
    lockLeague: async (leagueId: string) => leagues.get(leagueId) ?? null,
    findLeague: async (leagueId: string) => leagues.get(leagueId) ?? null,
    cancelLeague: async (leagueId: string, _actor: string | null, at: Date) => {
      const row = leagues.get(leagueId);
      if (row?.status === 'active')
        leagues.set(leagueId, { ...row, status: 'cancelled', cancelledAt: at });
      for (const week of leagueWeeks(leagueId)) week.nextAttemptAt = null;
    },
    endLeague: async (leagueId: string) => {
      const row = leagues.get(leagueId);
      if (row?.status === 'active') leagues.set(leagueId, { ...row, status: 'ended' });
    },
    weeksOf: async (leagueId: string) => leagueWeeks(leagueId).map(joined),
    setBooked: async (weekId: string, bookingId: string, next: Date) => {
      const week = weeks.get(weekId);
      if (week?.bookingId !== null || week === undefined) return;
      Object.assign(week, { bookingId, bookingRefusal: null, nextAttemptAt: next });
    },
    setRefused: async (weekId: string, refusal: VenueLeagueBookingRefusal) => {
      const week = weeks.get(weekId);
      if (week?.bookingId === null)
        Object.assign(week, { bookingRefusal: refusal, nextAttemptAt: null });
    },
    claimToBook: async (weekId: string, lease: Date, at: Date) => {
      const week = weeks.get(weekId);
      if (
        week === undefined ||
        week.bookingId !== null ||
        week.bookingRefusal !== null ||
        (week.nextAttemptAt !== null && week.nextAttemptAt > at)
      ) {
        return false;
      }
      week.nextAttemptAt = lease;
      return true;
    },
    claimToCharge: async (weekId: string, lease: Date, at: Date) => {
      const week = weeks.get(weekId);
      if (
        week?.bookingId == null ||
        week.attemptTransactionId !== null ||
        week.nextAttemptAt === null ||
        week.nextAttemptAt > at
      ) {
        return false;
      }
      week.nextAttemptAt = lease;
      return true;
    },
    setInFlight: async (weekId: string, transactionId: string) => {
      const week = weeks.get(weekId)!;
      Object.assign(week, {
        attemptTransactionId: transactionId,
        attempts: week.attempts + 1,
        nextAttemptAt: null,
      });
    },
    setSettled: async (weekId: string) => {
      Object.assign(weeks.get(weekId)!, { attemptTransactionId: null, nextAttemptAt: null });
    },
    setFailed: async (weekId: string, failure: string, attempts: number, next: Date | null) => {
      Object.assign(weeks.get(weekId)!, {
        attempts,
        nextAttemptAt: next,
        attemptTransactionId: null,
        lastFailure: failure,
      });
    },
    leaguesMissingWeeks: async () =>
      [...leagues.values()].filter(
        (row) => row.status === 'active' && leagueWeeks(row.id).length < row.weeks,
      ),
    weeksToBook: async (at: Date) =>
      [...weeks.values()]
        .filter(
          (week) =>
            leagues.get(week.leagueId)?.status === 'active' &&
            week.bookingId === null &&
            week.bookingRefusal === null &&
            (week.nextAttemptAt === null || week.nextAttemptAt <= at),
        )
        .map(joined),
    weeksToCharge: async (at: Date) =>
      [...weeks.values()]
        .filter(
          (week) =>
            leagues.get(week.leagueId)?.status === 'active' &&
            week.bookingId !== null &&
            ((week.nextAttemptAt !== null && week.nextAttemptAt <= at) ||
              week.attemptTransactionId !== null),
        )
        .map(joined),
    leaguesToEnd: async (at: Date) =>
      [...leagues.values()]
        .filter(
          (row) =>
            row.status === 'active' &&
            leagueWeeks(row.id).length >= row.weeks &&
            leagueWeeks(row.id).every(
              (week) =>
                week.startsAt <= at &&
                week.nextAttemptAt === null &&
                week.attemptTransactionId === null,
            ),
        )
        .map((row) => row.id),
  };

  const occurrences = Array.from({ length: count }, (_, index) => ({
    eventId: eventIdOf(index + 1),
    occurrenceStartsAt: new Date(FIRST_START.getTime() + index * WEEK),
    status: 'published' as const,
  }));
  const events = {
    factsFor: async (eventId: string) => {
      const occurrence = occurrences.find((row) => row.eventId === eventId);
      if (occurrence === undefined) return undefined;
      return {
        eventId,
        type: 'standard',
        status: 'published',
        state: 'Draft',
        title: 'Tuesday league',
        organizerUserId: ORGANIZER,
        venueBusinessId: VENUE,
        startsAt: occurrence.occurrenceStartsAt,
        durationMin: 120,
        timezone: 'UTC',
        partySize: 8,
        themeProductIds: [],
        venueSetupTypeId: TYPE,
        unitsRequested: 2,
        seriesId: SERIES,
      };
    },
    titlesFor: async () => new Map(),
    seriesFor: async (seriesId: string) =>
      seriesId !== SERIES
        ? undefined
        : {
            seriesId,
            status: 'active',
            rrule: options.rrule ?? `FREQ=WEEKLY;COUNT=${String(count)}`,
            maxOccurrences: count,
            organizerUserId: ORGANIZER,
            occurrences: occurrences.slice(0, options.visible?.value ?? count),
          },
  };
  const holds = {
    hold: async (_user: string, eventId: string) => {
      if (options.taken?.includes(weekNoOf(eventId))) {
        throw new VenueHoldRefusedError('unit_taken' satisfies VenueHoldRefusal);
      }
      const booking = { id: id('33333333'), eventId, status: 'held' };
      bookings.set(booking.id, booking);
      // The hold opens the week's payment (TASK-241d), due at its charge instant.
      payments.set(booking.id, { bookingId: booking.id, status: 'due', amountMinor: PRICE });
    },
  };
  const bookingStore = { findActiveForEvent: async (eventId: string) => activeBooking(eventId) };
  const bookingService = {
    confirmHold: async (booking: Booking) => {
      const row = bookings.get(booking.id)!;
      row.status = 'accepted';
      return row;
    },
    cancelForEvent: async (eventId: string) => {
      const row = activeBooking(eventId);
      if (row === null) return null;
      row.status = 'cancelled';
      cancelled.push(eventId);
      const payment = payments.get(row.id);
      // The listener's rule: a due payment voids (a paid one is the cut-off's to refund).
      if (payment?.status === 'due') payment.status = 'void';
      return row;
    },
  };
  let clock = NOW;
  const paymentService = {
    chargeSaved: async (bookingId: string, key: string) => {
      const payment = payments.get(bookingId);
      if (payment?.status !== 'due') return { status: 'nothing_due' as const };
      const week = weekNoOf(bookings.get(bookingId)!.eventId);
      const succeeded = !(options.declined ?? []).includes(week);
      charges.push({ week, at: clock, key, succeeded });
      if (!succeeded) {
        return { status: 'failed' as const, transactionId: id('44444444'), code: 'card_declined' };
      }
      payment.status = 'paid';
      return { status: 'succeeded' as const, transactionId: id('44444444'), code: null };
    },
    settle: async () => null,
  };
  const service = new VenueLeagueService(
    store as never,
    events as never,
    holds as never,
    bookingService as never,
    bookingStore as never,
    paymentService as never,
    {
      instantOffer: async () => ({ instantBook: true, minNoticeHours: 0, tier: 'verified' }),
      courtPrice: async () => ({ unitPriceMinor: 2_000, currency: 'USD', cancelCutoffHours: 24 }),
    } as never,
    { laneRules: async () => ({ bookingModel: 'exclusive' }) } as never,
    {
      hasSavedMethod: async () => options.savedCard ?? true,
      reconcile: async () => undefined,
    } as never,
    { findById: async () => null } as never,
    { isOn: async () => true } as never,
    {
      get: async (key: string) => (key === 'venue.league_charge_lead_hours' ? 72 : [24, 48]),
    } as never,
  );

  /** Run the sweep every hour from `from` to `until`. */
  async function runSweeps(from: Date, until: Date): Promise<void> {
    for (let at = from.getTime(); at <= until.getTime(); at += HOUR) {
      clock = new Date(at);
      // oxlint-disable-next-line no-await-in-loop -- one sweep per hour, in order
      await service.sweep(clock, 500);
    }
  }

  return { service, leagues, weeks, bookings, payments, charges, cancelled, runSweeps };
}

describe('VenueLeagueService — a ten-week bowling league (TASK-243m acceptance)', () => {
  it('books ten weeks, charges ten times on schedule and stops after the tenth', async () => {
    const w = world();
    const view = await w.service.start(ORGANIZER, eventIdOf(1), NOW);

    expect(view.league?.weeks).toBe(10);
    expect(view.league?.schedule).toHaveLength(10);
    expect(view.league?.schedule.every((week) => week.state === 'scheduled')).toBe(true);
    expect([...w.bookings.values()].filter((row) => row.status === 'accepted')).toHaveLength(10);

    const last = new Date(FIRST_START.getTime() + 9 * WEEK);
    await w.runSweeps(NOW, new Date(last.getTime() + 3 * WEEK));

    expect(w.charges).toHaveLength(10);
    expect(w.charges.map((charge) => charge.week)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    // Each week once, at its charge instant: 72 hours before it starts.
    for (const charge of w.charges) {
      const starts = FIRST_START.getTime() + (charge.week - 1) * WEEK;
      expect(charge.at.getTime()).toBe(starts - 72 * HOUR);
    }
    expect(new Set(w.charges.map((charge) => charge.key)).size).toBe(10);
    expect([...w.payments.values()].every((payment) => payment.status === 'paid')).toBe(true);
    expect([...w.leagues.values()][0]?.status).toBe('ended');

    const ended = await w.service.view(ORGANIZER, eventIdOf(1), last);
    expect(ended.league?.paidMinor).toBe(10 * PRICE);
    expect(ended.league?.schedule.map((week) => week.state)).toEqual(Array(10).fill('paid'));
  });

  it('a week whose card keeps failing is retried, then left unpaid — its booking and the league go on', async () => {
    const w = world({ declined: [4] });
    await w.service.start(ORGANIZER, eventIdOf(1), NOW);
    const last = new Date(FIRST_START.getTime() + 9 * WEEK);
    await w.runSweeps(NOW, new Date(last.getTime() + 3 * WEEK));

    const fourth = w.charges.filter((charge) => charge.week === 4);
    const chargeAt = new Date(FIRST_START.getTime() + 3 * WEEK - 72 * HOUR);
    // First at the charge instant, then 24 and 48 hours after it, then no more.
    expect(fourth.map((charge) => charge.at)).toEqual([
      chargeAt,
      venueLeagueNextAttemptAt(chargeAt, 1, [24, 48]),
      venueLeagueNextAttemptAt(chargeAt, 2, [24, 48]),
    ]);
    expect(fourth.every((charge) => !charge.succeeded)).toBe(true);
    // Three distinct attempts, three distinct idempotency keys.
    expect(new Set(fourth.map((charge) => charge.key)).size).toBe(3);

    // Every other week was charged once and paid.
    const others = w.charges.filter((charge) => charge.week !== 4);
    expect(others.map((charge) => charge.week)).toEqual([1, 2, 3, 5, 6, 7, 8, 9, 10]);
    expect(others.every((charge) => charge.succeeded)).toBe(true);

    // The fourth week's booking stands, its payment still owed: unpaid, not cancelled.
    const week4 = [...w.weeks.values()].find((week) => week.weekNo === 4)!;
    expect(w.bookings.get(week4.bookingId!)?.status).toBe('accepted');
    expect(w.payments.get(week4.bookingId!)?.status).toBe('due');
    expect(w.cancelled).toEqual([]);

    const view = await w.service.view(ORGANIZER, eventIdOf(1), last);
    const states = view.league?.schedule.map((week) => week.state);
    expect(states?.[3]).toBe('unpaid');
    expect(states?.filter((state) => state === 'paid')).toHaveLength(9);
    expect(view.league?.schedule[3]?.lastFailure).toBe('card_declined');
    expect(view.league?.paidMinor).toBe(9 * PRICE);
    expect(view.league?.totalMinor).toBe(10 * PRICE);
    expect(view.league?.status).toBe('ended');
  });

  it('a week whose lanes are taken keeps the hold’s refusal and is never charged', async () => {
    const w = world({ taken: [6] });
    const view = await w.service.start(ORGANIZER, eventIdOf(1), NOW);
    expect(view.league?.schedule[5]).toMatchObject({
      state: 'unbooked',
      bookingRefusal: 'unit_taken',
    });

    await w.runSweeps(NOW, new Date(FIRST_START.getTime() + 12 * WEEK));
    expect(w.charges.map((charge) => charge.week)).toEqual([1, 2, 3, 4, 5, 7, 8, 9, 10]);
  });

  it('a later week the series makes after the start is written, booked and charged by the sweep', async () => {
    // Only the first four dates exist when the league starts (the materialised window).
    const visible = { value: 4 };
    const w = world({ visible });
    const view = await w.service.start(ORGANIZER, eventIdOf(1), NOW);
    expect(view.league?.schedule).toHaveLength(4);

    visible.value = 10;
    await w.runSweeps(NOW, new Date(FIRST_START.getTime() + 12 * WEEK));
    expect([...w.weeks.values()]).toHaveLength(10);
    expect(w.charges.map((charge) => charge.week)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });
});

describe('VenueLeagueService — cancelling (owner, 2026-11-25)', () => {
  it('stops every later charge and withdraws the weeks not yet started', async () => {
    const w = world();
    await w.service.start(ORGANIZER, eventIdOf(1), NOW);
    // Weeks 1–3 are charged (week 3 at 72 h before it); cancel 48 h before week 3.
    const cancelAt = new Date(FIRST_START.getTime() + 2 * WEEK - 48 * HOUR);
    await w.runSweeps(NOW, cancelAt);
    expect(w.charges.map((charge) => charge.week)).toEqual([1, 2, 3]);

    const view = await w.service.cancel(ORGANIZER, eventIdOf(1), cancelAt);
    expect(view.league?.status).toBe('cancelled');
    // Weeks 3–10 had not started: their bookings are withdrawn (week 3's paid
    // payment is then refunded or kept by the offer's cut-off, the listener's rule).
    expect(w.cancelled).toEqual([3, 4, 5, 6, 7, 8, 9, 10].map(eventIdOf));

    await w.runSweeps(cancelAt, new Date(FIRST_START.getTime() + 12 * WEEK));
    expect(w.charges).toHaveLength(3);
    const states = view.league?.schedule.map((week) => week.state);
    expect(states?.slice(0, 2)).toEqual(['paid', 'paid']);
    expect(states?.slice(3)).toEqual(Array(7).fill('cancelled'));
  });

  it('a series with no running league cannot be cancelled', async () => {
    const w = world();
    await expect(w.service.cancel(ORGANIZER, eventIdOf(1), NOW)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('a cancelled league may be started again', async () => {
    const w = world();
    await w.service.start(ORGANIZER, eventIdOf(1), NOW);
    await w.service.cancel(ORGANIZER, eventIdOf(1), NOW);
    const again = await w.service.view(ORGANIZER, eventIdOf(1), NOW);
    expect(again.league?.status).toBe('cancelled');
    expect(again.offer).toEqual({ weeks: 10, refusal: null });
  });
});

describe('VenueLeagueService — who may start one', () => {
  it('needs a saved card', async () => {
    const w = world({ savedCard: false });
    expect((await w.service.view(ORGANIZER, eventIdOf(1), NOW)).offer).toEqual({
      weeks: 10,
      refusal: 'no_saved_card',
    });
    await expect(w.service.start(ORGANIZER, eventIdOf(1), NOW)).rejects.toBeInstanceOf(
      VenueLeagueRejectedError,
    );
    expect(w.bookings.size).toBe(0);
  });

  it('needs a weekly series ended by a count', async () => {
    const w = world({ rrule: 'FREQ=WEEKLY;UNTIL=20270301T000000Z' });
    await expect(w.service.start(ORGANIZER, eventIdOf(1), NOW)).rejects.toMatchObject({
      reason: 'not_weekly',
    });
  });

  it('is one league per series', async () => {
    const w = world();
    await w.service.start(ORGANIZER, eventIdOf(1), NOW);
    await expect(w.service.start(ORGANIZER, eventIdOf(2), NOW)).rejects.toMatchObject({
      reason: 'already_league',
    });
    expect(w.bookings.size).toBe(10);
  });

  it('is the organizer’s alone', async () => {
    const w = world();
    await expect(
      w.service.start('ffffffff-0000-4000-8000-00000000f001', eventIdOf(1), NOW),
    ).rejects.toMatchObject({ reason: 'not_found' });
  });
});
