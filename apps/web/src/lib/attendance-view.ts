/**
 * The queue, the door and the code — the pure half, importable from a Client
 * Component (`RSVP-2`, `RSVP-3`; P86c · TASK-086c; ADR-103).
 *
 * `lib/` rather than `lib/server/`, deliberately: `server-boundary.test.ts`
 * fails a Client Component that can transitively reach a `server-only` module,
 * and the scanner and the queue console are both client controls that need
 * these paths and these rules.
 *
 * **Nothing here decides anything the API decides.** Which controls a row may
 * draw comes from `eventWaitlistOrganizerActions` and
 * `eventWaitlistAttendeeActions` in `@jeiger/contracts`, which are derived from
 * the same transition table the service asks under its row lock (the P81b
 * rule); the scanner's window is `checkInWindow`'s, resolved by the API and
 * sent as `scannerOpen` beside the two instants.
 */

import { looksLikeAttendeeToken } from '@jeiger/contracts';

/* ------------------------------------------------------------------ routes */

/**
 * Where the organizer's event consoles live, and why here rather than in
 * `apps/business`.
 *
 * An event **need not belong to a group**: `EventAccess.canEdit` is
 * "`organizerUserId` is you, **or** you hold `permission.event.edit` at the
 * event's group", and a Date Event and a standalone Meetup have no group at
 * all. `apps/business` is scoped to `/b/:businessId` and `/g/:groupId`, so a
 * console there could not reach most of the events this one is for. The
 * organizer's response console and Money page were put here for the same
 * reason at P53 and P77b, and these three join them.
 */
export const eventWaitlistHref = (eventId: string): `/events/${string}/queue` =>
  `/events/${encodeURIComponent(eventId)}/queue`;

export const eventDoorHref = (eventId: string): `/events/${string}/door` =>
  `/events/${encodeURIComponent(eventId)}/door`;

/** The attendee's own code, which is a page rather than a panel — see below. */
export const myTicketHref = (eventId: string): `/events/${string}/ticket` =>
  `/events/${encodeURIComponent(eventId)}/ticket`;

/* ------------------------------------------------------------------- rules */

/**
 * Whether a scanned or typed string is worth sending.
 *
 * The QR carries the **bare token** (`ATTENDEE_QR_ECC`'s note): not a URL, so
 * a generic camera app does nothing with it and the credential never reaches
 * an address bar. The scanner therefore accepts exactly what the API mints,
 * and a barcode from somebody's loyalty card is refused here rather than
 * spending a round trip and an audit line.
 */
export function looksScannable(value: string): boolean {
  return looksLikeAttendeeToken(value.trim());
}

/**
 * The refusals the door and the queue answer with, worded by this app.
 *
 * Anything not in these lists keeps the API's own sentence — see
 * `refusal-copy.ts` for why, and for the `isKnownRefusal` both surfaces ask.
 */
export const WAITLIST_REFUSALS: readonly string[] = [
  'waitlist_unavailable',
  'waitlist_closed',
  'waitlist_not_full',
  'waitlist_full',
  'waitlist_already_joined',
  'waitlist_already_rsvped',
  'waitlist_offer_expired',
  'waitlist_no_offer',
  'too_many_guests',
  'capacity_reached',
  'illegal_transition',
];

export const CHECK_IN_REFUSALS: readonly string[] = [
  'checkin_unavailable',
  'checkin_not_open',
  'checkin_closed',
  'checkin_unknown_token',
  'checkin_not_attending',
];
