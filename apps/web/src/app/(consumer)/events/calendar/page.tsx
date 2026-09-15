/**
 * `/events/calendar` — the personal calendar as a month (P52 · `EVT-9`,
 * feature map §11 "personal calendar, .ics, Google Calendar").
 *
 * Attending and hosting, merged and placed on the day each event starts **in
 * its own zone** (`eventsByDay`). The month is a URL (`?month=YYYY-MM`), so
 * the grid is server-rendered and the back button works. Below it, the two
 * ways to see the same events elsewhere: a private subscription URL and the
 * Google Calendar sync, both P49's.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';

import { CalendarFeedControls, GoogleCalendarConnect } from '@/components/events/calendar-controls';
import { Section } from '@/components/events/event-fields';
import {
  eventHref,
  eventsByDay,
  monthGrid,
  monthKey,
  parseMonth,
  shiftMonth,
} from '@/lib/event-form';
import { csrfToken } from '@/lib/server/csrf';
import { calendarFeedStatus, integrations, myEvents } from '@/lib/server/events';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('events.calendar');
  return { title: t('heading'), robots: { index: false, follow: false } };
}

/** A Monday-to-Sunday week: 5 January 1970 was a Monday. */
const WEEKDAY_DATES = [5, 6, 7, 8, 9, 10, 11].map(
  (day) => `1970-01-${String(day).padStart(2, '0')}T00:00:00Z`,
);

/** The most one month is expected to hold; `GET /me/events` caps a page at 100. */
const CALENDAR_LIMIT = 100;

export default async function CalendarPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  if (!(await hasSessionCookie()))
    redirect(`/login?next=${encodeURIComponent('/events/calendar')}`);

  const query = await searchParams;
  const monthParam = Array.isArray(query['month']) ? query['month'][0] : query['month'];
  const outcome = Array.isArray(query['integration'])
    ? query['integration'][0]
    : query['integration'];
  const { year, month } = parseMonth(monthParam, new Date());

  const [t, locale, csrf, attending, hosting, feed, connections] = await Promise.all([
    getTranslations('events.calendar'),
    getLocale(),
    csrfToken(),
    myEvents('attending', 0, CALENDAR_LIMIT),
    myEvents('hosting', 0, CALENDAR_LIMIT),
    calendarFeedStatus(),
    integrations(),
  ]);

  const byDay = eventsByDay([...hosting.items, ...attending.items]);
  const weeks = monthGrid(year, month);
  const previous = shiftMonth(year, month, -1);
  const next = shiftMonth(year, month, 1);
  const title = new Intl.DateTimeFormat(locale, {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${monthKey(year, month)}-01T00:00:00Z`));
  const weekdays = WEEKDAY_DATES.map((iso) =>
    new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }).format(new Date(iso)),
  );
  const google = connections.find((connection) => connection.provider === 'google_calendar');

  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="type-h1">{t('heading')}</h1>
        <Link href="/events" className="text-sm underline underline-offset-4">
          {t('myEvents')}
        </Link>
      </div>

      {outcome === 'connected' || outcome === 'failed' ? (
        <output className="block rounded-md border border-border p-3 text-sm">
          {t(`google.outcome.${outcome}`)}
        </output>
      ) : null}

      <nav aria-label={t('monthNav')} className="flex items-center justify-between">
        <Link
          href={`/events/calendar?month=${monthKey(previous.year, previous.month)}`}
          className="text-sm underline underline-offset-4"
        >
          {t('previous')}
        </Link>
        <h2 className="type-h3" aria-live="polite">
          {title}
        </h2>
        <Link
          href={`/events/calendar?month=${monthKey(next.year, next.month)}`}
          className="text-sm underline underline-offset-4"
        >
          {t('next')}
        </Link>
      </nav>

      <div className="overflow-x-auto">
        <table
          className="w-full min-w-[640px] table-fixed border-collapse text-sm"
          data-testid="month-grid"
        >
          <caption className="sr-only">{t('caption', { month: title })}</caption>
          <thead>
            <tr>
              {weekdays.map((day) => (
                <th key={day} scope="col" className="p-2 text-left text-xs text-foreground-muted">
                  {day}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {weeks.map((week) => (
              <tr key={week.find((day) => day !== null) ?? 'empty'}>
                {week.map((day, cell) => (
                  <td
                    key={day ?? `pad-${week.find((other) => other !== null) ?? ''}-${String(cell)}`}
                    className="h-24 border border-border p-1 align-top"
                  >
                    {day === null ? null : (
                      <div className="flex flex-col gap-1">
                        <span className="text-xs text-foreground-muted">
                          {Number(day.slice(8))}
                        </span>
                        {(byDay.get(day) ?? []).map((event) => (
                          <Link
                            key={event.id}
                            href={eventHref(event.id)}
                            className="truncate rounded bg-surface-muted px-1 text-xs underline-offset-2 hover:underline"
                          >
                            {event.title ?? t('untitled')}
                          </Link>
                        ))}
                      </div>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Section id="feed" title={t('feed.heading')} description={t('feed.description')}>
        <CalendarFeedControls csrf={csrf} active={feed?.active === true} />
      </Section>

      <Section id="google" title={t('google.heading')} description={t('google.description')}>
        {google === undefined || !google.available ? (
          <p className="text-sm text-foreground-muted">{t('google.unavailable')}</p>
        ) : google.connected ? (
          <p className="text-sm">
            {google.status === 'error' ? t('google.error') : t('google.connected')}
          </p>
        ) : (
          <GoogleCalendarConnect csrf={csrf} />
        )}
      </Section>
    </div>
  );
}
