/**
 * The opening hours (`BIZ-1`, feature map §7: "Regular, special/holiday hours;
 * temporary/permanent closure; reopening").
 *
 * ## Four sources, and a reader needs to be told which is which
 *
 * `GET /businesses/:idOrSlug/hours` answers with the regular weekly schedule,
 * the special dates, the rows an adopted holiday template contributed, and the
 * **approved** closures. Flattening them into one seven-row table would lose the
 * fact that Thursday is 09:00–17:00 *except this Thursday*, which is the thing
 * somebody checking the hours is trying to find out.
 *
 * So the regular week is a table, and anything overriding it is listed under
 * it, dated, with its label.
 *
 * ## The times are the listing's, in the listing's zone
 *
 * `WeeklyHours` carries wall-clock strings (`"09:00"`), not instants: a shop
 * opens at nine local time, on a date that has not happened yet, in a zone that
 * may change its offset before then. So they are rendered verbatim and the zone
 * is named once beneath the table. Converting them to the viewer's zone would
 * be arithmetic on an ambiguous value, and would tell somebody standing outside
 * the shop the wrong number.
 *
 * ## A permanent closure replaces the table
 *
 * Feature map §7's "temporary/permanent closure". Showing Monday to Sunday for
 * a listing that has shut down for good is an invitation to a locked door.
 */

import { getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';
import { WEEKDAYS, type Weekday } from '@jeiger/contracts';

import type { ApiSchedule } from '@/lib/server/business';
import { glassPanel } from '@/lib/glass';

export interface HoursTableProps {
  readonly schedule: ApiSchedule;
}

/** Message keys for the weekday names, indexed by the same 0–6 the API uses. */
const DAY_KEYS = [
  'day.sunday',
  'day.monday',
  'day.tuesday',
  'day.wednesday',
  'day.thursday',
  'day.friday',
  'day.saturday',
] as const;

export async function HoursTable({ schedule }: HoursTableProps): Promise<React.JSX.Element> {
  const t = await getTranslations('business.hours');

  const permanent = schedule.closures.find(
    (closure) => closure.kind === 'permanent' && closure.status === 'approved',
  );

  if (permanent !== undefined) {
    return (
      <section aria-labelledby="hours-heading" className={glassPanel('flex flex-col gap-2 p-5')}>
        <h2 id="hours-heading" className="type-h3">
          {t('heading')}
        </h2>
        <p className="rounded-md border border-border bg-surface-muted px-3 py-2 text-sm">
          {t('permanentlyClosed', { date: permanent.startsOn })}
          {permanent.reason === null ? null : ` — ${permanent.reason}`}
        </p>
      </section>
    );
  }

  const overrides = [
    ...schedule.special.map((row) => ({ ...row, kind: 'special' as const })),
    ...schedule.holidays.map((row) => ({ ...row, kind: 'holiday' as const })),
  ].toSorted((left, right) => left.date.localeCompare(right.date));

  const temporary = schedule.closures.filter(
    (closure) => closure.kind === 'temporary' && closure.status === 'approved',
  );

  return (
    <section aria-labelledby="hours-heading" className={glassPanel('flex flex-col gap-3 p-5')}>
      <h2 id="hours-heading" className="type-h3">
        {t('heading')}
      </h2>

      <table className="w-full text-sm">
        <caption className="sr-only">{t('caption')}</caption>
        <tbody>
          {WEEKDAYS.map((day) => (
            <tr key={day} className="border-b border-border last:border-b-0">
              {/* A row header, so a screen reader reads "Monday, 09:00 to
                  17:00" rather than two unrelated cells. */}
              <th scope="row" className="py-1.5 pr-4 text-left font-normal">
                {t(DAY_KEYS[day as Weekday])}
              </th>
              <td className="py-1.5 text-right tabular-nums">
                {formatDay(schedule.weekly[String(day)], t('closed'))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {schedule.timezone === null ? null : (
        <p className="text-xs text-foreground-subtle">
          {t('timezone', { zone: schedule.timezone })}
        </p>
      )}

      {overrides.length === 0 ? null : (
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">{t('specialHeading')}</h3>
          <ul className="flex flex-col gap-1 text-sm">
            {overrides.map((row) => (
              <li key={`${row.kind}:${row.date}`} className="flex items-center gap-2">
                <span className="tabular-nums">{row.date}</span>
                <span className="text-foreground-muted">
                  {formatDay(row.intervals, t('closed'))}
                </span>
                {row.label === null || row.label === undefined ? null : (
                  <Badge tone="glass" size="sm">
                    {row.label}
                  </Badge>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {temporary.length === 0 ? null : (
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">{t('closuresHeading')}</h3>
          <ul className="flex flex-col gap-1 text-sm text-foreground-muted">
            {temporary.map((closure) => (
              <li key={`${closure.startsOn}:${closure.endsOn ?? ''}`}>
                {closure.endsOn === null
                  ? t('closedFrom', { from: closure.startsOn })
                  : t('closedBetween', { from: closure.startsOn, to: closure.endsOn })}
                {closure.reason === null ? null : ` — ${closure.reason}`}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/**
 * One day's intervals, or "Closed".
 *
 * An empty array and an absent key mean the same thing — `WeeklyHoursSchema` is
 * a partial record — and both mean closed. Several intervals is a split day
 * (lunch and dinner), joined rather than collapsed to the outer bounds, because
 * "12:00–14:00, 18:00–23:00" and "12:00–23:00" are different opening hours.
 */
function formatDay(
  intervals: readonly { readonly opens: string; readonly closes: string }[] | undefined,
  closedWord: string,
): string {
  if (intervals === undefined || intervals.length === 0) return closedWord;
  return intervals.map((interval) => `${interval.opens}–${interval.closes}`).join(', ');
}
