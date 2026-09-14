/**
 * The recurrence engine (`EVT-8`): an RRULE, a first start and a time zone in;
 * the instants of the occurrences out.
 *
 * ## Wall-clock time, in the event's zone
 *
 * A meet-up "every Tuesday at 19:00 in Berlin" is at 19:00 in Berlin on both sides
 * of a daylight-saving change, so its UTC instant moves by an hour twice a year.
 * The rule is therefore expanded as a `Temporal.ZonedDateTime` in the event's IANA
 * zone by `rrule-temporal`, which follows RFC 5545 §3.3.10 for the two awkward
 * nights: a local time that does not exist (the spring gap) is moved forward by
 * the gap's length, and a local time that exists twice (the autumn fold) is the
 * earlier of the two. `recurrence-engine.test.ts` pins both, in both hemispheres'
 * directions.
 *
 * ## The first start is always the first occurrence
 *
 * The event the organizer made is occurrence one, whether or not its date
 * matches the pattern ("every Monday", starting on a Wednesday) — the RFC's rule
 * that `DTSTART` counts as the first instance, and the only reading under which
 * the event already on somebody's calendar is not silently dropped. `COUNT`
 * includes it.
 *
 * ## What is validated here
 *
 * Every rule that reaches the database passes `normaliseRrule`: known parts only
 * (`CUSTOM_RRULE_PARTS`), a `FREQ` an event may use (`CUSTOM_RRULE_FREQUENCIES`),
 * each part once, `COUNT` within the platform's ceiling, and a rule the engine can
 * actually expand. The library accepts unknown parts silently, so the part list is
 * checked before it is handed over.
 */

import { RRuleTemporal } from 'rrule-temporal';
import { Temporal } from 'temporal-polyfill';
import {
  CUSTOM_RRULE_FREQUENCIES,
  CUSTOM_RRULE_PARTS,
  RECURRENCE_COUNT_CEILING,
  RRULE_MAX_LENGTH,
  RRULE_WEEKDAYS,
} from '@jeiger/contracts';

/** A rule the engine will not store, with the reason a form can show. */
export class RecurrenceRuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RecurrenceRuleError';
  }
}

/** The parsed parts of a rule, upper-cased, in the order written. */
export type RruleParts = ReadonlyMap<string, string>;

const PART_PATTERN = /^[A-Z]+=[A-Z0-9,+-]+$/u;

/**
 * RFC 5545 §3.3.10's ranges for the numeric lists. The library drops an
 * out-of-range value silently, and a rule "on the 40th" that quietly means
 * "only the first date" is a series nobody meant.
 */
const NUMERIC_LIST_RANGES: Readonly<Record<string, readonly [number, number]>> = {
  BYMONTHDAY: [1, 31],
  BYMONTH: [1, 12],
  BYSETPOS: [1, 366],
  BYYEARDAY: [1, 366],
  BYWEEKNO: [1, 53],
};

const BYDAY_TOKEN = /^[+-]?(?:[1-9]|[1-4]\d|5[0-3])?(?:MO|TU|WE|TH|FR|SA|SU)$/u;

/** Each entry an integer whose magnitude is within `[min, max]`; negatives count from the end. */
function assertNumericList(key: string, list: string, min: number, max: number): void {
  for (const entry of list.split(',')) {
    const value = Number(entry);
    const magnitude = Math.abs(value);
    if (
      !/^[+-]?\d+$/u.test(entry) ||
      magnitude < min ||
      magnitude > max ||
      (key === 'BYMONTH' && value < 0)
    ) {
      throw new RecurrenceRuleError(`${key} values are from ${min} to ${max}; ${entry} is not.`);
    }
  }
}

/**
 * Parse, check and canonicalise an RRULE value (no `RRULE:` prefix in the result).
 *
 * @throws RecurrenceRuleError naming the first thing wrong.
 */
export function normaliseRrule(value: string): string {
  const trimmed = value
    .trim()
    .replace(/^RRULE:/iu, '')
    .toUpperCase();
  if (trimmed.length === 0 || trimmed.length > RRULE_MAX_LENGTH) {
    throw new RecurrenceRuleError('A recurrence rule is between 1 and 500 characters.');
  }
  const parts = parseParts(trimmed);

  const freq = parts.get('FREQ');
  if (freq === undefined) throw new RecurrenceRuleError('A recurrence rule needs a FREQ.');
  if (!(CUSTOM_RRULE_FREQUENCIES as readonly string[]).includes(freq)) {
    throw new RecurrenceRuleError(
      `An event repeats ${CUSTOM_RRULE_FREQUENCIES.join(', ').toLowerCase()}, not ${freq.toLowerCase()}.`,
    );
  }
  if (parts.has('COUNT') && parts.has('UNTIL')) {
    throw new RecurrenceRuleError(
      'A series ends after a number of occurrences or at a date, not both.',
    );
  }
  const count = parts.get('COUNT');
  if (count !== undefined) {
    const parsed = Number(count);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > RECURRENCE_COUNT_CEILING) {
      throw new RecurrenceRuleError(
        `COUNT is a whole number from 1 to ${RECURRENCE_COUNT_CEILING}.`,
      );
    }
  }
  const interval = parts.get('INTERVAL');
  if (interval !== undefined) {
    const parsed = Number(interval);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 99) {
      throw new RecurrenceRuleError('INTERVAL is a whole number from 1 to 99.');
    }
  }
  const until = parts.get('UNTIL');
  if (until !== undefined && !/^\d{8}T\d{6}Z$/u.test(until)) {
    throw new RecurrenceRuleError('UNTIL is a UTC date-time such as 20271231T235959Z.');
  }
  for (const [key, [min, max]] of Object.entries(NUMERIC_LIST_RANGES)) {
    const list = parts.get(key);
    if (list !== undefined) assertNumericList(key, list, min, max);
  }
  const byDay = parts.get('BYDAY');
  if (byDay !== undefined && !byDay.split(',').every((token) => BYDAY_TOKEN.test(token))) {
    throw new RecurrenceRuleError('BYDAY lists weekdays such as MO,WE or 2TU,-1FR.');
  }
  const wkst = parts.get('WKST');
  if (wkst !== undefined && !RRULE_WEEKDAYS.includes(wkst as (typeof RRULE_WEEKDAYS)[number])) {
    throw new RecurrenceRuleError('WKST is a weekday such as MO.');
  }

  // FREQ first, the rest as written: two spellings of one rule store as one string.
  const canonical = [
    `FREQ=${freq}`,
    ...[...parts].filter(([key]) => key !== 'FREQ').map(([key, part]) => `${key}=${part}`),
  ].join(';');

  // A rule the library cannot expand is refused here rather than by the job at 02:30.
  try {
    new RRuleTemporal({
      rruleString: canonical,
      dtstart: Temporal.ZonedDateTime.from('2026-01-05T12:00:00[UTC]'),
      temporal: Temporal,
      strict: true,
    }).all((_, index) => index < 2);
  } catch (error) {
    throw new RecurrenceRuleError(
      `That recurrence rule cannot be read: ${error instanceof Error ? error.message : 'invalid'}.`,
    );
  }
  return canonical;
}

function parseParts(rule: string): RruleParts {
  const parts = new Map<string, string>();
  for (const segment of rule.split(';')) {
    if (!PART_PATTERN.test(segment)) {
      throw new RecurrenceRuleError(`"${segment}" is not a rule part.`);
    }
    const [key, part] = segment.split('=') as [string, string];
    if (!(CUSTOM_RRULE_PARTS as readonly string[]).includes(key)) {
      throw new RecurrenceRuleError(`${key} is not a rule part an event may use.`);
    }
    if (parts.has(key)) throw new RecurrenceRuleError(`${key} is given twice.`);
    parts.set(key, part);
  }
  return parts;
}

/** The COUNT a normalised rule states, if it states one. */
export function countOf(rrule: string): number | undefined {
  const count = parseParts(rrule).get('COUNT');
  return count === undefined ? undefined : Number(count);
}

/** The UNTIL a normalised rule states, as an instant. */
export function untilOf(rrule: string): Date | undefined {
  const until = parseParts(rrule).get('UNTIL');
  if (until === undefined) return undefined;
  const iso = `${until.slice(0, 4)}-${until.slice(4, 6)}-${until.slice(6, 8)}T${until.slice(9, 11)}:${until.slice(11, 13)}:${until.slice(13, 15)}Z`;
  return new Date(iso);
}

export interface ExpandInput {
  /** A normalised rule. */
  readonly rrule: string;
  /** The first occurrence's instant. */
  readonly firstStart: Date;
  /** IANA zone the rule's wall-clock time is kept in. */
  readonly timezone: string;
  /** The last instant wanted (inclusive). */
  readonly through: Date;
  /** At most this many occurrences in total, counted from the first. */
  readonly maxOccurrences: number;
}

export interface Occurrence {
  /** 0 for the first occurrence. */
  readonly index: number;
  readonly startsAt: Date;
  /** The wall-clock start in the event's zone, e.g. `2026-10-27T19:00:00+01:00[Europe/Berlin]`. */
  readonly local: string;
}

export interface Expansion {
  readonly occurrences: readonly Occurrence[];
  /** Whether the rule produces nothing after `through` (it ran out, or reached the cap). */
  readonly exhausted: boolean;
}

/**
 * Every occurrence from the first up to `through`, capped at `maxOccurrences`.
 *
 * `exhausted` is how the materialiser knows a series has ended: the rule stopped
 * (COUNT, UNTIL, or the cap) before `through` rather than at it.
 */
export function expandOccurrences(input: ExpandInput): Expansion {
  const dtstart = Temporal.Instant.fromEpochMilliseconds(
    input.firstStart.getTime(),
  ).toZonedDateTimeISO(input.timezone);
  const throughMs = input.through.getTime();
  const rule = new RRuleTemporal({
    rruleString: input.rrule,
    dtstart,
    temporal: Temporal,
    includeDtstart: true,
  });

  const occurrences: Occurrence[] = [];
  let beyond = false;
  // The iterator stops the expansion at its first `false`, so an endless rule is
  // walked only one occurrence past the window.
  rule.all((zoned, index) => {
    if (index >= input.maxOccurrences) return false;
    const startsAtMs = zoned.epochMilliseconds;
    if (startsAtMs > throughMs) {
      beyond = true;
      return false;
    }
    occurrences.push({ index, startsAt: new Date(startsAtMs), local: zoned.toString() });
    return true;
  });

  return {
    occurrences,
    exhausted: !beyond,
  };
}
