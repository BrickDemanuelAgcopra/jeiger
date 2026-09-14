/**
 * Repeating events (`EVT-8`; feature map §11 "Recurring: daily/weekly/monthly/custom;
 * edit one vs series; cancel occurrence/series; max repeats").
 *
 * The wire shape of a recurrence rule and the one function that turns it into an
 * RFC 5545 `RRULE` value. Expanding a rule into instants needs a time-zone-aware
 * engine and lives in `apps/api` (`recurrence-engine.ts`); what is here is what a
 * form, the API and a test all have to agree on.
 *
 * ## Four frequencies, and "custom" is a restricted RRULE
 *
 * `daily`, `weekly` and `monthly` are written as fields, which is what a form
 * offers. `custom` carries an `RRULE` value for everything the three do not
 * cover ("the second and fourth Tuesday", "every year on 1 May"). It is not the
 * whole of RFC 5545: an event repeats at most daily, at the wall-clock time of
 * its first occurrence, so `FREQ` is limited to `DAILY`…`YEARLY` and the time
 * parts (`BYHOUR`, `BYMINUTE`, `BYSECOND`) are refused — an event series that
 * spawned an occurrence every minute would be a way to flood a calendar, not a
 * schedule (PRD §12 q270).
 *
 * ## An occurrence is an event
 *
 * Each occurrence is materialised as its own `events` row (ADR-057), so it has
 * its own page, RSVPs, venue booking and calendar entry. `SERIES_SCOPES` is how
 * an edit or a cancellation says whether it means one of them or the series.
 */

import { z } from 'zod';

import { IsoDateTimeSchema } from './primitives.js';

/** Feature map §11's four. */
export const RECURRENCE_FREQUENCIES = ['daily', 'weekly', 'monthly', 'custom'] as const;
export const RecurrenceFrequencySchema = z.enum(RECURRENCE_FREQUENCIES);
export type RecurrenceFrequency = z.infer<typeof RecurrenceFrequencySchema>;

/** RFC 5545 §3.3.10 weekday codes, Monday first. */
export const RRULE_WEEKDAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const;
export const RruleWeekdaySchema = z.enum(RRULE_WEEKDAYS);
export type RruleWeekday = z.infer<typeof RruleWeekdaySchema>;

/** The `FREQ` values a custom rule may use (q270). */
export const CUSTOM_RRULE_FREQUENCIES = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'] as const;

/**
 * The rule parts a custom rule may use. Everything else — the time parts, and
 * `RSCALE`/`SKIP` — is refused, for the reason the header gives.
 */
export const CUSTOM_RRULE_PARTS = [
  'FREQ',
  'INTERVAL',
  'COUNT',
  'UNTIL',
  'BYDAY',
  'BYMONTHDAY',
  'BYMONTH',
  'BYSETPOS',
  'BYYEARDAY',
  'BYWEEKNO',
  'WKST',
] as const;

/** A memory ceiling, not a policy: `event.recurrence_max_occurrences` is the policy. */
export const RECURRENCE_COUNT_CEILING = 1_000;
/** A memory ceiling on a custom rule's length. */
export const RRULE_MAX_LENGTH = 500;

const IntervalSchema = z.int().min(1).max(99);
const CountSchema = z.int().min(1).max(RECURRENCE_COUNT_CEILING);

/**
 * How a series ends: after a number of occurrences, at an instant, or — when
 * neither is given — after `event.recurrence_max_occurrences`, which is always
 * the ceiling (feature map §11 "max repeats").
 */
const EndSchema = {
  count: CountSchema.optional(),
  until: IsoDateTimeSchema.optional(),
};

const noBothEnds = (value: { count?: number | undefined; until?: string | undefined }): boolean =>
  value.count === undefined || value.until === undefined;
const BOTH_ENDS_MESSAGE = 'A series ends after a number of occurrences or at a date, not both.';

/** `daily` — every `interval` days. */
export const DailyRecurrenceSchema = z
  .object({ frequency: z.literal('daily'), interval: IntervalSchema.default(1), ...EndSchema })
  .strict();

/** `weekly` — every `interval` weeks, on the chosen weekdays (the first occurrence's by default). */
export const WeeklyRecurrenceSchema = z
  .object({
    frequency: z.literal('weekly'),
    interval: IntervalSchema.default(1),
    byWeekday: z.array(RruleWeekdaySchema).min(1).max(7).optional(),
    ...EndSchema,
  })
  .strict()
  .refine(
    (value) =>
      value.byWeekday === undefined || new Set(value.byWeekday).size === value.byWeekday.length,
    { message: 'A weekday is listed twice.', path: ['byWeekday'] },
  );

/**
 * `monthly` — every `interval` months, either on a day of the month
 * (`byMonthDay`, `-1` for the last day) or on the nth weekday (`byWeekday` +
 * `weekdayPosition`, `-1` for the last). Neither means the first occurrence's
 * day of the month.
 */
export const MonthlyRecurrenceSchema = z
  .object({
    frequency: z.literal('monthly'),
    interval: IntervalSchema.default(1),
    byMonthDay: z
      .int()
      .min(-1)
      .max(31)
      .refine((day) => day !== 0, 'There is no day 0.')
      .optional(),
    byWeekday: RruleWeekdaySchema.optional(),
    weekdayPosition: z
      .int()
      .min(-1)
      .max(4)
      .refine((position) => position !== 0, 'There is no 0th weekday.')
      .optional(),
    ...EndSchema,
  })
  .strict()
  .refine((value) => value.byMonthDay === undefined || value.byWeekday === undefined, {
    message: 'A monthly rule is on a day of the month or on a weekday, not both.',
    path: ['byMonthDay'],
  })
  .refine((value) => (value.byWeekday === undefined) === (value.weekdayPosition === undefined), {
    message: 'A weekday needs its position (1–4, or -1 for the last), and a position its weekday.',
    path: ['weekdayPosition'],
  });

/** `custom` — an RRULE value, restricted as the header says. The engine validates it. */
export const CustomRecurrenceSchema = z
  .object({
    frequency: z.literal('custom'),
    rrule: z
      .string()
      .trim()
      .min(6)
      .max(RRULE_MAX_LENGTH)
      .regex(/^(?:RRULE:)?[A-Z0-9=;,+-]+$/u, 'An RRULE value is FREQ=…;PART=… with no spaces.'),
  })
  .strict();

export const RecurrenceRuleWriteSchema = z
  .discriminatedUnion('frequency', [
    DailyRecurrenceSchema,
    WeeklyRecurrenceSchema,
    MonthlyRecurrenceSchema,
    CustomRecurrenceSchema,
  ])
  .refine((value) => value.frequency === 'custom' || noBothEnds(value), {
    message: BOTH_ENDS_MESSAGE,
    path: ['until'],
  });
export type RecurrenceRuleWrite = z.infer<typeof RecurrenceRuleWriteSchema>;

/** The `BYDAY` token for the nth weekday: `2TU`, `-1FR`. */
function ordinalWeekday(weekday: RruleWeekday, position: number): string {
  return `${position}${weekday}`;
}

/** `20261031T180000Z` — RFC 5545's UTC form, which `UNTIL` must use with a zoned `DTSTART`. */
export function toRruleUtc(instant: Date): string {
  return instant
    .toISOString()
    .replaceAll(/[-:]/gu, '')
    .replace(/\.\d{3}Z$/u, 'Z');
}

/**
 * The `RRULE` value for a written rule, without the `RRULE:` prefix.
 *
 * A custom rule is returned as given (prefix stripped, upper-cased); every other
 * rule is built from its fields, so two forms that mean the same schedule
 * produce the same string. Pure: it validates nothing the schema did not.
 */
export function toRruleString(rule: RecurrenceRuleWrite): string {
  if (rule.frequency === 'custom') {
    return rule.rrule.replace(/^RRULE:/u, '').toUpperCase();
  }

  const parts: string[] = [`FREQ=${rule.frequency.toUpperCase()}`];
  if (rule.interval !== 1) parts.push(`INTERVAL=${rule.interval}`);

  if (rule.frequency === 'weekly' && rule.byWeekday !== undefined) {
    const ordered = RRULE_WEEKDAYS.filter((day) => rule.byWeekday?.includes(day));
    parts.push(`BYDAY=${ordered.join(',')}`);
  }
  if (rule.frequency === 'monthly') {
    if (rule.byMonthDay !== undefined) parts.push(`BYMONTHDAY=${rule.byMonthDay}`);
    if (rule.byWeekday !== undefined && rule.weekdayPosition !== undefined) {
      parts.push(`BYDAY=${ordinalWeekday(rule.byWeekday, rule.weekdayPosition)}`);
    }
  }

  if (rule.count !== undefined) parts.push(`COUNT=${rule.count}`);
  if (rule.until !== undefined) parts.push(`UNTIL=${toRruleUtc(new Date(rule.until))}`);
  return parts.join(';');
}

/*
 * ---------------------------------------------------------------------------
 * Series
 * ---------------------------------------------------------------------------
 */

/**
 * `draft` until the first occurrence is published; `active` while occurrences
 * are still to come; `ended` once the rule has produced its last one;
 * `cancelled` when the organizer cancelled the series.
 */
export const EVENT_SERIES_STATUSES = ['draft', 'active', 'ended', 'cancelled'] as const;
export const EventSeriesStatusSchema = z.enum(EVENT_SERIES_STATUSES);
export type EventSeriesStatus = z.infer<typeof EventSeriesStatusSchema>;

/** Feature map §11: "edit one vs series; cancel occurrence/series". */
export const SERIES_SCOPES = ['occurrence', 'series'] as const;
export const SeriesScopeSchema = z.enum(SERIES_SCOPES);
export type SeriesScope = z.infer<typeof SeriesScopeSchema>;

/**
 * The fields a series-wide edit may not carry (q272). Moving the start or the
 * zone of every occurrence is a different rule, and the rule of a published
 * series is fixed: cancel the series and copy an occurrence to start another.
 */
export const SERIES_EDIT_FORBIDDEN_FIELDS = ['startsAt', 'timezone'] as const;

/**
 * The kinds that may repeat. A Date or Meetup Event negotiates its cost with
 * named participants (PDD §8), and a negotiation copied onto fifty-two dates is
 * fifty-two invitations nobody asked for (q269).
 */
export const NON_RECURRING_EVENT_TYPES = ['date', 'meetup'] as const;
