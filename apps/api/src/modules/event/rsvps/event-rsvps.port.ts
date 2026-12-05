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

/**
 * TASK-173 · `RSVP-8` (PRD §12 q1274): a Meetup's cost-share participant as a
 * guest — mirrored, never copied. The status is the cost share's, mapped:
 * Accepted is `going`, Rejected is `declined`, anybody still talking is
 * `invited` before the send and `sent` after it.
 */
export interface MeetupParticipantGuest {
  readonly participantId: string;
  readonly userId: string | null;
  readonly name: string;
  readonly status: 'invited' | 'sent' | 'going' | 'declined';
}

export interface EventRsvpsPort {
  /** The facts, or `undefined` for an id that names no event. */
  factsFor(eventId: string): Promise<EventRsvpFacts | undefined>;
  /** The facts when this viewer (or an anonymous one) may see the event; `undefined` otherwise. */
  visibleTo(viewerId: string | null, eventId: string): Promise<EventRsvpFacts | undefined>;
  /** What this account is to the event. `none` for an id that names no event. */
  roleOf(userId: string, eventId: string): Promise<EventRsvpRole>;
  /**
   * TASK-261 (q1486): a friendly game's drop-out cutoff in hours before the
   * start, or `null`. Optional, so a fake that never sets one reads as none.
   */
  withdrawCutoffHours?(eventId: string): Promise<number | null>;
  /** TASK-260 (q1486): a party that shows its address to Going guests only. */
  addressGoingOnly?(eventId: string): Promise<boolean>;
  /** TASK-260: how many friends each going guest may invite (0: guests may not). */
  guestInviteCap?(eventId: string): Promise<number>;
}

/**
 * TASK-173: the event's cost-share participants as guests, the organizer's own
 * row left out. Its own port, beside `EVENT_RSVPS`, because only the Meetup
 * guest list asks it.
 */
export interface EventMeetupParticipantsPort {
  meetupParticipants(eventId: string): Promise<readonly MeetupParticipantGuest[]>;
}

export const EVENT_MEETUP_PARTICIPANTS = Symbol.for('jeiger:event:meetup-participants');

export const EVENT_RSVPS = Symbol.for('jeiger:event:rsvps');

/**
 * TASK-174 · `NOT-3` (PRD §12 q1278): `event.participant_invites_per_day`, the
 * organizer's daily anti-spam ceiling, now counts a Meetup's emailed guests
 * too — one ceiling for every stranger's address an account puts in, whichever
 * list it lands on. The event module owns the counter (`InviteThrottle`).
 */
export interface EventInviteQuotaPort {
  /** Count `people` against this account's day; refused as a whole when they do not all fit. */
  consume(
    userId: string,
    people: number,
  ): Promise<{
    readonly allowed: boolean;
    readonly retryAfterSeconds: number;
    readonly limit: number;
  }>;
}

export const EVENT_INVITE_QUOTA = Symbol.for('jeiger:event:invite-quota');
