/**
 * The book's day (P81b · `RST-1`).
 *
 * Pure and `now`-injected, like P54's week: a restaurant's book is read by the
 * date **its own clock** shows, so every boundary here is a local midnight in
 * the venue's IANA zone, resolved through the hours engine's own
 * `localDateOf` / `instantOfZoned`. There is no second date implementation in
 * this app, and a booking's day never depends on where the person reading the
 * dashboard happens to be sitting.
 *
 * ## The window is the API's filter, restated
 *
 * `GET …/reservations` selects bookings that **end after** `from` and **start
 * before** `to`. Asking for one local day therefore returns every service
 * touching that day, including a table that sat down at half eleven the night
 * before and is still there — which is what the front of house needs to see,
 * and why the window is not "bookings whose start falls on this date".
 *
 * A booking is then laid on the day it **starts**, so a late sitting that runs
 * past midnight stays on the evening it belongs to rather than appearing at
 * the top of tomorrow.
 */

import { addCalendarDays, instantOfZoned, localDateOf, type CalendarDate } from '@jeiger/contracts';

/** `YYYY-MM-DD` as the venue's clock shows it. */
export type LocalDate = CalendarDate;

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;

/** Today in the venue's zone. */
export function todayAt(timezone: string, now: Date): LocalDate {
  return localDateOf(timezone, now);
}

/**
 * The date a `?date=` parameter names, or today.
 *
 * Anything that is not a real calendar date falls back rather than throwing:
 * a hand-edited URL should show today's book, not an error page. `2026-02-31`
 * parses as a shape and is not a date, so the round trip through
 * {@link formatLocalDate} is what refuses it.
 */
export function dateFromParam(value: string | undefined, timezone: string, now: Date): LocalDate {
  if (value === undefined) return todayAt(timezone, now);
  const match = DATE.exec(value);
  if (match === null) return todayAt(timezone, now);

  const [, year = '', month = '', day = ''] = match;
  const parsed = {
    year: Number.parseInt(year, 10),
    month: Number.parseInt(month, 10),
    day: Number.parseInt(day, 10),
  };
  const utc = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day));
  return localDateOf('UTC', utc) === value ? (value as LocalDate) : todayAt(timezone, now);
}

export interface DayWindow {
  /** ISO instants, half-open: local midnight to the next local midnight. */
  readonly from: string;
  readonly to: string;
}

/**
 * The instants one local date covers.
 *
 * Half-open, and built from both midnights rather than by adding twenty-four
 * hours, so the day a clock changes is twenty-three or twenty-five hours long
 * and neither loses an hour of service nor counts one twice.
 */
export function windowOfDay(date: LocalDate, timezone: string): DayWindow {
  return {
    from: midnightOf(date, timezone).toISOString(),
    to: midnightOf(addCalendarDays(date, 1), timezone).toISOString(),
  };
}

function midnightOf(date: LocalDate, timezone: string): Date {
  const [year = '0', month = '1', day = '1'] = date.split('-');
  return instantOfZoned(timezone, {
    year: Number.parseInt(year, 10),
    month: Number.parseInt(month, 10),
    day: Number.parseInt(day, 10),
    hour: 0,
    minute: 0,
  });
}

/** The day before and the day after, for the book's paging. */
export function shiftDay(date: LocalDate, days: number): LocalDate {
  return addCalendarDays(date, days);
}

/**
 * The bookings that belong on this date, soonest first.
 *
 * Laid on the date each one **starts** in the venue's zone, so the read's
 * wider window — which deliberately includes a service that began yesterday —
 * does not put last night's late table at the top of this morning.
 */
export function bookingsOnDay<T extends { readonly startsAt: string }>(
  bookings: readonly T[],
  date: LocalDate,
  timezone: string,
): readonly T[] {
  return bookings
    .filter((booking) => localDateOf(timezone, new Date(booking.startsAt)) === date)
    .toSorted((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
}
