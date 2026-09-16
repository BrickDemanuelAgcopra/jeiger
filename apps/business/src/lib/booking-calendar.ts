/**
 * The bookings calendar's week, as arithmetic (`RST-4`, P54).
 *
 * ## In the venue's zone, not the reader's
 *
 * A booking is for a table in a building, and which day it is on is decided by
 * the clock on that building's wall. A manager checking Friday from an airport
 * in another country must see the venue's Friday. So every date here is a local
 * calendar date in the listing's IANA zone, resolved with the same helpers the
 * opening-hours engine uses — `localDateOf` and `instantOfZoned` in
 * `@jeiger/contracts`, which already solve the two DST ambiguities. This file
 * adds no date library and no second implementation of that.
 *
 * ## The window the API is asked for is the window the arithmetic needs
 *
 * `[Monday 00:00 local, next Monday 00:00 local)` converted to instants. The
 * list route's filter is overlap-shaped — `from` selects bookings whose slot
 * *ends after* it, `to` those whose slot *starts before* it — so a booking that
 * begins on Sunday night and runs into Monday morning is in **both** weeks'
 * pages, which is what makes `occupancyOf` correct on either screen without a
 * widened read (PRD §12 q318).
 *
 * ## A booking appears on every day it covers
 *
 * An overnight slot is one booking on two days, not two bookings. `daysCovered`
 * walks local dates from the slot's start to the last date it actually reaches,
 * treating the end as exclusive at midnight: a slot ending at exactly 00:00 on
 * Saturday belongs to Friday, because nobody is in the room on Saturday.
 *
 * Pure and total: no clock of its own, no network, no React. `now` is passed
 * in, which is what makes the DST tests possible at all.
 */

import { addCalendarDays, instantOfZoned, localDateOf, type CalendarDate } from '@jeiger/contracts';

/** The part of a booking a calendar places. Deliberately narrow. */
export interface PlaceableBooking {
  readonly id: string;
  readonly slotStart: string;
  readonly slotEnd: string;
}

export interface CalendarDay<TBooking extends PlaceableBooking> {
  readonly date: CalendarDate;
  /** Sunday-0, so a caller can label the column without re-deriving it. */
  readonly bookings: readonly TBooking[];
  /** True for the local date `now` falls on — the column worth highlighting. */
  readonly isToday: boolean;
}

export interface BookingWeek<TBooking extends PlaceableBooking> {
  readonly days: readonly CalendarDay<TBooking>[];
  /** Monday and Sunday of the week shown. */
  readonly start: CalendarDate;
  readonly end: CalendarDate;
  /** What `?week=` should say to step back or forward. */
  readonly previousWeek: CalendarDate;
  readonly nextWeek: CalendarDate;
  /** True when the week shown contains `now`. */
  readonly isCurrentWeek: boolean;
}

/** The window to ask the API for, as ISO instants. */
export interface BookingWindow {
  readonly from: string;
  readonly to: string;
}

const DAYS_IN_WEEK = 7;

/**
 * Monday of the week a local date falls in.
 *
 * Monday rather than Sunday because the dashboard's other date controls are
 * ISO-week shaped and because a restaurant's week is talked about as
 * "Monday to Sunday". It is a presentation choice and is stated once, here.
 */
export function startOfWeek(date: CalendarDate): CalendarDate {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  // `getUTCDay` on a zone-free date: Sunday is 0, so Monday-relative is (d + 6) % 7.
  const sundayZero = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return addCalendarDays(date, -((sundayZero + 6) % DAYS_IN_WEEK));
}

/**
 * Which week to show, from `?week=` and the venue's clock.
 *
 * An absent, malformed or out-of-calendar value falls back to the week `now`
 * is in rather than refusing: a calendar is a place somebody arrives at from a
 * link, and a 400 for a typo in a query string would be the wrong answer.
 */
export function weekFromParam(
  value: string | undefined,
  timezone: string,
  now: Date,
): CalendarDate {
  const today = localDateOf(timezone, now);
  if (value === undefined) return startOfWeek(today);
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return startOfWeek(today);
  // Reject a well-shaped date that is not a real one — 2026-02-30 round-trips
  // through `Date.UTC` as 2026-03-02, and showing March for a typo is worse
  // than showing this week.
  const [year, month, day] = value.split('-').map(Number) as [number, number, number];
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() + 1 !== month ||
    parsed.getUTCDate() !== day
  ) {
    return startOfWeek(today);
  }
  return startOfWeek(value as CalendarDate);
}

/**
 * The instants bounding a week in the venue's zone.
 *
 * Half-open: `to` is next Monday's local midnight, so a booking starting
 * exactly then belongs to next week and is not drawn twice.
 */
export function windowOfWeek(weekStart: CalendarDate, timezone: string): BookingWindow {
  return {
    from: localMidnight(weekStart, timezone).toISOString(),
    to: localMidnight(addCalendarDays(weekStart, DAYS_IN_WEEK), timezone).toISOString(),
  };
}

function localMidnight(date: CalendarDate, timezone: string): Date {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return instantOfZoned(timezone, { year, month, day, hour: 0, minute: 0 });
}

/**
 * Every local date a slot actually covers.
 *
 * The end is exclusive: a slot that ends at midnight covers the evening before
 * and not the morning after. A slot whose end is not after its start — which
 * the database's CHECK forbids, but a wire value could still carry — covers its
 * start date and nothing more, rather than looping.
 */
export function daysCovered(booking: PlaceableBooking, timezone: string): readonly CalendarDate[] {
  const start = new Date(booking.slotStart);
  const end = new Date(booking.slotEnd);
  if (Number.isNaN(start.getTime())) return [];

  const first = localDateOf(timezone, start);
  if (Number.isNaN(end.getTime()) || end.getTime() <= start.getTime()) return [first];

  // A slot ending exactly at local midnight belongs to the day before, so the
  // last covered date is the one a moment before the end.
  const last = localDateOf(timezone, new Date(end.getTime() - 1));

  const dates: CalendarDate[] = [];
  for (let date = first; ; date = addCalendarDays(date, 1)) {
    dates.push(date);
    if (date >= last) break;
    // A slot longer than a fortnight is not a thing `event.max_duration_minutes`
    // allows; the bound is here so a bad wire value cannot spin.
    if (dates.length > 31) break;
  }
  return dates;
}

/**
 * Lay a page of bookings out over one week.
 *
 * Bookings the window does not cover are simply not placed — the caller passes
 * the page it read, and a row outside the week (the API's overlap filter can
 * return one whose *other* end is in view) belongs to a neighbouring column
 * that is not drawn.
 */
export function layOutWeek<TBooking extends PlaceableBooking>(
  bookings: readonly TBooking[],
  options: { readonly weekStart: CalendarDate; readonly timezone: string; readonly now: Date },
): BookingWeek<TBooking> {
  const { weekStart, timezone, now } = options;
  const today = localDateOf(timezone, now);

  const byDate = new Map<CalendarDate, TBooking[]>();
  for (let index = 0; index < DAYS_IN_WEEK; index += 1) {
    byDate.set(addCalendarDays(weekStart, index), []);
  }

  for (const booking of bookings) {
    for (const date of daysCovered(booking, timezone)) {
      byDate.get(date)?.push(booking);
    }
  }

  const days = [...byDate].map(([date, placed]) => ({
    date,
    isToday: date === today,
    bookings: placed.toSorted(
      (a, b) => Date.parse(a.slotStart) - Date.parse(b.slotStart) || a.id.localeCompare(b.id),
    ),
  }));

  return {
    days,
    start: weekStart,
    end: addCalendarDays(weekStart, DAYS_IN_WEEK - 1),
    previousWeek: addCalendarDays(weekStart, -DAYS_IN_WEEK),
    nextWeek: addCalendarDays(weekStart, DAYS_IN_WEEK),
    isCurrentWeek: weekStart === startOfWeek(today),
  };
}
