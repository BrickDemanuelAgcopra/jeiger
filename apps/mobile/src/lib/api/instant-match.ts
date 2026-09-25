/**
 * Instant Match at an event (`EVT-10`; P87f, over P87c's API; ADR-108).
 *
 * Two acts and two credentials, and the second sentence is the important one.
 *
 * `POST /events/:id/dating-code` mints **this person's dating code** — a
 * 256-bit bearer value shown once, replaced by the next ask, and spent by the
 * first person who scans it. `POST /events/:id/instant-matches` presents
 * somebody else's, and opens a match.
 *
 * **This is not the attendance QR.** `mintAttendeeCode` in `attendance.ts`
 * mints the code an organizer scans at a door (`RSVP-3`, ADR-103 §6). The two
 * are different credentials at the same event, and a screen that confused them
 * would let one attendee check another in. They are deliberately in separate
 * modules, with separate types, and neither function names the other.
 *
 * ## The code never reaches storage
 *
 * It lives in the minting screen's state for as long as it is on screen, the
 * way `AttendeeQr`'s does: the keychain is for something the app must have
 * again later, and a code that is replaced by the next ask is not that.
 *
 * ## The window is the API's, and the shape check is the contracts'
 *
 * The mint answers `opensAt`/`closesAt`/`open` precisely so a screen can say
 * "scanning opens at 19:00" rather than only "not yet" — minting is
 * deliberately allowed before the window. `looksLikeDatingCode` is the same
 * regular expression the service applies before it does any lookup, so a
 * camera pointed at a supermarket barcode costs nothing.
 */

import {
  EventDatingCodeSchema,
  InstantMatchResultSchema,
  InstantMatchScanSchema,
  type EventDatingCode,
  type InstantMatchResult,
} from '@jeiger/contracts';

import { api } from './client';

/**
 * Your own code for this event, minted afresh.
 *
 * A POST because it **mints**: asking again replaces what you were showing,
 * which is what makes a forwarded screenshot stop working. Refusals are the
 * API's (`flag`, `mode`, `event_not_eligible`, `scanner_not_attending`) and
 * are thrown for the screen to word.
 */
export async function mintDatingCode(eventId: string): Promise<EventDatingCode> {
  return api(
    { method: 'POST', path: `/events/${encodeURIComponent(eventId)}/dating-code` },
    EventDatingCodeSchema,
  );
}

/**
 * Present somebody else's code.
 *
 * The body is the **bare code**, never a URL — that is what the QR carries,
 * and `InstantMatchScanSchema` is `.strict()`. `created: false` means this
 * phone had already scanned it and is being answered the same match, which is
 * a retry rather than an error.
 */
export async function scanDatingCode(eventId: string, code: string): Promise<InstantMatchResult> {
  const body = InstantMatchScanSchema.parse({ code });
  return api(
    { method: 'POST', path: `/events/${encodeURIComponent(eventId)}/instant-matches`, body },
    InstantMatchResultSchema,
  );
}
