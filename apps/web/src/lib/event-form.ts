/**
 * The event form and event pages, as pure functions (P52 · `EVT-3`, `EVT-7`,
 * `CS-1`..`CS-3`, `EVT-9`).
 *
 * ## The rules moved to `@jeiger/contracts` in P56; the routes stayed here
 *
 * `apps/mobile` grew the same form, and two implementations of "this
 * wall-clock time in this zone is that instant" is two sets of rounding
 * behaviour across a DST change. So `zoned-time.ts` and `event-form.ts` in the
 * contracts package now hold the arithmetic, and this module re-exports them so
 * every existing import of `@/lib/event-form` — the pages, the Server Actions
 * and `test/unit/event-form.test.ts` — is unchanged.
 *
 * P56 also rewrote `zoneOffsetMs` off `Intl.DateTimeFormat.prototype.formatToParts`,
 * which Hermes does not reliably have; the answers are identical and the
 * contracts suite asserts it.
 *
 * What is still web's own is below: the two typed route helpers, which describe
 * `apps/web`'s URL space and mean nothing on a phone.
 */

export {
  currencyDigits,
  eventsByDay,
  eventZone,
  formatEventWhen,
  googleCalendarUrl,
  isTimeZone,
  isoToZonedLocal,
  minorToMajorString,
  monthGrid,
  monthKey,
  parseMajorToMinor,
  parseMonth,
  READINESS_ITEMS,
  schemeInputs,
  sendReadiness,
  shiftMonth,
  zonedLocalToIso,
  zoneOffsetMs,
  type LocalDateTime,
  type ReadinessItem,
  type SchemeInputs,
} from '@jeiger/contracts';

/* ------------------------------------------------------------------ routes */

export const eventHref = (eventId: string): `/events/${string}` =>
  `/events/${encodeURIComponent(eventId)}`;

export const eventEditHref = (eventId: string): `/events/${string}/edit` =>
  `/events/${encodeURIComponent(eventId)}/edit`;
