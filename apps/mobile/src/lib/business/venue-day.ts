/**
 * The venue's day (TASK-311 · `RST-1`): the dashboard's `lib/reservation-day.ts`
 * rules on the phone's zone helpers. `localDateOf` and `instantOfZoned` read
 * `formatToParts`, which Hermes does not dependably have.
 */

import {
  addCalendarDays,
  isoToZonedLocal,
  zonedLocalToIso,
  type CalendarDate,
} from '@jeiger/contracts';

/** The date the venue's clock shows at an instant. */
export function venueDateOf(iso: string, zone: string): CalendarDate {
  return isoToZonedLocal(iso, zone)?.date ?? iso.slice(0, 10);
}

/** Local midnight to the next one, so a day a clock changes is 23 or 25 hours long. */
export function windowOfVenueDay(date: CalendarDate, zone: string): { from: string; to: string } {
  const midnight = (day: CalendarDate): string =>
    zonedLocalToIso({ date: day, time: '00:00' }, zone) ?? `${day}T00:00:00.000Z`;
  return { from: midnight(date), to: midnight(addCalendarDays(date, 1)) };
}

/**
 * The bookings that **start** on this date, soonest first. The API's window also
 * answers last night's late table, which belongs to the evening it began.
 */
export function startingOn<T extends { readonly startsAt: string }>(
  bookings: readonly T[],
  date: CalendarDate,
  zone: string,
): readonly T[] {
  // Sorted in place, on the copy `filter` made: Hermes has no `toSorted`.
  const starting = bookings.filter((booking) => venueDateOf(booking.startsAt, zone) === date);
  starting.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  return starting;
}
