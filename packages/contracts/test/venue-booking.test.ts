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
  InboxRoutingSubjectSchema,
  VENUE_REQUEST_TRIGGERS,
  VenueRequestTriggerSchema,
  VenueRoutingSchema,
  canTransitionVenueBooking,
  evaluateVenueAvailability,
  isActiveVenueBooking,
  venueBookingAwaitsVenue,
  venueBookingStatusAt,
  occupancyOf,
  placesHeldFor,
  slotsOverlap,
  type OccupyingBooking,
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
  // TASK-241c: an instant booking's hold is confirmed, lapses or is withdrawn.
  ['held', 'accepted'],
  ['held', 'expired'],
  ['held', 'cancelled'],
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

  it('counts requested, accepted, proposed_time and (TASK-241c) held as active', () => {
    expect([...ACTIVE_VENUE_BOOKING_STATUSES].toSorted()).toEqual(
      ['accepted', 'held', 'proposed_time', 'requested'].toSorted(),
    );
    expect(isActiveVenueBooking('declined')).toBe(false);
    expect(isActiveVenueBooking('cancelled')).toBe(false);
    expect(isActiveVenueBooking('expired')).toBe(false);
  });

  it('waits on the venue only for a request or its own proposed time', () => {
    const waiting = VENUE_BOOKING_STATUSES.filter((status) => venueBookingAwaitsVenue(status));
    expect([...waiting].toSorted()).toEqual(['proposed_time', 'requested']);
    // Each one is a status the venue can still answer with every decision but propose.
    for (const status of waiting) {
      expect(canTransitionVenueBooking(status, 'accepted'), status).toBe(true);
    }
    expect(venueBookingAwaitsVenue('accepted')).toBe(false);
    expect(venueBookingAwaitsVenue('held')).toBe(false);
  });

  it('reads a hold as expired at its deadline (TASK-241c)', () => {
    const now = new Date('2026-12-01T18:00:00.000Z');
    expect(
      venueBookingStatusAt(
        { status: 'held', holdExpiresAt: new Date('2026-12-01T18:00:00.000Z') },
        now,
      ),
    ).toBe('expired');
    expect(
      venueBookingStatusAt(
        { status: 'held', holdExpiresAt: new Date('2026-12-01T18:00:01.000Z') },
        now,
      ),
    ).toBe('held');
    expect(venueBookingStatusAt({ status: 'accepted', holdExpiresAt: null }, now)).toBe('accepted');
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

/*
 * ---------------------------------------------------------------------------
 * Occupancy — the capacity view P54's bookings calendar draws
 * ---------------------------------------------------------------------------
 *
 * The properties are exercised over a deterministic pseudo-random sweep against
 * a naive reference implementation, the convention `fees.test.ts` established:
 * there is no `fast-check` in this package and this file does not add one, and
 * a seeded generator keeps a failure reproducible without a shrinker.
 *
 * What is being defended is the agreement between this arithmetic and the SQL
 * in `VenueBookingStore.placesHeld` — `start < otherEnd AND end > otherStart`
 * over accepted rows only. If the two ever disagree, a venue's screen says a
 * party fits and the API refuses it, which is the worst of both.
 */

/** A reproducible generator. Mulberry32, as `fees.test.ts` uses. */
function occupancyRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const HOUR = 3_600_000;
const EPOCH = Date.parse('2026-04-01T00:00:00.000Z');

function booking(
  id: string,
  status: VenueBookingStatus,
  startHour: number,
  hours: number,
  partySize: number,
): OccupyingBooking {
  return {
    id,
    status,
    partySize,
    slotStart: new Date(EPOCH + startHour * HOUR).toISOString(),
    slotEnd: new Date(EPOCH + (startHour + hours) * HOUR).toISOString(),
  };
}

function span(startHour: number, hours: number): { start: Date; end: Date } {
  return {
    start: new Date(EPOCH + startHour * HOUR),
    end: new Date(EPOCH + (startHour + hours) * HOUR),
  };
}

describe('slotsOverlap', () => {
  it('is half-open, so back-to-back slots do not overlap', () => {
    expect(slotsOverlap(span(0, 2), span(2, 2))).toBe(false);
    expect(slotsOverlap(span(2, 2), span(0, 2))).toBe(false);
  });

  it('finds an overlap of any length, in either direction', () => {
    expect(slotsOverlap(span(0, 2), span(1, 2))).toBe(true);
    expect(slotsOverlap(span(1, 2), span(0, 2))).toBe(true);
    // One wholly inside the other, both ways round.
    expect(slotsOverlap(span(0, 6), span(2, 1))).toBe(true);
    expect(slotsOverlap(span(2, 1), span(0, 6))).toBe(true);
  });

  it('is symmetric, and every slot overlaps itself', () => {
    const random = occupancyRng(0x5ea7);
    for (let index = 0; index < 2_000; index += 1) {
      const a = span(Math.floor(random() * 48), 1 + Math.floor(random() * 6));
      const b = span(Math.floor(random() * 48), 1 + Math.floor(random() * 6));
      expect(slotsOverlap(a, b)).toBe(slotsOverlap(b, a));
      expect(slotsOverlap(a, a)).toBe(true);
    }
  });
});

describe('placesHeldFor', () => {
  it('counts accepted rows only — a request holds nothing until somebody agrees', () => {
    const rows = [
      booking('a', 'accepted', 18, 2, 10),
      booking('b', 'requested', 18, 2, 10),
      booking('c', 'proposed_time', 18, 2, 10),
      booking('d', 'declined', 18, 2, 10),
      booking('e', 'cancelled', 18, 2, 10),
    ];
    expect(placesHeldFor(rows, span(18, 2))).toBe(10);
  });

  it('leaves out the excepted booking, so a row never counts against itself', () => {
    const rows = [booking('a', 'accepted', 18, 2, 10), booking('b', 'accepted', 19, 2, 6)];
    expect(placesHeldFor(rows, span(18, 2))).toBe(16);
    expect(placesHeldFor(rows, span(18, 2), { exceptId: 'a' })).toBe(6);
    expect(placesHeldFor(rows, span(18, 2), { exceptId: 'b' })).toBe(10);
  });

  it('holds nothing against a back-to-back slot', () => {
    const rows = [booking('a', 'accepted', 18, 2, 40)];
    expect(placesHeldFor(rows, span(20, 2))).toBe(0);
    expect(placesHeldFor(rows, span(16, 2))).toBe(0);
  });

  it('accepts Date slots as readily as ISO strings', () => {
    const iso = booking('a', 'accepted', 18, 2, 10);
    const dates: OccupyingBooking = {
      ...iso,
      slotStart: new Date(iso.slotStart as string),
      slotEnd: new Date(iso.slotEnd as string),
    };
    expect(placesHeldFor([dates], span(18, 2))).toBe(10);
  });

  it('agrees with a naive reference over a deterministic sweep', () => {
    const random = occupancyRng(0x0c0ffee);

    for (let round = 0; round < 500; round += 1) {
      const rows: OccupyingBooking[] = [];
      const count = 1 + Math.floor(random() * 8);
      for (let index = 0; index < count; index += 1) {
        rows.push(
          booking(
            `b${index}`,
            VENUE_BOOKING_STATUSES[
              Math.floor(random() * VENUE_BOOKING_STATUSES.length)
            ] as VenueBookingStatus,
            Math.floor(random() * 48),
            1 + Math.floor(random() * 5),
            1 + Math.floor(random() * 20),
          ),
        );
      }
      const asked = span(Math.floor(random() * 48), 1 + Math.floor(random() * 5));
      const exceptId = random() < 0.4 ? `b${Math.floor(random() * count)}` : undefined;

      // The reference: `VenueBookingStore.placesHeld`'s SQL predicate, written out.
      const expected = rows
        .filter((row) => row.status === 'accepted')
        .filter((row) => exceptId === undefined || row.id !== exceptId)
        .filter(
          (row) =>
            Date.parse(row.slotStart as string) < asked.end.getTime() &&
            Date.parse(row.slotEnd as string) > asked.start.getTime(),
        )
        .reduce((sum, row) => sum + row.partySize, 0);

      expect(placesHeldFor(rows, asked, exceptId === undefined ? {} : { exceptId })).toBe(expected);
    }
  });

  it('never decreases when a window grows', () => {
    const random = occupancyRng(0xbeef);
    for (let round = 0; round < 500; round += 1) {
      const rows = Array.from({ length: 5 }, (_unused, index) =>
        booking(
          `b${index}`,
          'accepted',
          Math.floor(random() * 24),
          1 + Math.floor(random() * 4),
          1 + Math.floor(random() * 10),
        ),
      );
      const start = Math.floor(random() * 20);
      expect(placesHeldFor(rows, span(start, 4))).toBeGreaterThanOrEqual(
        placesHeldFor(rows, span(start, 1)),
      );
    }
  });
});

describe('occupancyOf', () => {
  const others = [booking('other', 'accepted', 18, 2, 18)];

  it('reports what is held, what is left and whether this party fits', () => {
    const mine = booking('mine', 'requested', 18, 2, 6);
    expect(occupancyOf([...others, mine], mine, 40)).toEqual({
      capacity: 40,
      held: 18,
      partySize: 6,
      remaining: 22,
      fits: true,
    });
  });

  it('says a party does not fit when it would overflow, exactly at the boundary', () => {
    const exact = booking('mine', 'requested', 18, 2, 22);
    expect(occupancyOf([...others, exact], exact, 40).fits).toBe(true);

    const oneTooMany = booking('mine', 'requested', 18, 2, 23);
    expect(occupancyOf([...others, oneTooMany], oneTooMany, 40).fits).toBe(false);
  });

  it('leaves remaining and fits null when no capacity is stated — an unknown is not a zero', () => {
    const mine = booking('mine', 'requested', 18, 2, 6);
    expect(occupancyOf([...others, mine], mine, null)).toEqual({
      capacity: null,
      held: 18,
      partySize: 6,
      remaining: null,
      fits: null,
    });
  });

  it('never counts an accepted booking against itself', () => {
    const mine = booking('mine', 'accepted', 18, 2, 6);
    const view = occupancyOf([...others, mine], mine, 40);
    expect(view.held).toBe(18);
    expect(view.fits).toBe(true);
  });

  it('clamps remaining at zero rather than reporting a negative', () => {
    const crowded = [booking('a', 'accepted', 18, 2, 50)];
    const mine = booking('mine', 'requested', 18, 2, 1);
    const view = occupancyOf([...crowded, mine], mine, 40);
    expect(view.held).toBe(50);
    expect(view.remaining).toBe(0);
    expect(view.fits).toBe(false);
  });
});

describe('the routing explainer', () => {
  it('accepts what the API answers', () => {
    const parsed = VenueRoutingSchema.parse({
      requestTrigger: 'confirmed',
      subjects: [
        { subjectType: 'venue_booking', decidable: true },
        { subjectType: 'theme_notice', decidable: false },
      ],
      threadPermission: 'permission.inbox.manage',
      decisionPermission: 'permission.reservation.manage',
      threadHolders: 3,
      decisionHolders: 2,
      venueCapable: true,
      capacity: 40,
    });
    expect(parsed.requestTrigger).toBe('confirmed');
    expect(parsed.subjects).toHaveLength(2);
  });

  it('names the two triggers PDD §8.5 draws, and nothing else', () => {
    expect([...VENUE_REQUEST_TRIGGERS]).toEqual(['sent', 'confirmed']);
    expect(() => VenueRequestTriggerSchema.parse('published')).toThrow();
  });

  it('refuses a subject type nobody routes', () => {
    expect(() =>
      InboxRoutingSubjectSchema.parse({ subjectType: 'quote_request', decidable: true }),
    ).toThrow();
  });

  it('carries no capacity for a venue that stated none', () => {
    const parsed = VenueRoutingSchema.parse({
      requestTrigger: 'sent',
      subjects: [],
      threadPermission: 'permission.inbox.manage',
      decisionPermission: 'permission.reservation.manage',
      threadHolders: 0,
      decisionHolders: 0,
      venueCapable: false,
      capacity: null,
    });
    expect(parsed.capacity).toBeNull();
  });
});
