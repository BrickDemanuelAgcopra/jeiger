/**
 * The book by month, and one day's report (P97d · `RST-2`; feature map §22
 * row 3 "calendar / list views", "daily reports"; the API is P97b's, ADR-131
 * §7).
 *
 * The **list view** is the book itself (P81b), one day at a time; this is the
 * calendar beside it — each local day of a month with its bookings, covers and
 * venue bookings, each day a link to that day's report below and to that day
 * in the book. Days are the listing's (`GET …/floor/calendar` counts in its
 * zone, q875), so the grid reads the month the API answered and never works a
 * weekday out in the browser's zone.
 *
 * ## The report is recomputed, and nothing unmeasured is a zero
 *
 * `GET …/floor/reports/daily` is a pure contracts function over the day's rows
 * on every read. An average over nothing is `null` and is drawn as a dash with
 * the reason (P85d), never `0 min`.
 *
 * A screen with no verb on it: both reads decide nothing, and it draws no form.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import type { DailyReport } from '@jeiger/contracts';
import { cn } from '@jeiger/ui';

import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { ReservationTabs } from '@/components/reservations/reservation-tabs';
import { leadingBlanks, monthFromParam, monthSpan, shiftMonth } from '@/lib/guest-manager';
import { can } from '@/lib/membership';
import { dateFromParam, todayAt } from '@/lib/reservation-day';
import { reservationTabPath } from '@/lib/reservation-nav';
import { businessDetail } from '@/lib/server/business';
import { bookCalendar, dailyReport } from '@/lib/server/guest-manager';
import { membership } from '@/lib/server/memberships';

const MANAGE = 'permission.reservation.manage';

/** Monday first; a date's weekday is the same in every zone. */
const WEEKDAY_SAMPLES = [
  '2026-06-01',
  '2026-06-02',
  '2026-06-03',
  '2026-06-04',
  '2026-06-05',
  '2026-06-06',
  '2026-06-07',
];

/** A calendar date's noon at UTC — what its weekday and its name are read from. */
function noon(day: string): Date {
  return new Date(`${day}T12:00:00Z`);
}

/** `Label n · Label n`, or `null` when nothing was counted. */
function tally<K extends string>(
  counts: Partial<Record<K, number>>,
  label: (key: K) => string,
): string | null {
  const entries = Object.entries(counts) as [K, number][];
  return entries.length === 0
    ? null
    : entries.map(([key, count]) => `${label(key)} ${String(count)}`).join(' · ');
}

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reservations');
  return { title: t('tabs.calendar') };
}

export default async function BookCalendarPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query, t, format] = await Promise.all([
    params,
    searchParams,
    getTranslations('reservations'),
    getFormatter(),
  ]);

  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, MANAGE)) return <PermissionRequired permission={MANAGE} />;

  const detail = await businessDetail(businessId);
  const zone = (detail.ok ? detail.data.timezone : null) ?? 'UTC';
  const now = new Date();
  const today = todayAt(zone, now);
  const date = dateFromParam(
    typeof query['date'] === 'string' ? query['date'] : undefined,
    zone,
    now,
  );
  const month = monthFromParam(
    typeof query['month'] === 'string' ? query['month'] : undefined,
    date,
  );
  const span = monthSpan(month);

  const [calendar, report] = await Promise.all([
    bookCalendar(businessId, span),
    dailyReport(businessId, date),
  ]);

  const here = reservationTabPath(businessId, 'calendar');
  const monthLabel = format.dateTime(noon(span.from), {
    timeZone: 'UTC',
    month: 'long',
    year: 'numeric',
  });
  const dayLabel = (day: string): string =>
    format.dateTime(noon(day), { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });

  return (
    <>
      <PageHeader title={t('tabs.calendar')} description={t('calendar.subtitle')} />
      <ReservationTabs businessId={businessId} active="calendar" />

      <Panel
        title={monthLabel}
        description={t('calendar.hint')}
        actions={
          <nav aria-label={t('calendar.changeMonth')} className="flex flex-wrap gap-2 text-sm">
            <Link
              href={`${here}?month=${shiftMonth(month, -1)}&date=${date}` as Route}
              className="text-link underline underline-offset-2"
            >
              {t('calendar.previousMonth')}
            </Link>
            <Link href={here as Route} className="text-link underline underline-offset-2">
              {t('today')}
            </Link>
            <Link
              href={`${here}?month=${shiftMonth(month, 1)}&date=${date}` as Route}
              className="text-link underline underline-offset-2"
            >
              {t('calendar.nextMonth')}
            </Link>
          </nav>
        }
      >
        {!calendar.ok ? (
          <ReadNotice reason={calendar.reason} />
        ) : (
          <ol
            className="grid grid-cols-7 gap-1 text-sm"
            aria-label={t('calendar.gridLabel', { month: monthLabel })}
            data-testid="book-calendar"
          >
            {WEEKDAY_SAMPLES.map((sample) => (
              <li
                key={sample}
                aria-hidden="true"
                className="px-1 text-center text-xs text-foreground-muted"
              >
                {format.dateTime(noon(sample), { timeZone: 'UTC', weekday: 'short' })}
              </li>
            ))}
            {Array.from({ length: leadingBlanks(span.from) }, (_, index) => (
              <li key={`blank-${String(index)}`} aria-hidden="true" />
            ))}
            {calendar.data.days.map((day) => (
              <li key={day.date}>
                <Link
                  href={`${here}?month=${month}&date=${day.date}` as Route}
                  aria-current={day.date === date ? 'date' : undefined}
                  aria-label={t('calendar.dayLabel', {
                    day: dayLabel(day.date),
                    bookings: day.reservations,
                    covers: day.covers,
                    events: day.venueBookings,
                  })}
                  className={cn(
                    'block min-h-16 rounded-md border px-1.5 py-1',
                    day.date === date ? 'border-primary' : 'border-border',
                    day.date === today ? 'bg-surface-muted' : null,
                  )}
                  data-testid={`calendar-day-${day.date}`}
                >
                  <span className="block font-medium">{Number(day.date.slice(8))}</span>
                  {day.reservations === 0 && day.venueBookings === 0 ? null : (
                    <>
                      {/* A phone's cell holds a number; the link's name says the rest. */}
                      <span
                        className="block text-xs text-foreground-muted md:hidden"
                        aria-hidden="true"
                      >
                        {day.reservations + day.venueBookings}
                      </span>
                      <span
                        className="hidden text-xs text-foreground-muted md:block"
                        aria-hidden="true"
                      >
                        {t('calendar.cell', { bookings: day.reservations, covers: day.covers })}
                        {day.venueBookings === 0
                          ? null
                          : ` · ${t('calendar.events', { count: day.venueBookings })}`}
                      </span>
                    </>
                  )}
                </Link>
              </li>
            ))}
          </ol>
        )}
      </Panel>

      <Panel
        title={t('report.title', { day: dayLabel(date) })}
        description={t('report.hint')}
        actions={
          <Link
            href={`${reservationTabPath(businessId, '')}?date=${date}` as Route}
            className="text-sm text-link underline underline-offset-2"
            data-testid="report-open-book"
          >
            {t('report.openBook')}
          </Link>
        }
      >
        {report.ok ? <ReportBody report={report.data} /> : <ReadNotice reason={report.reason} />}
      </Panel>
    </>
  );
}

async function ReportBody({
  report,
}: {
  readonly report: DailyReport;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('reservations');
  const minutes = (value: number | null): string =>
    value === null ? '—' : t('report.minutes', { count: value });
  const nothing =
    report.reservations.booked === 0 &&
    report.waitlist.joined === 0 &&
    report.seatings.count === 0 &&
    report.toGo.orders === 0 &&
    report.texts.sent + report.texts.received === 0;

  if (nothing) return <EmptyNotice>{t('report.empty')}</EmptyNotice>;

  const rows: { key: string; label: string; value: string; detail: string | null }[] = [
    {
      key: 'booked',
      label: t('report.booked'),
      value: t('report.bookedValue', {
        count: report.reservations.booked,
        covers: report.reservations.covers,
      }),
      detail: tally(report.reservations.byStatus, (key) => t(`statuses.${key}`)),
    },
    {
      key: 'line',
      label: t('report.line'),
      value: String(report.waitlist.joined),
      detail: tally(report.waitlist.byStatus, (key) => t(`waitlist.statuses.${key}`)),
    },
    {
      key: 'quoted',
      label: t('report.quoted'),
      value: minutes(report.waitlist.averageQuotedMinutes),
      detail: report.waitlist.averageQuotedMinutes === null ? t('report.noQuotes') : null,
    },
    {
      key: 'waited',
      label: t('report.waited'),
      value: minutes(report.waitlist.averageWaitedMinutes),
      detail: report.waitlist.averageWaitedMinutes === null ? t('report.noneSeatedFromLine') : null,
    },
    {
      key: 'seatings',
      label: t('report.seatings'),
      value: t('report.bookedValue', {
        count: report.seatings.count,
        covers: report.seatings.covers,
      }),
      detail: tally(report.seatings.byKind, (key) => t(`floor.partyKinds.${key}`)),
    },
    {
      key: 'turn',
      label: t('report.turn'),
      value: minutes(report.seatings.averageTurnMinutes),
      detail: report.seatings.averageTurnMinutes === null ? t('report.noneCleared') : null,
    },
    {
      key: 'toGo',
      label: t('report.toGo'),
      value: String(report.toGo.orders),
      detail: tally(report.toGo.byStatus, (key) => t(`toGo.statuses.${key}`)),
    },
    {
      key: 'texts',
      label: t('report.texts'),
      value: t('report.textsValue', { sent: report.texts.sent, received: report.texts.received }),
      detail: null,
    },
  ];

  return (
    <div className="space-y-4">
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2" data-testid="daily-report">
        {rows.map((row) => (
          <div key={row.key}>
            <dt className="text-sm text-foreground-muted">{row.label}</dt>
            <dd className="font-medium" data-testid={`report-${row.key}`}>
              {row.value}
            </dd>
            {row.detail === null ? null : (
              <dd className="text-xs text-foreground-muted">{row.detail}</dd>
            )}
          </div>
        ))}
      </dl>
      {report.seatings.bySection.length === 0 ? null : (
        <div>
          <h3 className="type-label mb-1">{t('report.bySection')}</h3>
          <ul className="space-y-1 text-sm">
            {report.seatings.bySection.map((section) => (
              <li key={section.sectionId ?? 'none'}>
                {section.name ?? t('floor.noSection')}:{' '}
                {t('report.bookedValue', { count: section.seatings, covers: section.covers })}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
