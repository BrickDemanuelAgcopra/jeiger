import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  VenueLeagueSchema,
  venueLeagueChargeAt,
  venueLeagueNextAttemptAt,
  venueLeagueWeeksOf,
  venueLeagueWeekState,
} from '../src/venue-leagues.js';

const HOUR = 3_600_000;
const START = new Date('2026-12-01T19:00:00.000Z');

describe('venueLeagueWeeksOf (TASK-243m)', () => {
  it('takes a weekly rule ended by a count, on one day at most', () => {
    expect(venueLeagueWeeksOf('FREQ=WEEKLY;COUNT=10', 52)).toBe(10);
    expect(venueLeagueWeeksOf('FREQ=WEEKLY;INTERVAL=1;BYDAY=TU;COUNT=10', 52)).toBe(10);
    expect(venueLeagueWeeksOf('freq=weekly;count=8', 52)).toBe(8);
  });

  it('caps the weeks at the series’ own cap', () => {
    expect(venueLeagueWeeksOf('FREQ=WEEKLY;COUNT=60', 52)).toBe(52);
  });

  it('refuses everything that is not a set number of weekly dates', () => {
    expect(venueLeagueWeeksOf('FREQ=DAILY;COUNT=10', 52)).toBeNull();
    expect(venueLeagueWeeksOf('FREQ=MONTHLY;COUNT=10', 52)).toBeNull();
    expect(venueLeagueWeeksOf('FREQ=WEEKLY;INTERVAL=2;COUNT=10', 52)).toBeNull();
    expect(venueLeagueWeeksOf('FREQ=WEEKLY;BYDAY=TU,TH;COUNT=10', 52)).toBeNull();
    expect(venueLeagueWeeksOf('FREQ=WEEKLY;UNTIL=20270301T000000Z', 52)).toBeNull();
    expect(venueLeagueWeeksOf('FREQ=WEEKLY', 52)).toBeNull();
    expect(venueLeagueWeeksOf('FREQ=WEEKLY;COUNT=1', 52)).toBeNull();
  });
});

describe('the charge schedule', () => {
  it('charges a week its lead before it starts', () => {
    expect(venueLeagueChargeAt(START, 72)).toEqual(new Date(START.getTime() - 72 * HOUR));
  });

  it('tries first at the charge instant, then at each offset from it, then stops', () => {
    const at = venueLeagueChargeAt(START, 72);
    expect(venueLeagueNextAttemptAt(at, 0, [24, 48])).toEqual(at);
    expect(venueLeagueNextAttemptAt(at, 1, [24, 48])).toEqual(new Date(at.getTime() + 24 * HOUR));
    expect(venueLeagueNextAttemptAt(at, 2, [24, 48])).toEqual(new Date(at.getTime() + 48 * HOUR));
    expect(venueLeagueNextAttemptAt(at, 3, [24, 48])).toBeNull();
    expect(venueLeagueNextAttemptAt(at, 1, [])).toBeNull();
  });

  it('makes at most one more attempt than there are retries, never fewer than one', () => {
    fc.assert(
      fc.property(fc.uniqueArray(fc.integer({ min: 1, max: 500 }), { maxLength: 6 }), (raw) => {
        const retries = raw.toSorted((a, b) => a - b);
        const at = venueLeagueChargeAt(START, 72);
        let attempts = 0;
        while (venueLeagueNextAttemptAt(at, attempts, retries) !== null) attempts += 1;
        expect(attempts).toBe(retries.length + 1);
      }),
      { seed: 243_013, numRuns: 100 },
    );
  });
});

describe('venueLeagueWeekState', () => {
  const booked = {
    bookingStatus: 'accepted',
    paymentStatus: 'due',
    attempts: 0,
    nextAttemptAt: START,
  };

  it('reads each week from its booking and its payment', () => {
    expect(venueLeagueWeekState(booked)).toBe('scheduled');
    expect(venueLeagueWeekState({ ...booked, paymentStatus: 'paid', attempts: 1 })).toBe('paid');
    expect(venueLeagueWeekState({ ...booked, paymentStatus: 'refunded' })).toBe('refunded');
    expect(venueLeagueWeekState({ ...booked, bookingStatus: null, paymentStatus: null })).toBe(
      'unbooked',
    );
    expect(
      venueLeagueWeekState({ ...booked, bookingStatus: 'cancelled', paymentStatus: 'void' }),
    ).toBe('cancelled');
    expect(venueLeagueWeekState({ ...booked, attempts: 1 })).toBe('retrying');
    expect(
      venueLeagueWeekState({ ...booked, attempts: 1, nextAttemptAt: null, inFlight: true }),
    ).toBe('retrying');
  });

  it('a spent schedule leaves the week unpaid, its booking standing', () => {
    expect(venueLeagueWeekState({ ...booked, attempts: 3, nextAttemptAt: null })).toBe('unpaid');
  });
});

describe('VenueLeagueSchema', () => {
  it('is strict', () => {
    const league = {
      id: '11111111-1111-4111-8111-111111111111',
      seriesId: '22222222-2222-4222-8222-222222222222',
      businessId: '33333333-3333-4333-8333-333333333333',
      status: 'active',
      weeks: 10,
      currency: 'USD',
      totalMinor: 0,
      paidMinor: 0,
      createdAt: START.toISOString(),
      cancelledAt: null,
      schedule: [],
    };
    expect(VenueLeagueSchema.parse(league)).toEqual(league);
    expect(VenueLeagueSchema.safeParse({ ...league, extra: 1 }).success).toBe(false);
  });
});
