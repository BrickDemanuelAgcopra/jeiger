/**
 * The Game screen's court calendar, the phone's own half — TASK-290 (`EVT-25`;
 * PRD §12 q1493, q1498), the web's `VenueAvailabilityCalendar` in this app's
 * shape.
 *
 * What a day and a start are is the API's (`venueCalendarDays` in contracts,
 * answered by `GET /businesses/:id/venue-availability`); what is left here is
 * what only a phone decides: which week is drawn, how a tap changes the pick,
 * where the "Next day" divider goes, and the web's words for each state.
 */

import {
  addCalendarDays,
  CalendarDateSchema,
  type CalendarDate,
  type VenueBlockKind,
  type VenueCalendarDayState,
  type VenueCalendarSlot,
  type VenueUnitDetails,
} from '@jeiger/contracts';

/** One week a read: the API lists each day's starts only for a read this short. */
export const CALENDAR_WEEK_DAYS = 7;

/** The lengths a game may run, as the web form's duration select offers them. */
export const CALENDAR_DURATIONS = [60, 90, 120, 180, 240] as const;

/** A start and the courts chosen at it, in the order they were tapped. */
export interface VenueCalendarPick {
  /** The slot's start instant, as the API answered it. */
  readonly start: string;
  readonly unitIds: readonly string[];
}

/**
 * The pick after tapping `unitId` at `start`: a court at the same start is
 * added or taken off; a court at another start begins a new pick. `null` once
 * the last court is tapped off. The web's `nextVenuePick`, keyed on the
 * instant rather than the form's date and time boxes.
 */
export function nextCalendarPick(
  selected: VenueCalendarPick | null,
  start: string,
  unitId: string,
): VenueCalendarPick | null {
  if (selected === null || selected.start !== start) return { start, unitIds: [unitId] };
  const unitIds = selected.unitIds.includes(unitId)
    ? selected.unitIds.filter((id) => id !== unitId)
    : [...selected.unitIds, unitId];
  return unitIds.length === 0 ? null : { start, unitIds };
}

export type CalendarRow =
  | { readonly kind: 'slot'; readonly slot: VenueCalendarSlot }
  | { readonly kind: 'nextDay'; readonly date: CalendarDate };

/** A day's starts, with a divider before the first one on a later local date (after midnight). */
export function calendarDayRows(
  day: CalendarDate,
  slots: readonly VenueCalendarSlot[],
  timezone: string,
): CalendarRow[] {
  const rows: CalendarRow[] = [];
  let current: CalendarDate = day;
  for (const slot of slots) {
    const local = calendarDateIn(timezone, new Date(slot.start));
    if (local !== current) {
      rows.push({ kind: 'nextDay', date: local });
      current = local;
    }
    rows.push({ kind: 'slot', slot });
  }
  return rows;
}

/**
 * The local date at `instant` in `timezone`. Hermes has no dependable
 * `formatToParts` (TASK-056), so each field is its own `format()` call.
 */
export function calendarDateIn(timezone: string, instant: Date): CalendarDate {
  const field = (options: Intl.DateTimeFormatOptions): string =>
    new Intl.DateTimeFormat('en-US', { timeZone: timezone, ...options })
      .format(instant)
      .replace(/\D/gu, '');
  const year = field({ year: 'numeric' }).padStart(4, '0');
  const month = field({ month: '2-digit' }).padStart(2, '0');
  const day = field({ day: '2-digit' }).padStart(2, '0');
  return CalendarDateSchema.parse(`${year}-${month}-${day}`);
}

/** Today at the venue. */
export function calendarToday(timezone: string, now: Date): CalendarDate {
  return calendarDateIn(timezone, now);
}

/**
 * Whether the week after `from` may be read: the venue's booking window
 * (`maxAdvanceDays`, counted from `today`) ends after `from + 7`. No stated
 * window: as far as the API's own cap, which answers 400 past it — so the
 * phone stops at nine weeks, as the web's six-week month view and its next.
 */
export function laterWeekAllowed(
  from: CalendarDate,
  today: CalendarDate,
  maxAdvanceDays: number | null | undefined,
): boolean {
  const next = addCalendarDays(from, CALENDAR_WEEK_DAYS);
  const ahead = daysBetween(today, next);
  const limit = maxAdvanceDays ?? 62;
  return ahead <= limit;
}

/** Whole days from one local date to another. */
export function daysBetween(from: CalendarDate, to: CalendarDate): number {
  return Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
}

/** "18:30" at the venue. */
export function calendarTime(timezone: string, iso: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(iso));
}

/** "Sat 13" for a local date (noon UTC, so its weekday never crosses a zone). */
export function calendarDayLabel(date: CalendarDate): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
  }).format(new Date(`${date}T12:00:00Z`));
}

/** The web's words for a day's state (`events.occasion.calendar.state`), word for word. */
export const CALENDAR_DAY_WORDS = {
  open: 'Open',
  limited: 'Limited',
  full: 'Fully booked',
  closed: 'Closed',
  unavailable: 'Not bookable',
} as const satisfies Record<VenueCalendarDayState, string>;

/** The web's words for a court the venue keeps for itself (`…calendar.block`). */
export const CALENDAR_BLOCK_WORDS = {
  blocked: 'Blocked',
  coaching: 'Coaching',
  open_play: 'Open play',
  tournament: 'Tournament',
} as const satisfies Record<VenueBlockKind, string>;

/** "Indoor · VIP · Clay": what a court says about itself, or `undefined`. */
export function unitDetailsLine(details: VenueUnitDetails | undefined): string | undefined {
  if (details === undefined) return undefined;
  const parts = [
    details.indoor === null ? undefined : details.indoor ? 'Indoor' : 'Outdoor',
    details.tier === 'vip' ? 'VIP' : undefined,
    details.surface ?? undefined,
  ].filter((part): part is string => part !== undefined && part.length > 0);
  return parts.length === 0 ? undefined : parts.join(' · ');
}
