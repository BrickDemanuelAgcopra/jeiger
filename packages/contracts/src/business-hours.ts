/**
 * The hours engine — `BIZ-1`'s "regular/special hours, closures", feature map
 * §7 ("Regular, special/holiday hours; temporary/permanent closure; reopening
 * … Hours engine, holiday templates") and the `open now` half of `BIZ-6`.
 *
 * Everything here is **pure**. `evaluateOpenState` takes a schedule, an instant
 * and a time zone and returns an answer; it reads no clock it was not given and
 * no database at all. That is the same split `evaluateCategoryEligibility` and
 * `computeProfileCompletion` make, and it is what lets the DST cases below be
 * asserted in a unit test with no container: the semantics live here, the
 * storage and the caching live in `apps/api`'s `modules/business`.
 *
 * ## Time zones without a dependency
 *
 * Nothing time-zone aware is installed and `pnpm outdated` is clean, so the two
 * conversions are built on `Intl`, which Node ships with full ICU:
 *
 * - `zonedPartsOf` — an instant to wall-clock parts in a zone, via
 *   `Intl.DateTimeFormat(…, { timeZone }).formatToParts`.
 * - `instantOfZoned` — wall-clock parts back to an instant, by solving for the
 *   offset (see the function's own comment). This direction is the one with no
 *   total answer: a spring-forward gap names an instant that does not exist and
 *   a fall-back repeat names two.
 *
 * **The two ambiguities are resolved deliberately, not incidentally.** A time
 * inside a spring-forward gap resolves to the instant the clock jumps *to*, so
 * a shop opening at 02:00 on the US spring transition opens at 03:00 local
 * rather than not at all. A time in a fall-back repeat resolves to the
 * **earlier** of the two, so a bar closing at 01:30 closes on the first pass —
 * which is the answer a customer standing outside wants, and the conservative
 * one for anyone relying on "closed".
 *
 * ## Precedence
 *
 * Five layers, applied in this order, most specific first:
 *
 * 1. **A permanent closure** that has begun. Nothing overrides it; the listing
 *    is closed for good and `BIZ-1`'s "reopening" is a new closure decision,
 *    not a schedule.
 * 2. **A temporary closure** covering the local date.
 * 3. **A special-hours row** for the local date — `BIZ-1`'s "special/holiday
 *    hours", written by the business.
 * 4. **A holiday-template row** for the local date — feature map §7's Super
 *    Admin "holiday templates", applied to every business that adopts one. A
 *    business's own special hours beat the template it adopted, because
 *    overriding the template for one date is exactly why a business would want
 *    to.
 * 5. **The weekly hours.**
 *
 * ## Overnight
 *
 * `closes <= opens` means the interval runs into the next day, so `20:00–03:00`
 * on Saturday is open at 02:00 on Sunday. Every evaluation therefore examines
 * the **previous** local day as well as the current one — which is also why the
 * previous day's layer is resolved separately: a Saturday shift spilling into a
 * Sunday the business declared closed still closes at 03:00.
 *
 * `24:00` is legal as a closing time and means midnight at the end of the day;
 * `00:00–24:00` is the way to say "open all day", and `24:00` may not appear as
 * an opening time.
 */

import { z } from 'zod';

/*
 * ---------------------------------------------------------------------------
 * Vocabulary
 * ---------------------------------------------------------------------------
 */

/** Sunday is 0, as `Date.prototype.getDay` and `Intl`'s weekday order have it. */
export const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6] as const;
export type Weekday = (typeof WEEKDAYS)[number];

export const MINUTES_PER_DAY = 24 * 60;

/**
 * `HH:MM` on a 24-hour clock, `24:00` included.
 *
 * A string rather than a minute count because it is what an administrator
 * types, what an API response shows and what a `hours_json` column reads as
 * without a decoder — and because a number would silently accept `1_000`.
 */
export const ClockTimeSchema = z
  .string()
  .regex(/^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/u, 'Expected HH:MM on a 24-hour clock');
export type ClockTime = z.infer<typeof ClockTimeSchema>;

/** `YYYY-MM-DD` in the business's own zone — a calendar date, never an instant. */
export const CalendarDateSchema = z
  .string()
  .regex(/^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/u, 'Expected YYYY-MM-DD');
export type CalendarDate = z.infer<typeof CalendarDateSchema>;

/**
 * One opening interval.
 *
 * `closes <= opens` is legal and means overnight; the two being equal means a
 * full twenty-four hours starting at that time, which is the only reading that
 * makes `18:00–18:00` mean anything other than nothing.
 */
export const HoursIntervalSchema = z
  .object({ opens: ClockTimeSchema, closes: ClockTimeSchema })
  .strict()
  .refine((interval) => interval.opens !== '24:00', {
    message: 'A day cannot open at 24:00',
    path: ['opens'],
  });
export type HoursInterval = z.infer<typeof HoursIntervalSchema>;

/**
 * `BIZ-1`'s regular hours, as `businesses.hours_json`.
 *
 * Keyed by weekday number as a string, because that is what JSON gives back and
 * an array of seven would make "Tuesday" a position somebody has to count to.
 * A weekday with no key is closed; a weekday with an empty array is closed and
 * says so explicitly, which is what a form writes when somebody unticks a day.
 */
export const WeeklyHoursSchema = z.partialRecord(
  z.enum(['0', '1', '2', '3', '4', '5', '6']),
  z.array(HoursIntervalSchema).max(6),
);
export type WeeklyHours = z.infer<typeof WeeklyHoursSchema>;

/**
 * One dated override — a business's own special hours or a template's row.
 *
 * `closed: true` with intervals is refused rather than silently preferring one:
 * "closed on the 25th" and "open 10–14 on the 25th" are different decisions and
 * a row holding both is a bug in whatever wrote it.
 */
export const DatedHoursSchema = z
  .object({
    date: CalendarDateSchema,
    closed: z.boolean(),
    intervals: z.array(HoursIntervalSchema).max(6),
    label: z.string().trim().min(1).max(120).nullable(),
  })
  .strict()
  .refine((row) => !row.closed || row.intervals.length === 0, {
    message: 'A closed date carries no intervals',
    path: ['intervals'],
  });
export type DatedHours = z.infer<typeof DatedHoursSchema>;

/** Feature map §7's "temporary/permanent closure; reopening". */
export const CLOSURE_KINDS = ['temporary', 'permanent'] as const;
export const ClosureKindSchema = z.enum(CLOSURE_KINDS);
export type ClosureKind = z.infer<typeof ClosureKindSchema>;

/**
 * A closure as the engine reads it — only the three fields that decide an
 * answer. The workflow around it (who requested it, who approved it) is the
 * `business_closures` row, and the engine is given the approved ones.
 *
 * `endsOn` is inclusive: a business closed `2026-01-05`..`2026-01-05` is closed
 * for that whole day, because a half-open range would make a one-day closure
 * read as `05`..`06` and nobody types that.
 */
export const HoursClosureSchema = z
  .object({
    kind: ClosureKindSchema,
    startsOn: CalendarDateSchema,
    endsOn: CalendarDateSchema.nullable(),
  })
  .strict()
  .refine((closure) => closure.kind !== 'permanent' || closure.endsOn === null, {
    message: 'A permanent closure has no end date',
    path: ['endsOn'],
  })
  .refine((closure) => closure.endsOn === null || closure.endsOn >= closure.startsOn, {
    message: 'A closure cannot end before it starts',
    path: ['endsOn'],
  });
export type HoursClosure = z.infer<typeof HoursClosureSchema>;

/** Everything the engine needs to answer "open now?". */
export const BusinessScheduleSchema = z
  .object({
    weekly: WeeklyHoursSchema,
    /** The business's own dated overrides. At most one row per date. */
    special: z.array(DatedHoursSchema).max(400),
    /** Rows contributed by an adopted holiday template. */
    holidays: z.array(DatedHoursSchema).max(400),
    closures: z.array(HoursClosureSchema).max(50),
  })
  .strict();
export type BusinessSchedule = z.infer<typeof BusinessScheduleSchema>;

/** An empty schedule — a listing whose hours nobody has written yet. */
export const EMPTY_SCHEDULE: BusinessSchedule = {
  weekly: {},
  special: [],
  holidays: [],
  closures: [],
};

/*
 * ---------------------------------------------------------------------------
 * The answer
 * ---------------------------------------------------------------------------
 */

/**
 * The four states a listing can be in.
 *
 * `closed` and the two closure states are deliberately different values rather
 * than one `closed` with a flag: a result card renders "Closed" for the first
 * and "Temporarily closed" for the second, and `BIZ-6` lists them as different
 * badges.
 */
export const OPEN_STATES = ['open', 'closed', 'closed_temporarily', 'closed_permanently'] as const;
export const OpenStateNameSchema = z.enum(OPEN_STATES);
export type OpenStateName = z.infer<typeof OpenStateNameSchema>;

export interface OpenState {
  readonly state: OpenStateName;
  /** When the current opening ends, as an ISO instant. Present only when open. */
  readonly closesAt?: string;
  /**
   * When it next opens, as an ISO instant.
   *
   * Absent when it is open, when it is permanently closed, and when nothing in
   * the horizon opens at all — a listing with no hours written is closed with
   * no next opening rather than closed until a date the engine invented.
   */
  readonly opensAt?: string;
  /** The label of the dated row that decided it, when one did ("Christmas Day"). */
  readonly label?: string;
}

/*
 * ---------------------------------------------------------------------------
 * Time-zone conversion
 * ---------------------------------------------------------------------------
 */

/** Wall-clock parts in some zone. `weekday` is 0..6 with Sunday at 0. */
export interface ZonedParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly weekday: Weekday;
}

/**
 * One formatter per zone.
 *
 * Constructing an `Intl.DateTimeFormat` is the expensive part of this file —
 * roughly two orders of magnitude more than formatting with one — and
 * `evaluateOpenState` builds several parts per call. The map is unbounded in
 * principle and bounded in practice by the number of IANA zones a deployment
 * actually serves.
 */
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timezone: string): Intl.DateTimeFormat {
  const existing = formatters.get(timezone);
  if (existing !== undefined) return existing;

  // `hourCycle: 'h23'` rather than `hour12: false`: the latter renders midnight
  // as hour 24 in several locales, which would put every midnight on the wrong
  // day. `en-US` is pinned for the same reason — the parts must not depend on
  // the host's locale.
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
  });
  formatters.set(timezone, formatter);
  return formatter;
}

const WEEKDAY_INDEX: Readonly<Record<string, Weekday>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

/** Is this a zone `Intl` knows? The membership check a schema cannot make. */
export function isSupportedTimezone(timezone: string): boolean {
  try {
    formatterFor(timezone);
    return true;
  } catch {
    return false;
  }
}

/** An instant, as the wall clock in `timezone` reads it. */
export function zonedPartsOf(timezone: string, instant: Date): ZonedParts {
  const parts = formatterFor(timezone).formatToParts(instant);
  const read = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? '';

  return {
    year: Number(read('year')),
    month: Number(read('month')),
    day: Number(read('day')),
    hour: Number(read('hour')),
    minute: Number(read('minute')),
    weekday: WEEKDAY_INDEX[read('weekday')] ?? 0,
  };
}

/** The zone's offset from UTC at an instant, in minutes (east of Greenwich positive). */
function offsetMinutesAt(timezone: string, instant: Date): number {
  const parts = zonedPartsOf(timezone, instant);
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  // The formatter drops seconds, so compare against the instant with its own
  // seconds removed — otherwise a non-zero second would show up as a fractional
  // minute of offset.
  const flooredInstant = Math.floor(instant.getTime() / 60_000) * 60_000;
  return (asUtc - flooredInstant) / 60_000;
}

/**
 * Wall-clock parts in a zone, back to the instant they name.
 *
 * The offset depends on the instant and the instant depends on the offset, so
 * this solves rather than computes: read the offset at the wall time
 * *interpreted as UTC*, subtract it to get a candidate, then read the offset
 * again at that candidate. Two passes settle every real zone, because a
 * transition moves the clock by at most a few hours and the first candidate is
 * always within that of the answer.
 *
 * The verification step is what makes the two ambiguities explicit:
 *
 * - **Fall-back.** Two instants read the same wall clock. Both candidates
 *   round-trip, and the first pass produces the one with the *larger* offset —
 *   the earlier of the two — which is the resolution documented in this file's
 *   header.
 * - **Spring forward.** No instant reads that wall clock. Neither candidate
 *   round-trips, and the answer is the instant the clock jumps to: the wall time
 *   converted with the offset *before* the transition, which lands after it.
 *   That is what the second pass already produces, so the fallback is simply to
 *   keep it.
 */
export function instantOfZoned(
  timezone: string,
  parts: { year: number; month: number; day: number; hour: number; minute: number },
): Date {
  const wallAsUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);

  const firstOffset = offsetMinutesAt(timezone, new Date(wallAsUtc));
  const firstGuess = new Date(wallAsUtc - firstOffset * 60_000);

  const secondOffset = offsetMinutesAt(timezone, firstGuess);
  if (secondOffset === firstOffset) return firstGuess;

  const secondGuess = new Date(wallAsUtc - secondOffset * 60_000);
  // The second guess round-trips unless the wall time is inside a gap, in which
  // case the first guess — computed with the pre-transition offset — is the
  // instant the clock jumps to.
  return offsetMinutesAt(timezone, secondGuess) === secondOffset ? secondGuess : firstGuess;
}

/*
 * ---------------------------------------------------------------------------
 * Calendar arithmetic on `YYYY-MM-DD`
 * ---------------------------------------------------------------------------
 */

/** The local calendar date of an instant, as `YYYY-MM-DD`. */
export function localDateOf(timezone: string, instant: Date): CalendarDate {
  const parts = zonedPartsOf(timezone, instant);
  return formatCalendarDate(parts.year, parts.month, parts.day);
}

function formatCalendarDate(year: number, month: number, day: number): CalendarDate {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Shift a calendar date by whole days.
 *
 * Arithmetic in UTC on a date that carries no zone: the input has no offset to
 * lose, so this is calendar arithmetic and not a time conversion. Doing it in
 * the business's zone would make "the day before" undefined on a transition.
 */
export function addCalendarDays(date: CalendarDate, days: number): CalendarDate {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const shifted = new Date(Date.UTC(year, month - 1, day + days));
  return formatCalendarDate(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth() + 1,
    shifted.getUTCDate(),
  );
}

/** Sunday-0 weekday of a calendar date. */
export function weekdayOf(date: CalendarDate): Weekday {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay() as Weekday;
}

/** `'HH:MM'` to minutes past local midnight. `'24:00'` is 1 440. */
export function minutesOfClockTime(time: ClockTime): number {
  const [hours, minutes] = time.split(':').map(Number) as [number, number];
  return hours * 60 + minutes;
}

/*
 * ---------------------------------------------------------------------------
 * Resolving one day
 * ---------------------------------------------------------------------------
 */

/** What a single local date opens for, after precedence has been applied. */
export interface ResolvedDay {
  readonly date: CalendarDate;
  readonly intervals: readonly HoursInterval[];
  /** The dated row that decided it, when a dated row did. */
  readonly label: string | null;
}

function datedRowFor(rows: readonly DatedHours[], date: CalendarDate): DatedHours | undefined {
  return rows.find((row) => row.date === date);
}

/**
 * The intervals one local date opens for, ignoring closures.
 *
 * Closures are applied a layer up, against the date an interval *starts* on,
 * which is what lets a Saturday 20:00–03:00 shift finish when a closure begins
 * on the Sunday. Cutting service in half at local midnight would be a stricter
 * reading of "closed from the 5th" and a worse one for the people inside.
 */
export function resolveDay(schedule: BusinessSchedule, date: CalendarDate): ResolvedDay {
  const special = datedRowFor(schedule.special, date);
  if (special !== undefined) {
    return { date, intervals: special.intervals, label: special.label };
  }

  const holiday = datedRowFor(schedule.holidays, date);
  if (holiday !== undefined) {
    return { date, intervals: holiday.intervals, label: holiday.label };
  }

  const weekday = weekdayOf(date);
  const key = String(weekday) as `${Weekday}`;
  return { date, intervals: schedule.weekly[key] ?? [], label: null };
}

/** The closure in force on a local date, if any. Permanent wins over temporary. */
export function closureOn(
  schedule: BusinessSchedule,
  date: CalendarDate,
): HoursClosure | undefined {
  const covering = schedule.closures.filter(
    (closure) => closure.startsOn <= date && (closure.endsOn === null || closure.endsOn >= date),
  );
  return covering.find((closure) => closure.kind === 'permanent') ?? covering[0];
}

/** One resolved opening, as a pair of instants. */
export interface OpeningWindow {
  readonly opensAt: Date;
  readonly closesAt: Date;
  readonly label: string | null;
}

/**
 * Every opening that *starts* on one local date, as instants.
 *
 * `closes <= opens` runs into the next day, which is why the end is built from
 * the following calendar date rather than from a minute count added to the
 * start: adding 1 440 minutes to an instant crosses a DST transition by adding
 * the wrong amount, while `03:00 on the 9th` is `03:00 on the 9th` whatever the
 * clocks did overnight.
 */
function openingsStartingOn(
  schedule: BusinessSchedule,
  timezone: string,
  date: CalendarDate,
): OpeningWindow[] {
  if (closureOn(schedule, date) !== undefined) return [];

  const day = resolveDay(schedule, date);
  const [year, month, dayOfMonth] = date.split('-').map(Number) as [number, number, number];

  return day.intervals.map((interval) => {
    const opensMinutes = minutesOfClockTime(interval.opens);
    const closesMinutes = minutesOfClockTime(interval.closes);
    // Two ways an interval ends on the following calendar date: it wraps past
    // midnight (`closes <= opens`), or it closes *at* midnight, which `24:00`
    // spells and which is `00:00` on the next day.
    const endsNextDay = closesMinutes <= opensMinutes || closesMinutes === MINUTES_PER_DAY;
    const endDate = endsNextDay ? addCalendarDays(date, 1) : date;
    const [endYear, endMonth, endDay] = endDate.split('-').map(Number) as [number, number, number];

    return {
      opensAt: instantOfZoned(timezone, {
        year,
        month,
        day: dayOfMonth,
        hour: Math.floor(opensMinutes / 60),
        minute: opensMinutes % 60,
      }),
      closesAt: instantOfZoned(timezone, {
        year: endYear,
        month: endMonth,
        day: endDay,
        hour: Math.floor((closesMinutes % MINUTES_PER_DAY) / 60),
        minute: closesMinutes % 60,
      }),
      label: day.label,
    };
  });
}

/**
 * Every opening in a window of local dates, as instants, earliest first.
 *
 * The public face of `openingsStartingOn`, and the only reason it is public is
 * `SRCH-3`'s "open now" filter. A search index cannot evaluate a wall clock:
 * each document has its own time zone, and no query language will apply
 * per-document zones to `now`. So P21 expands this schedule into concrete UTC
 * intervals at index time and stores them as a `date_range` field, where "open
 * right now" is a `term` query on the instant. The horizon is a configuration
 * (`search.open_now_horizon_days`) and a background job re-expands a document
 * before its windows run out.
 *
 * **Windows are those that *start* on one of the dates**, which is why an
 * overnight interval belongs to the evening it opened rather than the morning
 * it ends — the same rule `evaluateOpenState` needs when it looks at yesterday.
 * A caller that wants coverage of `from` itself must therefore begin a day
 * earlier, exactly as the engine below does.
 *
 * **A closed date contributes nothing**, because `openingsStartingOn` already
 * drops it: a closure is not an opening with a flag, it is the absence of one.
 * That is what lets the index answer "open now" from these ranges alone, and
 * why the two closure states are carried beside them rather than inside them.
 */
export function openingWindows(
  schedule: BusinessSchedule,
  timezone: string,
  from: CalendarDate,
  days: number,
): OpeningWindow[] {
  const windows: OpeningWindow[] = [];
  for (let offset = 0; offset < days; offset += 1) {
    windows.push(...openingsStartingOn(schedule, timezone, addCalendarDays(from, offset)));
  }
  return windows.toSorted((left, right) => left.opensAt.getTime() - right.opensAt.getTime());
}

/*
 * ---------------------------------------------------------------------------
 * The engine
 * ---------------------------------------------------------------------------
 */

/**
 * How many days ahead `opensAt` will look before giving up.
 *
 * Fourteen, so a business closed for a fortnight still reports when it reopens
 * and a business with no hours at all reports nothing after fourteen cheap
 * iterations rather than scanning a year. A constant rather than config: it is
 * the cost of an answer, not a product rule.
 */
const NEXT_OPENING_HORIZON_DAYS = 14;

/**
 * `isOpenNow(tz)` — the whole engine, as one pure function.
 *
 * Reads `at` as the instant in question and `timezone` as the business's own
 * zone (never the caller's: a New York restaurant is closed at 3 a.m. New York
 * time whoever is asking).
 */
export function evaluateOpenState(
  schedule: BusinessSchedule,
  timezone: string,
  at: Date,
): OpenState {
  const today = localDateOf(timezone, at);

  // The previous day is examined too, because an overnight interval that began
  // yesterday is the one covering the small hours of today. Both closure states
  // are decided *after* this, so a shift in progress when a closure begins
  // finishes — consistently for temporary and permanent alike.
  const yesterday = addCalendarDays(today, -1);
  const windows = openingWindows(schedule, timezone, yesterday, 2);

  const open = windows.find(
    (window) =>
      window.opensAt.getTime() <= at.getTime() && at.getTime() < window.closesAt.getTime(),
  );
  if (open !== undefined) {
    return {
      state: 'open',
      closesAt: open.closesAt.toISOString(),
      ...(open.label === null ? {} : { label: open.label }),
    };
  }

  const closure = closureOn(schedule, today);
  // A permanent closure has no reopening to report, and reporting one would be
  // the engine contradicting the decision.
  if (closure?.kind === 'permanent') return { state: 'closed_permanently' };

  if (closure !== undefined) {
    // A temporary closure ends on a date, but "when does it reopen" is still a
    // question about the schedule after that date — the horizon scan settles it,
    // and answers nothing when the closure outlasts the horizon.
    return { state: 'closed_temporarily', ...nextOpening(schedule, timezone, at, today) };
  }

  return { state: 'closed', ...nextOpening(schedule, timezone, at, today) };
}

/** `{ opensAt }`, or `{}` when nothing in the horizon opens. */
function nextOpening(
  schedule: BusinessSchedule,
  timezone: string,
  at: Date,
  today: CalendarDate,
): { opensAt?: string; label?: string } {
  // `openingWindows` is sorted, and a window that starts on a later local date
  // cannot open earlier than one starting on an earlier date, so the first
  // future window in the whole range is the next opening — the same answer the
  // old day-by-day scan gave, with one implementation instead of two.
  const upcoming = openingWindows(
    schedule,
    timezone,
    today,
    NEXT_OPENING_HORIZON_DAYS + 1,
  ).find((window) => window.opensAt.getTime() > at.getTime());

  if (upcoming === undefined) return {};
  return {
    opensAt: upcoming.opensAt.toISOString(),
    ...(upcoming.label === null ? {} : { label: upcoming.label }),
  };
}

/** The boolean `BIZ-6`'s result card and P21's index refresh ask for. */
export function isOpenNow(
  schedule: BusinessSchedule,
  timezone: string,
  at: Date = new Date(),
): boolean {
  return evaluateOpenState(schedule, timezone, at).state === 'open';
}

/**
 * Refuse a day whose intervals overlap.
 *
 * Not a `refine` on `WeeklyHoursSchema`, because an overlap is only meaningful
 * once the overnight rule is applied and a schema that folded the rule in would
 * have to duplicate `openingsStartingOn`. Called by the write path; the read
 * path tolerates an overlap that predates the check by taking the first
 * matching window, which is why `evaluateOpenState` never throws.
 *
 * **Each pair is compared against the day before and the day after as well.**
 * `20:00–03:00` and `02:00–06:00` do not collide on the day they are written
 * on, and collide every night once the day repeats — which is what a weekly
 * schedule is. Comparing one day in isolation would accept a list that is
 * plainly two answers to "when are you open at 02:30".
 */
export function findOverlappingIntervals(
  intervals: readonly HoursInterval[],
): readonly [HoursInterval, HoursInterval] | undefined {
  const spans = intervals.map((interval) => {
    const opens = minutesOfClockTime(interval.opens);
    const closes = minutesOfClockTime(interval.closes);
    return { interval, opens, closes: closes <= opens ? closes + MINUTES_PER_DAY : closes };
  });

  const shifts = [-MINUTES_PER_DAY, 0, MINUTES_PER_DAY];

  for (let left = 0; left < spans.length; left += 1) {
    for (let right = left + 1; right < spans.length; right += 1) {
      const a = spans[left];
      const b = spans[right];
      if (a === undefined || b === undefined) continue;

      const collides = shifts.some(
        (shift) => a.opens < b.closes + shift && b.opens + shift < a.closes,
      );
      if (collides) return [a.interval, b.interval];
    }
  }
  return undefined;
}
