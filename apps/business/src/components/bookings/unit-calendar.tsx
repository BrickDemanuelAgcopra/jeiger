/**
 * The per-court calendar — TASK-241a (`RST-5`, PRD §12 q1348, ADR-180).
 *
 * One row per active unit (court, table, room), one column per day of the week
 * shown, each cell the bookings holding that unit that day. It is the week
 * `BookingsCalendar` draws, split by unit: the same `layOutWeek` places each
 * unit's bookings in the venue's zone, so a slot lands on the day the building's
 * clock says. Units on a shared space are labelled with the space, so a manager
 * can see why booking "Half court A" took pickleball 1 and 2 away.
 *
 * A booking accepted before units existed holds none and is drawn only in the
 * week calendar above; the sentence under the grid says so.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { getFormatter, getTranslations } from 'next-intl/server';
import type { VenueCalendar, VenueCalendarEntry } from '@jeiger/contracts';

import { layOutWeek } from '@/lib/booking-calendar';
import { businessPath } from '@/lib/routes';

type Placeable = VenueCalendarEntry & {
  readonly id: string;
  /** Set on a booking drawn on a unit it does not hold but blocks (a shared cell). */
  readonly blockedBy?: string;
};

/** Booking statuses that take their cells away from the other units. */
const BLOCKING = new Set(['held', 'accepted']);

export async function UnitCalendar({
  businessId,
  calendar,
  weekStart,
  timezone,
}: {
  readonly businessId: string;
  readonly calendar: VenueCalendar;
  readonly weekStart: string;
  readonly timezone: string | null;
}): Promise<React.JSX.Element> {
  const [t, format] = await Promise.all([getTranslations('bookings.units'), getFormatter()]);
  const zone = timezone ?? 'UTC';
  const now = new Date();
  const active = calendar.layout.units.filter((unit) => unit.status === 'active');
  const spaces = new Map(calendar.layout.spaces.map((space) => [space.id, space]));

  if (active.length === 0) {
    return <p className="text-sm text-foreground-muted">{t('none')}</p>;
  }

  const entries: Placeable[] = calendar.entries.map((entry) => ({ ...entry, id: entry.bookingId }));
  const unitsById = new Map(calendar.layout.units.map((unit) => [unit.id, unit]));
  /*
   * A booking on one unit of a shared space also blocks every unit sharing a
   * cell with it (half court A takes pickleball 1 and 2). Drawn on those rows
   * too, marked, so the manager sees why they cannot be booked (prod walk,
   * 2026-11-22: the rows stayed empty).
   */
  const blockerOf = (row: (typeof active)[number], entry: Placeable): string | undefined => {
    if (!BLOCKING.has(entry.status)) return undefined;
    for (const heldId of entry.unitIds) {
      const held = unitsById.get(heldId);
      if (held === undefined || held.spaceId !== row.spaceId) continue;
      if (held.cells.some((cell) => row.cells.includes(cell))) return held.label;
    }
    return undefined;
  };
  const rows = active.map((unit) => ({
    unit,
    week: layOutWeek(
      entries.flatMap((entry): Placeable[] => {
        if (entry.unitIds.includes(unit.id)) return [entry];
        const blockedBy = blockerOf(unit, entry);
        return blockedBy === undefined ? [] : [{ ...entry, blockedBy }];
      }),
      { weekStart, timezone: zone, now },
    ),
  }));
  const unassigned = entries.filter(
    (entry) => entry.status === 'accepted' && entry.unitIds.length === 0,
  ).length;

  const dayLabel = (date: string): string =>
    format.dateTime(new Date(`${date}T12:00:00Z`), {
      weekday: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    });
  const time = (iso: string): string =>
    format.dateTime(new Date(iso), { hour: '2-digit', minute: '2-digit', timeZone: zone });

  return (
    <div className="space-y-3">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[56rem] border-collapse text-xs" data-testid="unit-calendar">
          <caption className="sr-only">{t('caption')}</caption>
          <thead>
            <tr>
              <th scope="col" className="p-2 text-left type-label">
                {t('unit')}
              </th>
              {rows[0]?.week.days.map((day) => (
                <th key={day.date} scope="col" className="p-2 text-left type-label">
                  {dayLabel(day.date)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ unit, week }) => {
              const space = spaces.get(unit.spaceId);
              const shared = space !== undefined && space.cells > 1;
              return (
                <tr key={unit.id} className="border-t border-border" data-testid="unit-row">
                  <th scope="row" className="p-2 text-left align-top font-medium">
                    {unit.label}
                    {shared ? (
                      <span className="block font-normal text-foreground-muted">
                        {t('onSpace', { space: space.name })}
                      </span>
                    ) : null}
                  </th>
                  {week.days.map((day) => (
                    <td key={day.date} className="p-1 align-top">
                      <ul className="space-y-1">
                        {day.bookings.map((booking) => (
                          <li key={booking.id}>
                            <Link
                              href={businessPath(businessId, `bookings/${booking.id}`) as Route}
                              className="block rounded border border-border bg-surface p-1 hover:bg-surface-muted"
                              data-testid="unit-booking"
                              data-status={booking.status}
                            >
                              <span className="block font-medium">
                                {time(booking.slotStart)}–{time(booking.slotEnd)}
                              </span>
                              <span className="block truncate">
                                {booking.eventTitle ?? t('untitled')}
                              </span>
                              {booking.blockedBy === undefined ? null : (
                                <span
                                  className="block text-foreground-muted"
                                  data-testid="unit-blocked"
                                >
                                  {t('blockedBy', { unit: booking.blockedBy })}
                                </span>
                              )}
                            </Link>
                          </li>
                        ))}
                      </ul>
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {unassigned > 0 ? (
        <p className="text-xs text-foreground-muted">{t('unassigned', { count: unassigned })}</p>
      ) : null}
    </div>
  );
}
