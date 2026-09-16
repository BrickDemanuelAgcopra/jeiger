/**
 * Wall-clock time in an IANA zone, and the instant it means (P52, P56).
 *
 * An event has a `startsAt` instant and a `timezone`, and every surface has to
 * move between the two: the form takes "3 October, 19:00, Europe/London" and
 * sends an instant; the page takes the instant back and shows the evening the
 * organizer meant. A Date Event at 19:00 in London that is sent as 18:00 is two
 * people at the wrong table, so this is arithmetic rather than presentation and
 * it lives where both clients can reach it.
 *
 * Moved out of `apps/web/src/lib/event-form.ts` in P56, when `apps/mobile`
 * needed the same conversion. The web module re-exports it, so P52's pages and
 * their tests are unchanged.
 *
 * ## Why this asks for one field at a time
 *
 * The obvious implementation of `zoneOffsetMs` is
 * `Intl.DateTimeFormat(...).formatToParts()`, which hands back the year, month,
 * day and time as labelled pieces. That is what this file did on the web.
 *
 * **Hermes does not reliably have it.**
 * `Intl.DateTimeFormat.prototype.formatToParts` is absent from
 * `facebook/hermes`'s own `doc/IntlAPIs.md`, and on Apple platforms it has been
 * added, removed and reverted across React Native releases
 * (reactwg/react-native-releases#623). A phone where it is `undefined` throws;
 * a phone where it answers something else computes an offset of zero and sends
 * a counter-proposal for the wrong hour. Neither failure shows up in a
 * simulator that happens to be running UTC.
 *
 * So the offset is read **one field per `format()` call** — six formatters,
 * each asked for a single numeric field, with every non-digit stripped from the
 * answer. `format()` is the primitive Hermes documents as supported on both
 * platforms, and asking for one field at a time removes the two things that
 * make parsing a formatted date fragile: the order of the fields and the
 * separators between them. The result is identical to the `formatToParts`
 * version, which `test/zoned-time.test.ts` asserts directly wherever the
 * runtime has both.
 *
 * `en-GB` rather than the caller's locale, and `hourCycle: 'h23'`, so midnight
 * is `00` rather than `24` or `12 am`: this is a measurement, not something a
 * person reads.
 */

/** `YYYY-MM-DD` and `HH:mm`, as a date field and a time field give them. */
export interface LocalDateTime {
  readonly date: string;
  readonly time: string;
}

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/u;
const TIME_PATTERN = /^(\d{2}):(\d{2})$/u;

const pad = (value: number): string => String(value).padStart(2, '0');

/** `20261003T180000Z` — the UTC form Google's event-template link takes. */
export function utcStamp(date: Date): string {
  return date
    .toISOString()
    .replaceAll(/[-:]/gu, '')
    .replace(/\.\d{3}/u, '');
}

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

const FIELD_OPTIONS = {
  year: { year: 'numeric' },
  month: { month: '2-digit' },
  day: { day: '2-digit' },
  hour: { hour: '2-digit', hourCycle: 'h23' },
  minute: { minute: '2-digit' },
  second: { second: '2-digit' },
} as const satisfies Record<string, Intl.DateTimeFormatOptions>;

type Field = keyof typeof FIELD_OPTIONS;

/**
 * The six single-field formatters for one zone, built once and kept.
 *
 * An event form converts on every keystroke of a time field, and constructing
 * an `Intl.DateTimeFormat` is the expensive part of this — the `format()` calls
 * are not. Keyed by zone, so a calendar showing events in a dozen zones keeps a
 * dozen entries and no more.
 */
const formatters = new Map<string, Record<Field, Intl.DateTimeFormat>>();

function formattersFor(zone: string): Record<Field, Intl.DateTimeFormat> {
  const cached = formatters.get(zone);
  if (cached !== undefined) return cached;

  const built = Object.fromEntries(
    Object.entries(FIELD_OPTIONS).map(([field, options]) => [
      field,
      new Intl.DateTimeFormat('en-GB', { timeZone: zone, ...options }),
    ]),
  ) as Record<Field, Intl.DateTimeFormat>;

  formatters.set(zone, built);
  return built;
}

/**
 * One numeric field of an instant, as read in a zone.
 *
 * Every non-digit comes off: a single-field format may carry an era, a
 * directional mark or a trailing dot depending on the platform's locale data,
 * and none of that is part of the number.
 */
function fieldValue(format: Intl.DateTimeFormat, instant: number): number {
  return Number(format.format(new Date(instant)).replaceAll(/\D/gu, ''));
}

/**
 * The zone's offset from UTC at an instant, in milliseconds (east positive).
 *
 * @throws {RangeError} when the runtime does not know the zone. Callers reach
 * this through `zonedLocalToIso`/`isoToZonedLocal`, which ask `isTimeZone`
 * first.
 */
export function zoneOffsetMs(instant: number, zone: string): number {
  const format = formattersFor(zone);

  /*
   * `hourCycle: 'h23'` gives 0–23. A runtime that ignores the option and falls
   * back to h24 renders midnight as `24` against the *same* calendar day, so
   * folding 24 to 0 is the correct reading of that output rather than a guess —
   * and on every runtime that honours h23 the branch never changes anything.
   */
  const hour = fieldValue(format.hour, instant) % 24;

  const asUtc = Date.UTC(
    fieldValue(format.year, instant),
    fieldValue(format.month, instant) - 1,
    fieldValue(format.day, instant),
    hour,
    fieldValue(format.minute, instant),
    fieldValue(format.second, instant),
  );

  return asUtc - Math.floor(instant / 1000) * 1000;
}

/**
 * A wall-clock date and time in an IANA zone, as an ISO instant — how the
 * form's "date, start, timezone" become `startsAt` (`EVT-3`).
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

/**
 * The zone an event is in, or UTC when it names one this runtime does not know.
 *
 * A screen must render *something* for an event whose zone its platform's data
 * has no entry for, and UTC with the zone named beside it is honest; refusing
 * to draw the event is not.
 */
export function eventZone(timezone: string | null): string {
  return timezone !== null && isTimeZone(timezone) ? timezone : 'UTC';
}

/** "Sat, 3 Oct 2026, 19:00 – 21:00 (Europe/London)", in the event's own zone. */
export function formatEventWhen(
  event: {
    readonly startsAt: string | null;
    readonly durationMin: number | null;
    readonly timezone: string | null;
  },
  locale: string,
): string | undefined {
  if (event.startsAt === null) return undefined;
  const zone = eventZone(event.timezone);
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
