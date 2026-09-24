/**
 * `EVENT_RSVPS` — what `modules/rsvp` must know about an event (`RSVP-1`, P48,
 * ADR-056).
 *
 * The RSVP module owns `rsvps` and `event_rsvp_settings` and may not read
 * `events`, `event_hosts` or a group's membership. It needs three answers, and
 * each is one this module already gives its own routes:
 *
 * - **the facts** an RSVP is checked against — the kind (which kinds take
 *   RSVPs), publication, the start (the deadline can never pass it) and the
 *   title a notification names;
 * - **whether a viewer may see the event**, which is `EventAccess.canView`
 *   exactly. A second opinion on what a private group's event is would be the
 *   one that leaks;
 * - **the viewer's role**: an editor (organizer, or `permission.event.edit` at
 *   the group) manages the list; a host sees it (feature map §10: "run the
 *   day: attendee list").
 *
 * Read-only. Nothing an RSVP decides writes back to the event.
 */

import type { EventStatus, EventType } from '@jeiger/contracts';

export interface EventRsvpFacts {
  readonly eventId: string;
  readonly type: EventType;
  readonly status: EventStatus;
  readonly groupId: string | null;
  /** Null once the organizer's account is erased. */
  readonly organizerUserId: string | null;
  readonly title: string | null;
  readonly startsAt: Date | null;
  readonly durationMin: number | null;
  readonly timezone: string | null;
  readonly cancelReason: string | null;
  /**
   * `RSVP-4` (P86b): whether this event sells tickets, and in what currency.
   *
   * `is_paid` is already the column `event.ticketing` is asked about at
   * creation (`EVENT_TYPE_RULES`), so ticketing reads the organizer's own
   * answer rather than inferring one from whether a tier exists — an event with
   * a draft tier is not a paid event, and an event that says it is paid and has
   * no tier yet is a page that should say so.
   */
  readonly isPaid: boolean;
  readonly currency: string;
}

export type EventRsvpRole = 'editor' | 'host' | 'none';

export interface EventRsvpsPort {
  /** The facts, or `undefined` for an id that names no event. */
  factsFor(eventId: string): Promise<EventRsvpFacts | undefined>;
  /** The facts when this viewer (or an anonymous one) may see the event; `undefined` otherwise. */
  visibleTo(viewerId: string | null, eventId: string): Promise<EventRsvpFacts | undefined>;
  /** What this account is to the event. `none` for an id that names no event. */
  roleOf(userId: string, eventId: string): Promise<EventRsvpRole>;
}

export const EVENT_RSVPS = Symbol.for('jeiger:event:rsvps');
