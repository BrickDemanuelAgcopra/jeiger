/**
 * What a restaurant surface offers, and where its links point (P81b ·
 * TASK-081b).
 *
 * The point of every assertion here is that a **screen cannot offer a control
 * the API would refuse**, and cannot fail to offer one it would accept. So the
 * action tables are swept against the same primitives `ReservationService` and
 * `WaitlistService` ask under their row locks, rather than compared to a list
 * written out by hand — a hand-written list would agree today and drift the
 * first time a transition changes.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  GUEST_RESERVATION_ACTIONS,
  RESERVATION_HOST_ACTIONS,
  RESERVATION_HOST_ACTION_STATUS,
  RESERVATION_STATUSES,
  RESTAURANT_DEEP_LINK_TEMPLATES,
  SLOT_PERIODS,
  WAITLIST_HOST_ACTIONS,
  WAITLIST_HOST_ACTION_STATUS,
  WAITLIST_STATUSES,
  bookingLinkPath,
  canTransitionReservation,
  canTransitionWaitlist,
  groupSlotsByPeriod,
  guestReservationActionsFor,
  hostReservationActionsFor,
  isModifiableReservation,
  localDateOf,
  noShowAllowed,
  periodOf,
  reservationDates,
  reservationPath,
  waitlistHostActionsFor,
  waitlistPartyPath,
  waitlistStatusPath,
  type ReservationSlot,
} from '../src/index.js';

const GRACE = 15;
const START = new Date('2026-04-10T18:00:00.000Z');

describe('paths', () => {
  it('are the ones the seeded notification copy already carries', () => {
    /*
     * The whole of q541 is a deep link that silently pointed nowhere. These two
     * templates are in `restaurant-copy.ts`; if either helper's shape moves,
     * every reservation reminder and every waitlist message already sent would
     * open the app's front door instead of the thing it is about.
     */
    expect(RESTAURANT_DEEP_LINK_TEMPLATES.reservation).toBe('/reservations/{{reservationId}}');
    expect(RESTAURANT_DEEP_LINK_TEMPLATES.waitlistParty).toBe('/waitlist/{{partyId}}');

    expect(reservationPath('abc')).toBe('/reservations/abc');
    expect(waitlistPartyPath('abc')).toBe('/waitlist/abc');
  });

  it('put a status token in the query, never in the path', () => {
    // `t` is in the API's SENSITIVE_KEYS, which is what keeps it out of pino
    // and OTel. A path segment would be in every access log instead.
    expect(waitlistStatusPath()).toBe('/waitlist/status');
    expect(waitlistStatusPath('tok en/1')).toBe('/waitlist/status?t=tok%20en%2F1');
  });

  it('escapes an id rather than pasting it into a URL', () => {
    expect(reservationPath('../admin')).toBe('/reservations/..%2Fadmin');
    expect(bookingLinkPath('a/b')).toBe('/book/a%2Fb');
  });
});

describe('the actions the front of house is offered', () => {
  it('are exactly the transitions the service would accept, at every status', () => {
    for (const status of RESERVATION_STATUSES) {
      // Well after the start, so the grace is satisfied and the only rule left
      // is the transition table itself.
      const late = new Date(START.getTime() + 60 * 60_000);
      const offered = hostReservationActionsFor({
        status,
        startsAt: START,
        now: late,
        graceMinutes: GRACE,
      });
      const legal = RESERVATION_HOST_ACTIONS.filter((action) =>
        canTransitionReservation(status, RESERVATION_HOST_ACTION_STATUS[action]),
      );
      expect(offered).toEqual(legal);
    }
  });

  it('withholds a no-show until the grace has passed, and offers the rest', () => {
    const early = new Date(START.getTime() + (GRACE - 1) * 60_000);
    expect(noShowAllowed(START, early, GRACE)).toBe(false);

    const offered = hostReservationActionsFor({
      status: 'confirmed',
      startsAt: START,
      now: early,
      graceMinutes: GRACE,
    });
    expect(offered).not.toContain('no_show');
    // The rest of the shift's work is untouched: a guest who turned up early
    // is still seated.
    expect(offered).toEqual(['arrive', 'seat', 'cancel']);

    const due = new Date(START.getTime() + GRACE * 60_000);
    expect(
      hostReservationActionsFor({
        status: 'confirmed',
        startsAt: START,
        now: due,
        graceMinutes: GRACE,
      }),
    ).toContain('no_show');
  });

  it('offers nothing on a booking that is over', () => {
    for (const status of ['completed', 'cancelled', 'no_show', 'expired'] as const) {
      expect(
        hostReservationActionsFor({
          status,
          startsAt: START,
          now: new Date(),
          graceMinutes: GRACE,
        }),
      ).toEqual([]);
    }
  });
});

describe('the actions the queue is offered', () => {
  it('are exactly the transitions the service would accept, at every status', () => {
    for (const status of WAITLIST_STATUSES) {
      expect(waitlistHostActionsFor(status)).toEqual(
        WAITLIST_HOST_ACTIONS.filter((action) =>
          canTransitionWaitlist(status, WAITLIST_HOST_ACTION_STATUS[action]),
        ),
      );
    }
  });

  it('does not offer to tell a notified party again', () => {
    // "The head is told once" is the rule the line is built on; a second
    // "your table is ready" is the failure it exists to prevent.
    expect(waitlistHostActionsFor('waiting')).toContain('notify');
    expect(waitlistHostActionsFor('notified')).not.toContain('notify');
    expect(waitlistHostActionsFor('notified')).toEqual(['seat', 'remove', 'no_show']);
  });
});

describe('the actions a guest is offered on their own booking', () => {
  it('offers a change only where the service allows one', () => {
    for (const status of RESERVATION_STATUSES) {
      expect(guestReservationActionsFor(status).includes('modify')).toBe(
        isModifiableReservation(status),
      );
    }
  });

  it('lets a hold be given back, though it cannot be changed', () => {
    expect(guestReservationActionsFor('held')).toEqual(['cancel']);
    expect(guestReservationActionsFor('confirmed')).toEqual(['modify', 'cancel']);
  });

  it('offers nothing once the booking is closed', () => {
    for (const status of ['completed', 'cancelled', 'no_show', 'expired'] as const) {
      expect(guestReservationActionsFor(status)).toEqual([]);
    }
  });

  it('never offers an action outside the vocabulary', () => {
    for (const status of RESERVATION_STATUSES) {
      for (const action of guestReservationActionsFor(status)) {
        expect(GUEST_RESERVATION_ACTIONS).toContain(action);
      }
    }
  });
});

const slot = (iso: string): ReservationSlot => ({ startsAt: new Date(iso), areaIds: [] });

describe('the availability picker’s buckets', () => {
  it('reads the hour in the venue’s zone, not the reader’s', () => {
    /*
     * One instant, three answers. 19:30 UTC on a July evening is half past
     * nine at night in Madrid, half past three in the afternoon in New York
     * and half past four the next morning in Tokyo — so the same booking is an
     * evening table, an afternoon table and a small-hours table depending on
     * where the table is. Nothing about the reader enters into it.
     */
    const at = new Date('2026-07-01T19:30:00.000Z');
    expect(periodOf(at, 'Europe/Madrid')).toBe('evening');
    expect(periodOf(at, 'America/New_York')).toBe('afternoon');
    expect(periodOf(at, 'Asia/Tokyo')).toBe('morning');
  });

  it('puts midnight in the morning, not in the evening before', () => {
    // `hourCycle: 'h23'` is the reason: `'h24'` renders midnight as 24 and
    // `hour12` as 12, and both would land it in `evening`.
    expect(periodOf(new Date('2026-07-01T00:00:00.000Z'), 'UTC')).toBe('morning');
    expect(periodOf(new Date('2026-07-01T16:59:00.000Z'), 'UTC')).toBe('afternoon');
    expect(periodOf(new Date('2026-07-01T17:00:00.000Z'), 'UTC')).toBe('evening');
  });

  it('orders the groups and the slots inside them, and drops an empty bucket', () => {
    const groups = groupSlotsByPeriod(
      [
        slot('2026-07-01T19:00:00.000Z'),
        slot('2026-07-01T09:00:00.000Z'),
        slot('2026-07-01T18:00:00.000Z'),
      ],
      'UTC',
    );

    expect(groups.map((group) => group.period)).toEqual(['morning', 'evening']);
    expect(groups[1]?.slots.map((entry) => entry.startsAt.toISOString())).toEqual([
      '2026-07-01T18:00:00.000Z',
      '2026-07-01T19:00:00.000Z',
    ]);
  });

  it('loses no slot, whatever the zone', () => {
    const slots = Array.from({ length: 48 }, (_, index) =>
      slot(new Date(Date.UTC(2026, 6, 1, 0, index * 30)).toISOString()),
    );
    for (const zone of [
      'UTC',
      'Europe/Madrid',
      'America/New_York',
      'Asia/Tokyo',
      'Pacific/Chatham',
    ]) {
      const groups = groupSlotsByPeriod(slots, zone);
      expect(groups.flatMap((group) => group.slots)).toHaveLength(slots.length);
      for (const group of groups) expect(SLOT_PERIODS).toContain(group.period);
    }
  });

  it('is empty for a day with nothing on offer', () => {
    expect(groupSlotsByPeriod([], 'UTC')).toEqual([]);
  });
});

/*
 * P94e: the phone draws the same picker, and its Hermes has neither
 * `Array.prototype.toSorted` nor a dependable `formatToParts` (the P56 and P88g
 * findings). So both helpers are run with the two methods taken away, and must
 * give exactly the answer they give with them — a helper that reached for
 * either would throw here, which is what a red screen on a phone looks like.
 */
/** Take away the two methods the phone's Hermes lacks, for one test. */
function asHermes(): void {
  vi.spyOn(Intl.DateTimeFormat.prototype, 'formatToParts').mockImplementation(() => {
    throw new TypeError('formatToParts is not a function');
  });
  vi.spyOn(Array.prototype, 'toSorted').mockImplementation(() => {
    throw new TypeError('toSorted is not a function');
  });
}

describe('the picker on a runtime without formatToParts or toSorted', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const zones = ['UTC', 'Europe/London', 'America/Los_Angeles', 'Asia/Tokyo', 'Pacific/Chatham'];
  const instants = [
    '2026-06-15T23:30:00.000Z',
    '2026-03-29T00:30:00.000Z',
    '2026-10-25T01:30:00.000Z',
    '2026-12-31T12:00:00.000Z',
  ];

  it('offers the same dates, starting from the same local today', () => {
    const expected = zones.flatMap((zone) =>
      instants.map((at) => {
        // The reference is the engine's own `localDateOf`, run before the
        // methods are taken away.
        expect(reservationDates(zone, new Date(at), 0)).toEqual([localDateOf(zone, new Date(at))]);
        return reservationDates(zone, new Date(at), 3);
      }),
    );

    asHermes();
    const actual = zones.flatMap((zone) =>
      instants.map((at) => reservationDates(zone, new Date(at), 3)),
    );
    expect(actual).toEqual(expected);
  });

  it('groups the same slots into the same buckets', () => {
    const slots = [19, 9, 13, 0, 23, 17].map((hour) =>
      slot(new Date(Date.UTC(2026, 6, 1, hour)).toISOString()),
    );
    const expected = zones.map((zone) => groupSlotsByPeriod(slots, zone));

    asHermes();
    expect(zones.map((zone) => groupSlotsByPeriod(slots, zone))).toEqual(expected);
  });

  it('falls back to the UTC date for a zone the runtime does not know', () => {
    expect(reservationDates('Not/AZone', new Date('2026-06-15T23:30:00.000Z'), 1)).toEqual([
      '2026-06-15',
      '2026-06-16',
    ]);
  });
});
