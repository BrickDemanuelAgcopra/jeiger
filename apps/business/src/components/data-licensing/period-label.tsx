/**
 * A release's period in words (TASK-106r): an export's one release, an ISO
 * week, or a UTC calendar month — the periods `dataReleasePeriodOf` makes.
 * The month is named in UTC, because that is the month the release covers
 * wherever the reader is.
 */

import { getFormatter, getTranslations } from 'next-intl/server';

import { periodPartsOf } from '@/lib/data-licensing-view';

export async function PeriodLabel({
  period,
}: {
  readonly period: string;
}): Promise<React.JSX.Element> {
  const [t, format] = await Promise.all([getTranslations('dataLicensing.periods'), getFormatter()]);
  const parts = periodPartsOf(period);
  const text =
    parts.kind === 'export'
      ? t('export')
      : parts.kind === 'week'
        ? t('week', { year: String(parts.year), week: parts.week })
        : format.dateTime(firstOfMonth(parts.year, parts.month), {
            month: 'long',
            year: 'numeric',
            timeZone: 'UTC',
          });
  return (
    <span data-period={period} title={period}>
      {text}
    </span>
  );
}

/** Midnight UTC on the first day of a month. */
function firstOfMonth(year: number, month: number): Date {
  return new Date(
    `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01T00:00:00.000Z`,
  );
}
