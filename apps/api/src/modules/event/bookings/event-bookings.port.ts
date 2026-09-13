/**
 * `EVENT_BOOKINGS` — what a venue booking needs to know about its event
 * (`EVT-4`, `RST-4`, PDD §8.5; P44).
 *
 * `modules/restaurant` owns `venue_bookings` and may not read `events`,
 * `event_themes` or `event_participants`. It is woken by `event.sent`,
 * `event.confirmed`, `event.updated` and `event.cancelled`, whose payloads carry
 * ids and nothing else (`EventEvents`' rule), so it asks here. The answer is the
 * facts a booking is made of — the slot, the party, the venue, the themes — and
 * never a contact: who the participants *are* is not the venue's business, only
 * how many of them there will be.
 *
 * Read-only. Nothing a booking decides writes back to the event; a venue that
 * proposes another time is answered by the organizer changing the event, which
 * `event.updated` then carries back.
 */

import type { EventState, EventStatus, EventType } from '@jeiger/contracts';

export interface EventBookingFacts {
  readonly eventId: string;
  readonly type: EventType;
  readonly status: EventStatus;
  readonly state: EventState;
  readonly title: string | null;
  /** Null once the organizer's account is erased. */
  readonly organizerUserId: string | null;
  readonly venueBusinessId: string | null;
  readonly startsAt: Date | null;
  readonly durationMin: number | null;
  readonly timezone: string | null;
  /**
   * The organizer plus every participant who has not rejected. PDD §5.2 has no
   * party-size column on `events`, and this is the only count that means "the
   * people who may turn up".
   */
  readonly partySize: number;
  /** Theme product ids in position order (`EVT-5`). */
  readonly themeProductIds: readonly string[];
}

export interface EventBookingsPort {
  /** The facts, or `undefined` for an id that names no event. */
  factsFor(eventId: string): Promise<EventBookingFacts | undefined>;
}

export const EVENT_BOOKINGS = Symbol.for('jeiger:event:bookings');
