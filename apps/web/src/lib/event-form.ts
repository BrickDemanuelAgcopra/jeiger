/**
 * The event form and event pages, as pure functions (P52 · `EVT-3`, `EVT-7`,
 * `CS-1`..`CS-3`, `EVT-9`).
 *
 * No React, no `server-only`, no fetch — so every rule the pages depend on is
 * unit-tested directly (`test/unit/event-form.test.ts`) and the same module is
 * usable from a Server Action, a Server Component and a client component.
 *
 * ## Nothing here decides a share
 *
 * CLAUDE.md: "a client never computes a share it could then be trusted about".
 * What is here decides what to *show*: which cost inputs a scheme has, what the
 * CUSTOM table would be refused for before the round trip, and which checklist
 * line stops a send. The API applies every one of those rules again.
 */

import {
  isCostShareEventType,
  schemeHidesCostInputs,
  schemeTakesPercentages,
  type CostShareScheme,
  type CostShareView,
  type EventParticipant,
  type EventView,
} from '@jeiger/contracts';

/* ------------------------------------------------------------- time zones */

/** `YYYY-MM-DD` and `HH:mm`, as `<input type="date">` and `<input type="time">` give them. */
export interface LocalDateTime {
  readonly date: string;
  readonly time: string;
}

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/u;
const TIME_PATTERN = /^(\d{2}):(\d{2})$/u;

const pad = (value: number): string => String(value).padStart(2, '0');

/** `20261003T180000Z` — the UTC form Google's template link takes. */
const stamp = (date: Date): string =>
  date
    .toISOString()
    .replaceAll(/[-:]/gu, '')
    .replace(/\.\d{3}/u, '');

/** Whether the runtime knows this IANA zone. */
export function isTimeZone(zone: string): boolean {
  try {
    return (
      new Intl.DateTimeFormat('en-GB', { timeZone: zone }).resolvedOptions().timeZone.length > 0
    );
  } catch {
    return false;
  }
}

/** The zone's offset from UTC at an instant, in milliseconds (east positive). */
export function zoneOffsetMs(instant: number, zone: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(instant));
  const value = (type: string): number =>
    Number(parts.find((part) => part.type === type)?.value ?? '0');
  const asUtc = Date.UTC(
    value('year'),
    value('month') - 1,
    value('day'),
    value('hour'),
    value('minute'),
    value('second'),
  );
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/**
 * A wall-clock date and time in an IANA zone, as an ISO instant — how the form's
 * "date, start, timezone" become `startsAt` (`EVT-3`).
 *
 * Two passes, because the offset to subtract is the one in force at the answer,
 * not at the guess: across a DST change the first guess is an hour out. A time
 * that does not exist (the hour skipped in spring) resolves forward, the way a
 * clock does. `undefined` for a malformed value or an unknown zone.
 */
export function zonedLocalToIso(local: LocalDateTime, zone: string): string | undefined {
  const date = DATE_PATTERN.exec(local.date);
  const time = TIME_PATTERN.exec(local.time);
  if (date === null || time === null || !isTimeZone(zone)) return undefined;

  const [year, month, day] = [Number(date[1]), Number(date[2]), Number(date[3])];
  const [hour, minute] = [Number(time[1]), Number(time[2])];
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return undefined;

  const wall = Date.UTC(year, month - 1, day, hour, minute);
  const check = new Date(wall);
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return undefined;

  const first = wall - zoneOffsetMs(wall, zone);
  const second = wall - zoneOffsetMs(first, zone);
  return new Date(second).toISOString();
}

/** An instant as the wall-clock date and time in a zone — the form's initial values. */
export function isoToZonedLocal(iso: string, zone: string): LocalDateTime | undefined {
  const instant = Date.parse(iso);
  if (Number.isNaN(instant) || !isTimeZone(zone)) return undefined;
  const shifted = new Date(instant + zoneOffsetMs(instant, zone));
  return {
    date: `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`,
    time: `${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`,
  };
}

/** "Sat, 3 Oct 2026, 19:00 – 21:00 (Europe/London)", in the event's own zone. */
export function formatEventWhen(
  event: Pick<EventView, 'startsAt' | 'durationMin' | 'timezone'>,
  locale: string,
): string | undefined {
  if (event.startsAt === null) return undefined;
  const zone = event.timezone !== null && isTimeZone(event.timezone) ? event.timezone : 'UTC';
  const start = new Date(event.startsAt);
  const day = new Intl.DateTimeFormat(locale, {
    timeZone: zone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(start);
  if (event.durationMin === null || event.durationMin === 0) return `${day} (${zone})`;
  const end = new Intl.DateTimeFormat(locale, {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(start.getTime() + event.durationMin * 60_000));
  return `${day} – ${end} (${zone})`;
}

/* ------------------------------------------------------------ cost inputs */

/** Which cost controls a scheme shows (`CS-1`, `CS-2`, `CS-3`). */
export interface SchemeInputs {
  /** The estimate and its lines. */
  readonly estimate: boolean;
  /** The organizer's editable total. */
  readonly override: boolean;
  /** The apportionment table. */
  readonly table: boolean;
  /** Per-row percentages the organizer types. */
  readonly percentages: boolean;
}

/**
 * CS-2: the RPS Challenge "hides other cost inputs" — the estimate, the
 * override and the table all go, because the loser pays whatever it comes to.
 * Every other scheme shows the estimate, lets the organizer correct it, and
 * shows the table; only CUSTOM lets them type the percentages.
 */
export function schemeInputs(scheme: CostShareScheme | null): SchemeInputs {
  if (scheme === null) return { estimate: true, override: false, table: false, percentages: false };
  if (schemeHidesCostInputs(scheme)) {
    return { estimate: false, override: false, table: false, percentages: false };
  }
  return {
    estimate: true,
    override: true,
    table: true,
    percentages: schemeTakesPercentages(scheme),
  };
}

/**
 * A money amount typed in major units ("45.50") as integer minor units, for a
 * currency with `digits` fraction digits. Never through a float: the string is
 * split and the parts are integers. `undefined` for anything else.
 */
export function parseMajorToMinor(value: string, digits = 2): number | undefined {
  const match = /^(\d{1,12})(?:[.,](\d+))?$/u.exec(value.trim());
  if (match === null) return undefined;
  const fraction = match[2] ?? '';
  if (fraction.length > digits) return undefined;
  const scale = 10 ** digits;
  return Number(match[1]) * scale + Number(fraction.padEnd(digits, '0') || '0');
}

/** Minor units as the "45.50" an input shows. */
export function minorToMajorString(minor: number, digits = 2): string {
  if (digits === 0) return String(minor);
  const scale = 10 ** digits;
  const whole = Math.floor(minor / scale);
  return `${whole}.${String(minor % scale).padStart(digits, '0')}`;
}

/** Fraction digits of a currency, from the runtime's own ISO 4217 table. */
export function currencyDigits(currency: string): number {
  try {
    return (
      new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
        .maximumFractionDigits ?? 2
    );
  } catch {
    return 2;
  }
}

/* --------------------------------------------------------------- the send */

export const READINESS_ITEMS = [
  'title',
  'startsAt',
  'duration',
  'timezone',
  'participants',
  'dateInvitee',
  'scheme',
  'costShare',
] as const;
export type ReadinessItem = (typeof READINESS_ITEMS)[number];

/**
 * What still stops "Send invitations", as checklist lines.
 *
 * Mirrors what the API refuses — publish needs a title, start, duration and
 * zone; send needs somebody to invite, a Date Event exactly one invitee
 * (`DATE_EVENT_PARTY_SIZE`), a chosen scheme and terms whose re-validation
 * (`CostShareView.errors`) is empty. The API is still the one that decides.
 */
export function sendReadiness(
  event: Pick<EventView, 'type' | 'title' | 'startsAt' | 'durationMin' | 'timezone'>,
  participants: readonly Pick<EventParticipant, 'id'>[],
  costShare: Pick<CostShareView, 'scheme' | 'errors'> | null,
): ReadinessItem[] {
  const missing: ReadinessItem[] = [];
  if (event.title === null || event.title.trim().length === 0) missing.push('title');
  if (event.startsAt === null) missing.push('startsAt');
  if (event.durationMin === null || event.durationMin <= 0) missing.push('duration');
  if (event.timezone === null) missing.push('timezone');
  if (participants.length === 0) missing.push('participants');
  else if (event.type === 'date' && participants.length !== 1) missing.push('dateInvitee');
  if (isCostShareEventType(event.type)) {
    if (costShare?.scheme == null) missing.push('scheme');
    else if (costShare.errors.length > 0) missing.push('costShare');
  }
  return missing;
}

/* ------------------------------------------------------------- calendars */

/** `YYYY-MM`, or the month containing `now` when the value is not one. */
export function parseMonth(
  value: string | undefined,
  now: Date,
): { readonly year: number; readonly month: number } {
  const match = /^(\d{4})-(\d{2})$/u.exec(value ?? '');
  if (match !== null) {
    const month = Number(match[2]);
    if (month >= 1 && month <= 12) return { year: Number(match[1]), month };
  }
  return { year: now.getUTCFullYear(), month: now.getUTCMonth() + 1 };
}

export function monthKey(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}`;
}

export function shiftMonth(
  year: number,
  month: number,
  delta: number,
): { readonly year: number; readonly month: number } {
  const index = year * 12 + (month - 1) + delta;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

/**
 * The weeks of a month as rows of seven `YYYY-MM-DD` cells, Monday first,
 * `null` for the padding days of the neighbouring months.
 */
export function monthGrid(year: number, month: number): (string | null)[][] {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const lead = (first.getUTCDay() + 6) % 7;
  const cells: (string | null)[] = Array.from({ length: lead }, () => null);
  for (let day = 1; day <= days; day += 1)
    cells.push(`${monthKey(year, month)}-${String(day).padStart(2, '0')}`);
  while (cells.length % 7 !== 0) cells.push(null);
  const weeks: (string | null)[][] = [];
  for (let index = 0; index < cells.length; index += 7) weeks.push(cells.slice(index, index + 7));
  return weeks;
}

/**
 * Events on each local day, by the event's own zone — a 23:30 start in
 * Los Angeles is on that day there, whatever UTC says. Events with no start are
 * left out: they are not on a calendar yet.
 */
export function eventsByDay<T extends Pick<EventView, 'id' | 'startsAt' | 'timezone'>>(
  events: readonly T[],
): Map<string, T[]> {
  const byDay = new Map<string, T[]>();
  const seen = new Set<string>();
  for (const event of events) {
    if (event.startsAt === null || seen.has(event.id)) continue;
    seen.add(event.id);
    const zone = event.timezone !== null && isTimeZone(event.timezone) ? event.timezone : 'UTC';
    const local = isoToZonedLocal(event.startsAt, zone);
    if (local === undefined) continue;
    const list = byDay.get(local.date) ?? [];
    list.push(event);
    byDay.set(local.date, list);
  }
  for (const list of byDay.values()) {
    list.sort((a, b) => Date.parse(a.startsAt ?? '') - Date.parse(b.startsAt ?? ''));
  }
  return byDay;
}

/**
 * "Add to Google Calendar" as Google's own event-template link (`EVT-9`).
 *
 * The link opens Google's form pre-filled and hands nothing to JEIGER; the
 * account-level sync P49 built (`/me/integrations`) is the calendar page's.
 * `undefined` for an event with no start.
 */
export function googleCalendarUrl(
  event: Pick<EventView, 'title' | 'startsAt' | 'durationMin' | 'address'>,
  eventUrl: string,
): string | undefined {
  if (event.startsAt === null) return undefined;
  const start = new Date(event.startsAt);
  const end = new Date(start.getTime() + (event.durationMin ?? 60) * 60_000);
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: event.title ?? 'Event',
    dates: `${stamp(start)}/${stamp(end)}`,
    details: eventUrl,
  });
  if (event.address !== null) params.set('location', event.address);
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

/* ------------------------------------------------------------------ routes */

export const eventHref = (eventId: string): `/events/${string}` =>
  `/events/${encodeURIComponent(eventId)}`;

export const eventEditHref = (eventId: string): `/events/${string}/edit` =>
  `/events/${encodeURIComponent(eventId)}/edit`;
