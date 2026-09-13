/**
 * `venue_bookings`' machine and the availability hint (`EVT-4`, `RST-4`, PDD §8.5).
 *
 * Every transition is asserted both ways — the pairs that are allowed and every
 * pair that is not — because a machine tested only on its happy path is a
 * machine whose forbidden edges are an accident.
 */

import { describe, expect, it } from 'vitest';

import type { VenueAvailability } from '../src/business.js';
import {
  ACTIVE_VENUE_BOOKING_STATUSES,
  BookingSlotSchema,
  VENUE_BOOKING_DECISIONS,
  VENUE_BOOKING_DECISION_STATUS,
  VENUE_BOOKING_STATUSES,
  VENUE_BOOKING_TRANSITIONS,
  VenueBookingListQuerySchema,
  VenueBookingProposeTimeSchema,
  canTransitionVenueBooking,
  evaluateVenueAvailability,
  isActiveVenueBooking,
  type VenueAvailabilityInput,
  type VenueBookingStatus,
} from '../src/venue-booking.js';

const ALLOWED: ReadonlyArray<readonly [VenueBookingStatus, VenueBookingStatus]> = [
  ['requested', 'accepted'],
  ['requested', 'declined'],
  ['requested', 'proposed_time'],
  ['requested', 'cancelled'],
  ['proposed_time', 'accepted'],
  ['proposed_time', 'declined'],
  ['proposed_time', 'cancelled'],
  ['accepted', 'cancelled'],
];

describe('the booking machine', () => {
  it('allows exactly the listed transitions', () => {
    for (const from of VENUE_BOOKING_STATUSES) {
      for (const to of VENUE_BOOKING_STATUSES) {
        const expected = ALLOWED.some(([a, b]) => a === from && b === to);
        expect(canTransitionVenueBooking(from, to), `${from} → ${to}`).toBe(expected);
      }
    }
  });

  it('never lets an accepted booking be declined or re-proposed', () => {
    expect(canTransitionVenueBooking('accepted', 'declined')).toBe(false);
    expect(canTransitionVenueBooking('accepted', 'proposed_time')).toBe(false);
  });

  it('treats declined and cancelled as terminal', () => {
    expect(VENUE_BOOKING_TRANSITIONS.declined).toEqual([]);
    expect(VENUE_BOOKING_TRANSITIONS.cancelled).toEqual([]);
  });

  it('counts requested, accepted and proposed_time as active', () => {
    expect([...ACTIVE_VENUE_BOOKING_STATUSES].toSorted()).toEqual(
      ['accepted', 'proposed_time', 'requested'].toSorted(),
    );
    expect(isActiveVenueBooking('declined')).toBe(false);
    expect(isActiveVenueBooking('cancelled')).toBe(false);
  });

  it('maps every decision to a status a request may move to', () => {
    for (const decision of VENUE_BOOKING_DECISIONS) {
      expect(canTransitionVenueBooking('requested', VENUE_BOOKING_DECISION_STATUS[decision])).toBe(
        true,
      );
    }
  });
});

describe('the request shapes', () => {
  it('refuses a slot that ends before it starts', () => {
    expect(
      BookingSlotSchema.safeParse({ start: '2026-10-01T20:00:00Z', end: '2026-10-01T19:00:00Z' })
        .success,
    ).toBe(false);
    expect(
      BookingSlotSchema.safeParse({ start: '2026-10-01T20:00:00Z', end: '2026-10-01T20:00:00Z' })
        .success,
    ).toBe(false);
  });

  it('accepts a proposed time with an optional note and nothing else', () => {
    const slot = { start: '2026-10-01T19:00:00Z', end: '2026-10-01T21:00:00Z' };
    expect(VenueBookingProposeTimeSchema.safeParse({ slot }).success).toBe(true);
    expect(VenueBookingProposeTimeSchema.safeParse({ slot, notes: 'Thursday?' }).success).toBe(
      true,
    );
    expect(VenueBookingProposeTimeSchema.safeParse({ slot, price: 1 }).success).toBe(false);
  });

  it('bounds the list query', () => {
    expect(VenueBookingListQuerySchema.safeParse({ limit: 101 }).success).toBe(false);
    expect(VenueBookingListQuerySchema.safeParse({ status: 'accepted' }).success).toBe(true);
  });
});

describe('evaluateVenueAvailability', () => {
  /** Friday 2026-10-02 in Berlin (UTC+2): the venue takes events 18:00–23:00. */
  const availability: VenueAvailability = {
    weekly: { '5': [{ opens: '18:00', closes: '23:00' }] },
    blackoutDates: ['2026-10-09'],
    maxAdvanceDays: 60,
    minNoticeHours: 48,
  };
  const now = new Date('2026-09-20T12:00:00Z');

  function input(overrides: Partial<VenueAvailabilityInput> = {}): VenueAvailabilityInput {
    return {
      availability,
      timezone: 'Europe/Berlin',
      capacity: 40,
      blockedPlaces: 0,
      // 19:00–21:00 Berlin time.
      slotStart: new Date('2026-10-02T17:00:00Z'),
      slotEnd: new Date('2026-10-02T19:00:00Z'),
      partySize: 10,
      now,
      ...overrides,
    };
  }

  it('reports a slot inside a declared window with room as available', () => {
    expect(evaluateVenueAvailability(input())).toEqual({
      status: 'available',
      remainingCapacity: 40,
    });
  });

  it('reports a slot in the past before anything else', () => {
    expect(evaluateVenueAvailability(input({ now: new Date('2026-10-03T00:00:00Z') })).status).toBe(
      'past',
    );
  });

  it('honours the notice period and the advance ceiling', () => {
    expect(evaluateVenueAvailability(input({ now: new Date('2026-10-01T12:00:00Z') })).status).toBe(
      'insufficient_notice',
    );
    expect(
      evaluateVenueAvailability(
        input({
          slotStart: new Date('2026-12-04T18:00:00Z'),
          slotEnd: new Date('2026-12-04T20:00:00Z'),
        }),
      ).status,
    ).toBe('too_far_ahead');
  });

  it('reports a blackout date as a blackout, not merely as closed', () => {
    expect(
      evaluateVenueAvailability(
        input({
          slotStart: new Date('2026-10-09T17:00:00Z'),
          slotEnd: new Date('2026-10-09T19:00:00Z'),
        }),
      ).status,
    ).toBe('blackout');
  });

  it('reports a slot that runs past the window as outside availability', () => {
    // 22:00–00:00 Berlin: starts inside the window, ends after it closes.
    expect(
      evaluateVenueAvailability(
        input({
          slotStart: new Date('2026-10-02T20:00:00Z'),
          slotEnd: new Date('2026-10-02T22:00:00Z'),
        }),
      ).status,
    ).toBe('outside_availability');
    // A Thursday, when nothing is declared.
    expect(
      evaluateVenueAvailability(
        input({
          slotStart: new Date('2026-10-01T17:00:00Z'),
          slotEnd: new Date('2026-10-01T19:00:00Z'),
        }),
      ).status,
    ).toBe('outside_availability');
  });

  it('reports a party that does not fit beside accepted bookings', () => {
    expect(evaluateVenueAvailability(input({ blockedPlaces: 35 }))).toEqual({
      status: 'over_capacity',
      remainingCapacity: 5,
    });
  });

  it('says unstated when there is nothing to compare with, and still checks capacity', () => {
    expect(evaluateVenueAvailability(input({ availability: null }))).toEqual({
      status: 'unstated',
      remainingCapacity: 40,
    });
    expect(evaluateVenueAvailability(input({ availability: null, partySize: 41 })).status).toBe(
      'over_capacity',
    );
    expect(evaluateVenueAvailability(input({ timezone: null })).status).toBe('unstated');
  });

  it('leaves remaining capacity unknown when occupancy could not be read', () => {
    expect(evaluateVenueAvailability(input({ blockedPlaces: null }))).toEqual({
      status: 'available',
      remainingCapacity: null,
    });
  });
});
