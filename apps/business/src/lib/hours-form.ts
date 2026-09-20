/**
 * Reading the weekly-hours grid out of a form.
 *
 * Pure, because this is where the interesting mistakes are: a grid of seven
 * days by up to six intervals is forty-two inputs, and turning them into the
 * `{ "1": [{opens, closes}] }` shape the engine reads is the part that either
 * loses Tuesday afternoon or invents it.
 *
 * ## The field naming is the contract
 *
 * `day-1-opens-0` / `day-1-closes-0`: weekday (Sunday `0` to Saturday `6`),
 * then the interval's index. A pair where both sides are empty is *absent*
 * rather than invalid — that is how a row is deleted — and a pair with one side
 * filled is an error, because "opens at 09:00 and closes never" is not a thing
 * the engine can answer with.
 *
 * ## `24:00` is a real value
 *
 * The engine reads `closes <= opens` as overnight, so a shop open until
 * midnight has to say `24:00` rather than `00:00` — which would read as
 * "closes twenty-four hours later". The validation below allows it explicitly;
 * `packages/contracts`' own `HoursIntervalSchema` is the authority and this
 * mirrors it so the form can refuse before a round trip.
 */

import { z } from 'zod';

import { failure, type ActionFailure } from '@/actions/action-result';

/** `HH:MM` on a 24-hour clock, plus the `24:00` end-of-day marker. */
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/u;

export const WEEKDAYS = ['0', '1', '2', '3', '4', '5', '6'] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/** How many `{opens, closes}` pairs one day may hold. The API's ceiling. */
export const MAX_INTERVALS_PER_DAY = 6;

export interface HoursInterval {
  readonly opens: string;
  readonly closes: string;
}

export type WeeklyHoursForm = Partial<Record<Weekday, HoursInterval[]>>;

export type ParseResult =
  | { readonly ok: true; readonly hours: WeeklyHoursForm }
  | { readonly ok: false; readonly failure: ActionFailure };

/**
 * @param prefix distinguishes several grids in one form.
 *
 * P81b's shifts page saves every shift at once, and each shift carries a
 * weekly grid of its own (`ReservationShiftWrite.windows`), so "the Tuesday
 * evening row" has to name *which* shift's Tuesday. The listing's own Hours
 * screen passes nothing and keeps the field names it has always had, so a form
 * open in a tab across a deployment still saves.
 */
export function parseWeeklyHours(form: FormData, prefix = ''): ParseResult {
  const hours: WeeklyHoursForm = {};
  const name = (day: Weekday, side: 'opens' | 'closes', index: number): string =>
    `${prefix}day-${day}-${side}-${String(index)}`;

  for (const day of WEEKDAYS) {
    const intervals: HoursInterval[] = [];

    for (let index = 0; index < MAX_INTERVALS_PER_DAY; index += 1) {
      const opens = String(form.get(name(day, 'opens', index)) ?? '').trim();
      const closes = String(form.get(name(day, 'closes', index)) ?? '').trim();

      // Both empty: the row was cleared, which is how an interval is deleted.
      if (opens.length === 0 && closes.length === 0) continue;

      if (!TIME.test(opens) || !TIME.test(closes)) {
        return {
          ok: false,
          failure: failure('Every open and close time has to be a time, like 09:00.', {
            fieldErrors: [
              {
                path: name(day, TIME.test(opens) ? 'closes' : 'opens', index),
                code: 'invalid_time',
                message: 'Expected HH:MM.',
              },
            ],
            code: 'validation_failed',
          }),
        };
      }

      intervals.push({ opens, closes });
    }

    // A day with no intervals is *closed*, and the engine reads an absent key
    // that way — so an empty array is not written. Writing one would be
    // indistinguishable in the JSON and pointlessly larger.
    if (intervals.length > 0) hours[day] = intervals;
  }

  return { ok: true, hours };
}

/** One dated override, as `PUT /hours/special` takes it. */
export const DatedHoursFormSchema = z
  .object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u, 'Expected YYYY-MM-DD'),
    closed: z.boolean(),
    intervals: z
      .array(z.object({ opens: z.string().regex(TIME), closes: z.string().regex(TIME) }))
      .max(MAX_INTERVALS_PER_DAY),
    label: z.string().trim().min(1).max(120).nullable(),
  })
  .strict()
  .refine((row) => !row.closed || row.intervals.length === 0, {
    message: 'A closed date carries no opening times.',
    path: ['intervals'],
  });
export type DatedHoursForm = z.infer<typeof DatedHoursFormSchema>;

/** A closure request, as `POST /closures` takes it. */
export const ClosureRequestSchema = z
  .object({
    kind: z.enum(['temporary', 'permanent']),
    startsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u, 'Expected YYYY-MM-DD'),
    endsOn: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/u, 'Expected YYYY-MM-DD')
      .nullable(),
    reason: z.string().trim().min(1).max(2_000).nullable(),
  })
  .strict()
  .refine((row) => row.kind !== 'permanent' || row.endsOn === null, {
    message: 'A permanent closure has no end date.',
    path: ['endsOn'],
  })
  .refine((row) => row.endsOn === null || row.endsOn >= row.startsOn, {
    message: 'A closure cannot end before it starts.',
    path: ['endsOn'],
  });
export type ClosureRequest = z.infer<typeof ClosureRequestSchema>;

/**
 * The intervals a day currently holds, padded to a fixed number of rows.
 *
 * The grid renders a constant number of inputs per day so the field names are
 * stable across a save — a grid that grew and shrank would renumber the rows
 * under somebody mid-edit, and the row they were typing in would become a
 * different row.
 */
export function rowsForDay(
  hours: WeeklyHoursForm | undefined,
  day: Weekday,
  rows: number,
): readonly HoursInterval[] {
  const existing = hours?.[day] ?? [];
  const padded: HoursInterval[] = [...existing];
  while (padded.length < rows) padded.push({ opens: '', closes: '' });
  return padded.slice(0, rows);
}
