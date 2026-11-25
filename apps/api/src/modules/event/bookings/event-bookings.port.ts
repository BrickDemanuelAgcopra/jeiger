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
  /**
   * TASK-240 (`EVT-21`): the venue type and the organizer's answers as one
   * line, or null when none was given. Optional so a fake from before reads none.
   */
  readonly venueSetup?: string | null;
  /**
   * TASK-241a (`RST-5`): the venue type the set-up names, and how many of its
   * units it asks for (`venueUnitsRequested`: the type's unit-count field, else
   * 1). Absent or null when there is no set-up.
   */
  readonly venueSetupTypeId?: string | null;
  readonly unitsRequested?: number;
  /**
   * TASK-243m (`RST-6`): the repeating series this event is an occurrence of,
   * or null. Optional so a fake from before reads none.
   */
  readonly seriesId?: string | null;
}

/**
 * TASK-243m: what a league needs about a series — its rule (to know it is
 * weekly and counted) and the occurrences that exist so far, in rule order.
 */
export interface EventSeriesFacts {
  readonly seriesId: string;
  /** `draft`, `active`, `ended` or `cancelled` (`EventSeriesStatus`). */
  readonly status: string;
  /** Normalised `RRULE` value, no prefix, no `DTSTART`. */
  readonly rrule: string;
  readonly maxOccurrences: number;
  readonly organizerUserId: string | null;
  readonly occurrences: readonly {
    readonly eventId: string;
    /** The rule's instant for this occurrence (kept when one is moved on its own). */
    readonly occurrenceStartsAt: Date;
    readonly status: EventStatus;
  }[];
}

export interface EventBookingsPort {
  /** The facts, or `undefined` for an id that names no event. */
  factsFor(eventId: string): Promise<EventBookingFacts | undefined>;

  /**
   * Just the titles, for a page of bookings (P54's bookings calendar).
   *
   * A second, deliberately smaller question rather than `factsFor` in a loop:
   * a venue's calendar draws up to a hundred rows and needs one string from
   * each, while `factsFor` counts participants and reads themes per event. An
   * id that names no event — or an event with no title — maps to `null`, so a
   * caller renders "Untitled event" rather than losing the row.
   */
  titlesFor(eventIds: readonly string[]): Promise<ReadonlyMap<string, string | null>>;

  /**
   * TASK-243m: a series and its occurrences so far, or `undefined` for an id
   * that names none. Optional so the fakes from before need nothing; a port
   * without it has no series a league could be made of.
   */
  seriesFor?(seriesId: string): Promise<EventSeriesFacts | undefined>;
}

export const EVENT_BOOKINGS = Symbol.for('jeiger:event:bookings');
