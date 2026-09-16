/**
 * The bookings calendar — one week of a venue's event bookings (`RST-4`; P54).
 *
 * ## A week, in the venue's zone, addressed by URL
 *
 * `?week=YYYY-MM-DD` is the Monday shown, so a week is a link a colleague can
 * be sent and the browser's back button steps through the weeks somebody
 * actually looked at. Prev and next are anchors, not buttons: navigation is a
 * GET, and a calendar that needed JavaScript to move a week would be a calendar
 * that does not move for somebody on a bad connection.
 *
 * The dates are the venue's local dates (`lib/booking-calendar.ts`), because
 * which day a table is booked on is decided by the clock on the building's wall
 * rather than by where the reader happens to be.
 *
 * ## Seven columns that scroll, not seven columns that squeeze
 *
 * A week of cards cannot be read at 320px, and a grid that shrinks to fit turns
 * into seven unreadable slivers. So the grid keeps a minimum column width and
 * scrolls **inside its own container** — the page body never scrolls
 * horizontally, which is the rule this dashboard holds everywhere.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { getFormatter, getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';
import type { VenueBooking } from '@jeiger/contracts';

import type { BookingWeek } from '@/lib/booking-calendar';
import { businessPath } from '@/lib/routes';

export async function BookingsCalendar({
  businessId,
  week,
  timezone,
}: {
  readonly businessId: string;
  readonly week: BookingWeek<VenueBooking>;
  readonly timezone: string | null;
}): Promise<React.JSX.Element> {
  const [t, format] = await Promise.all([getTranslations('bookings'), getFormatter()]);
  const zone = timezone ?? 'UTC';

  const weekPath = (monday: string): Route =>
    `${businessPath(businessId, 'bookings')}?week=${monday}` as Route;

  const dayLabel = (date: string): string =>
    format.dateTime(new Date(`${date}T12:00:00Z`), {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      timeZone: 'UTC',
    });

  const startTime = (iso: string): string =>
    format.dateTime(new Date(iso), { hour: '2-digit', minute: '2-digit', timeZone: zone });

  return (
    <div className="space-y-4">
      <nav className="flex items-center justify-between gap-3" aria-label={t('calendarNav')}>
        <Link
          href={weekPath(week.previousWeek)}
          className="rounded-md border border-border px-3 py-1.5 text-sm hover:bg-surface-muted"
          data-testid="week-previous"
        >
          {t('previousWeek')}
        </Link>
        <p className="type-label" data-testid="week-label">
          {t('weekOf', { start: dayLabel(week.start), end: dayLabel(week.end) })}
          {week.isCurrentWeek ? <span className="ml-2 text-xs">{t('thisWeek')}</span> : null}
        </p>
        <Link
          href={weekPath(week.nextWeek)}
          className="rounded-md border border-border px-3 py-1.5 text-sm hover:bg-surface-muted"
          data-testid="week-next"
        >
          {t('nextWeek')}
        </Link>
      </nav>

      {/* The grid scrolls; the page does not. */}
      <div className="overflow-x-auto">
        <ul className="grid min-w-[56rem] grid-cols-7 gap-2" data-testid="bookings-calendar">
          {week.days.map((day) => (
            <li
              key={day.date}
              data-testid="calendar-day"
              data-date={day.date}
              className={`min-h-32 rounded-md border p-2 ${
                day.isToday ? 'border-accent bg-surface-muted' : 'border-border'
              }`}
            >
              <p className="type-label mb-2">
                {dayLabel(day.date)}
                {day.isToday ? <span className="sr-only"> {t('today')}</span> : null}
              </p>

              {day.bookings.length === 0 ? (
                <p className="text-xs text-foreground-muted">{t('dayEmpty')}</p>
              ) : (
                <ul className="space-y-1.5">
                  {day.bookings.map((booking) => (
                    <li key={booking.id}>
                      <Link
                        href={
                          businessPath(businessId, `bookings/${booking.id}`) as Route
                        }
                        data-testid="calendar-booking"
                        data-status={booking.status}
                        className="block rounded border border-border bg-surface p-1.5 text-xs hover:bg-surface-muted"
                      >
                        <span className="block font-medium">{startTime(booking.slotStart)}</span>
                        <span className="block truncate">
                          {booking.eventTitle ?? t('untitledEvent')}
                        </span>
                        <span className="mt-1 flex items-center gap-1.5">
                          <Badge size="sm">{t(`statuses.${booking.status}`)}</Badge>
                          <span className="text-foreground-muted">
                            {t('people', { count: booking.partySize })}
                          </span>
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
