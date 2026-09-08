/**
 * Quota period boundaries — when an allowance refills (`PLAN-2`, PDD §6).
 *
 * Pure, so the rule is testable with a fake clock and no Redis, and so the API,
 * the reset sweep and (later) the screen that says "resets Monday" cannot
 * compute three slightly different answers.
 *
 * **The period start is what names the Redis key.** `quota:v1:{user}:{key}:{start}`
 * — so a period rolling over is a key that does not exist yet, and unused
 * credit expiring is the absence of carry-over rather than a job that has to
 * run on time. That is the whole of feature map §29's "credit expiry", and it
 * is why the reset scheduler is a bookkeeping job rather than a correctness one.
 *
 * **Boundaries are computed in a configured timezone, not the account's.**
 * `quota.reset_timezone` defaults to UTC. Two replicas resolving the same
 * request must agree to the second, and the account's local midnight is not
 * something the resolver can know without a profile read on every gated action.
 * The key is region-scoped, so a market that wants local midnight gets it by
 * region rather than by user.
 *
 * **The week starts on Monday by default** (`quota.week_starts_on`, region
 * scoped). ISO-8601 says so and `locale.date_format` already ships the ISO
 * form. Recorded as PRD §12 question 34.
 *
 * ## Why the arithmetic looks like this
 *
 * `Intl.DateTimeFormat` with a `timeZone` is the only thing in the platform
 * that knows what the wall clock reads in `Europe/Berlin` right now; there is
 * no `Date` method for it. So the instant is formatted into its parts *in that
 * zone*, the parts are truncated to the boundary, and the result is converted
 * back to an instant by measuring the zone's offset at that moment. Measuring
 * the offset rather than assuming it is what makes a DST transition come out
 * right: the day a clock goes forward is 23 hours long, and a boundary computed
 * by subtracting a fixed 24 hours would land an hour into the previous day.
 */

import type { QuotaPeriod } from '@jeiger/contracts';

/** Which day a weekly period begins on. */
export type WeekStart = 'monday' | 'sunday';

export interface PeriodBounds {
  /** Inclusive start — the value that goes in the Redis key. `YYYY-MM-DD` plus a period tag. */
  readonly key: string;
  readonly startsAt: Date;
  /** Exclusive end — what a `quota` denial reports as `resetsAt`. */
  readonly endsAt: Date;
}

interface ZonedParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
  readonly weekday: number;
}

/** `Intl` formatters are expensive to build and are reused per timezone. */
const formatters = new Map<string, Intl.DateTimeFormat>();

const WEEKDAY_INDEX: Readonly<Record<string, number>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  const existing = formatters.get(timeZone);
  if (existing !== undefined) return existing;

  const created = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
  });
  formatters.set(timeZone, created);
  return created;
}

/** What the wall clock reads in `timeZone` at `instant`. */
function partsIn(instant: Date, timeZone: string): ZonedParts {
  const parts = new Map(
    formatterFor(timeZone)
      .formatToParts(instant)
      .map((part) => [part.type, part.value]),
  );

  return {
    year: Number(parts.get('year')),
    month: Number(parts.get('month')),
    day: Number(parts.get('day')),
    // `hour12: false` renders midnight as `24` in some ICU versions; `% 24`
    // makes both spellings mean the same hour.
    hour: Number(parts.get('hour')) % 24,
    minute: Number(parts.get('minute')),
    second: Number(parts.get('second')),
    weekday: WEEKDAY_INDEX[parts.get('weekday') ?? 'Sun'] ?? 0,
  };
}

/**
 * The instant at which `timeZone`'s wall clock reads midnight on the given
 * local date.
 *
 * Solved by iteration rather than by looking an offset up, because there is no
 * API that gives a zone's offset at an instant — only `Intl`, which formats an
 * instant *into* a zone. So: guess that the local time is UTC, ask what the
 * zone actually reads at that guess, and shift by how far that is from the
 * target. Two passes, because the first correction can land inside a DST
 * transition and be an hour out; the second converges, and a third would have
 * nothing to do.
 *
 * The drift is measured against the **target**, not against the guess. Against
 * the guess it is the zone's offset every time, so the second pass would apply
 * the offset twice — which is a four-hour error in New York and an hour in
 * Berlin, in the direction that hands somebody an extra period.
 *
 * Ambiguous local times — the repeated hour when clocks go back — resolve to
 * the earlier of the two, which is the right direction: a period that starts
 * earlier is never shorter than it should be.
 */
function instantOfLocal(
  local: { year: number; month: number; day: number },
  timeZone: string,
): Date {
  const target = Date.UTC(local.year, local.month - 1, local.day, 0, 0, 0);
  let guess = target;

  for (let pass = 0; pass < 2; pass += 1) {
    const seen = partsIn(new Date(guess), timeZone);
    const seenAsUtc = Date.UTC(
      seen.year,
      seen.month - 1,
      seen.day,
      seen.hour,
      seen.minute,
      seen.second,
    );
    const drift = seenAsUtc - target;
    if (drift === 0) break;
    guess -= drift;
  }

  return new Date(guess);
}

/** Add whole local days to a local date, letting `Date.UTC` normalise the overflow. */
function addDays(
  local: { year: number; month: number; day: number },
  days: number,
): { year: number; month: number; day: number } {
  const shifted = new Date(Date.UTC(local.year, local.month - 1, local.day + days));
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  };
}

/**
 * The period containing `now` for one cadence.
 *
 * @param weekStart only consulted for `weekly`.
 */
export function periodBounds(
  period: QuotaPeriod,
  now: Date,
  timeZone: string,
  weekStart: WeekStart = 'monday',
): PeriodBounds {
  const parts = partsIn(now, timeZone);
  const today = { year: parts.year, month: parts.month, day: parts.day };

  let start: { year: number; month: number; day: number };
  let end: { year: number; month: number; day: number };

  switch (period) {
    case 'daily': {
      start = today;
      end = addDays(today, 1);
      break;
    }
    case 'weekly': {
      const firstDay = weekStart === 'monday' ? 1 : 0;
      // How many days back the start of the week is. `+ 7` keeps the modulo
      // positive when the week starts on Monday and today is Sunday.
      const back = (parts.weekday - firstDay + 7) % 7;
      start = addDays(today, -back);
      end = addDays(start, 7);
      break;
    }
    case 'monthly': {
      start = { year: parts.year, month: parts.month, day: 1 };
      // Month 13 normalises to January of the next year through `Date.UTC`.
      end = { year: parts.year, month: parts.month + 1, day: 1 };
      if (end.month > 12) end = { year: end.year + 1, month: 1, day: 1 };
      break;
    }
  }

  return {
    key: periodKey(period, start),
    startsAt: instantOfLocal(start, timeZone),
    endsAt: instantOfLocal(end, timeZone),
  };
}

/**
 * The tag that goes in the Redis key.
 *
 * The cadence is part of it, so a capability whose grant changes from weekly to
 * monthly starts a fresh counter rather than inheriting a count taken against a
 * different denominator.
 */
function periodKey(
  period: QuotaPeriod,
  start: { year: number; month: number; day: number },
): string {
  const month = String(start.month).padStart(2, '0');
  const day = String(start.day).padStart(2, '0');
  return `${period[0] ?? 'd'}${start.year}-${month}-${day}`;
}
