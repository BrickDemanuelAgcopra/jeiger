/**
 * An iCalendar (RFC 5545) writer for JEIGER events (`EVT-9`, feature map §11 ".ics").
 *
 * Small and written here rather than taken from a generator library, because what
 * JEIGER emits is narrow — one `VCALENDAR` of `VEVENT`s with UTC times — and the
 * three things that make an `.ics` file break in somebody's calendar are exactly
 * the ones a reviewer can check in this file: **escaping** (§3.3.11: backslash,
 * semicolon, comma, newline), **folding** (§3.1: lines of at most 75 octets,
 * continued with CRLF and a space, never splitting a UTF-8 character) and
 * **CRLF** line ends. `ics-writer.test.ts` parses every output with `ical.js`.
 *
 * ## Times are UTC
 *
 * `DTSTART`/`DTEND` are written with the `Z` suffix. That is a complete, unambiguous
 * instant every client places correctly in the viewer's zone, and it needs no
 * `VTIMEZONE` block — which would otherwise have to be generated from the tz
 * database for every zone an event uses. A repeating event is exported as its
 * materialised occurrences (each its own `VEVENT` and its own page), not as an
 * `RRULE`, so there is no local-time recurrence for UTC to get wrong across DST.
 *
 * ## `SEQUENCE` and `UID`
 *
 * `UID` is the event id at the platform's domain, stable for the life of the event,
 * so a re-imported or re-fetched feed updates the entry rather than duplicating it.
 * `SEQUENCE` is the event's last change in whole seconds since 2020: it only ever
 * grows, which is all RFC 5546 asks of it.
 */

export interface IcsEvent {
  readonly uid: string;
  readonly startsAt: Date;
  readonly endsAt: Date;
  readonly updatedAt: Date;
  readonly summary: string;
  readonly description?: string | undefined;
  readonly location?: string | undefined;
  readonly url?: string | undefined;
  readonly status: 'CONFIRMED' | 'TENTATIVE' | 'CANCELLED';
  /** `TRANSPARENT` does not block time in a free/busy view. */
  readonly transparent?: boolean | undefined;
}

export interface IcsCalendar {
  /** `-//JEIGER//Events//EN`. */
  readonly productId: string;
  /** `X-WR-CALNAME`, shown by clients as the subscription's name. */
  readonly name?: string | undefined;
  /** When the document was produced; the `DTSTAMP` of every event. */
  readonly generatedAt: Date;
  readonly events: readonly IcsEvent[];
}

const CRLF = '\r\n';
const MAX_OCTETS = 75;

/** C0 controls other than the line breaks handled above, and DEL: not allowed in TEXT (§3.3.11). */
// oxlint-disable-next-line no-control-regex -- matching control characters is the point
const CONTROL_CHARACTERS = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/gu;
/** 2020-01-01T00:00:00Z, the base `SEQUENCE` counts from. */
const SEQUENCE_EPOCH_MS = Date.UTC(2020, 0, 1);

export const ICS_CONTENT_TYPE = 'text/calendar; charset=utf-8';

/** RFC 5545 §3.3.11 TEXT escaping. Carriage returns are dropped; newlines become `\n`. */
export function escapeText(value: string): string {
  return value
    .replaceAll('\\', '\\\\')
    .replaceAll(';', '\\;')
    .replaceAll(',', '\\,')
    .replaceAll(/\r\n?|\n/gu, '\\n')
    .replaceAll(CONTROL_CHARACTERS, '');
}

/** `20261031T180000Z`. */
export function formatUtc(instant: Date): string {
  return instant
    .toISOString()
    .replaceAll(/[-:]/gu, '')
    .replace(/\.\d{3}Z$/u, 'Z');
}

/**
 * Fold one content line to 75 octets (RFC 5545 §3.1), never inside a UTF-8
 * sequence: each continuation line starts with one space, which counts toward
 * its 75.
 */
export function foldLine(line: string): string {
  const encoder = new TextEncoder();
  if (encoder.encode(line).length <= MAX_OCTETS) return line;

  const segments: string[] = [];
  let current = '';
  let currentOctets = 0;
  let limit = MAX_OCTETS;
  for (const character of line) {
    const octets = encoder.encode(character).length;
    if (currentOctets + octets > limit) {
      segments.push(current);
      current = '';
      currentOctets = 0;
      limit = MAX_OCTETS - 1;
    }
    current += character;
    currentOctets += octets;
  }
  segments.push(current);
  return segments.join(`${CRLF} `);
}

function property(name: string, value: string): string {
  return foldLine(`${name}:${value}`);
}

function sequenceOf(updatedAt: Date): number {
  return Math.max(0, Math.floor((updatedAt.getTime() - SEQUENCE_EPOCH_MS) / 1_000));
}

/** Only an absolute `http(s)` URL is written as `URL`; anything else is left out. */
function safeUri(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
      ? parsed.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

function vevent(event: IcsEvent, stamp: string): string[] {
  const lines = [
    'BEGIN:VEVENT',
    property('UID', escapeText(event.uid)),
    property('DTSTAMP', stamp),
    property('DTSTART', formatUtc(event.startsAt)),
    property('DTEND', formatUtc(event.endsAt)),
    property('SEQUENCE', String(sequenceOf(event.updatedAt))),
    property('LAST-MODIFIED', formatUtc(event.updatedAt)),
    property('SUMMARY', escapeText(event.summary)),
    property('STATUS', event.status),
  ];
  if (event.description !== undefined && event.description.length > 0) {
    lines.push(property('DESCRIPTION', escapeText(event.description)));
  }
  if (event.location !== undefined && event.location.length > 0) {
    lines.push(property('LOCATION', escapeText(event.location)));
  }
  const url = safeUri(event.url);
  if (url !== undefined) lines.push(property('URL', url));
  if (event.transparent === true) lines.push('TRANSP:TRANSPARENT');
  lines.push('END:VEVENT');
  return lines;
}

/** The whole document, CRLF-terminated. */
export function writeIcs(calendar: IcsCalendar): string {
  const stamp = formatUtc(calendar.generatedAt);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    property('PRODID', calendar.productId),
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
  ];
  if (calendar.name !== undefined) lines.push(property('X-WR-CALNAME', escapeText(calendar.name)));
  for (const event of calendar.events) lines.push(...vevent(event, stamp));
  lines.push('END:VCALENDAR');
  return lines.join(CRLF) + CRLF;
}
