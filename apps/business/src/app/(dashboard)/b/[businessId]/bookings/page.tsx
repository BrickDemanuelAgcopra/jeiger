/**
 * Bookings — venue event requests and the week they fall in (`RST-4`, feature
 * map §22's last row; P54).
 *
 * ## `permission.reservation.manage`, and it is not the inbox permission
 *
 * Every route this page reads carries the reservation permission, because
 * `RST-4` is a Restaurant Suite booking: a Restaurant Host runs the booking
 * book and is deliberately not on the Venue request threads (PRD §12 q231). The
 * thread lives under Inbox, gated on `permission.inbox.manage`, and the same
 * card is drawn there. Two entry points, one record, each named after the
 * permission its own API routes ask for.
 *
 * ## Two reads over one window, and the queue is a filter of the page
 *
 * The calendar's week decides the window; the queue is the rows in that window
 * still waiting on the venue (`venueBookingAwaitsVenue`: a request, or a time it
 * proposed). An accepted booking or an instant hold is on the calendars only. The alternative — a second unbounded read for
 * "everything outstanding" — was rejected because the two lists would then
 * disagree about the same booking while a decision was in flight, and because
 * `occupancyOf` needs one page to count over.
 *
 * The consequence is stated on screen: the queue is *this week's* outstanding
 * requests, not every outstanding request. A venue stepping to another week
 * sees that week's.
 *
 * ## One `businessDetail` read, for the zone and the capacity
 *
 * Both come off the listing the venue already owns, so there is no third route:
 * `timezone` decides which day a slot lands on and `venueCapacity` is what the
 * capacity view counts against.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import type { Route } from 'next';
import { getTranslations } from 'next-intl/server';
import { venueBookingAwaitsVenue, type VenueBooking } from '@jeiger/contracts';

import { BookingCard } from '@/components/bookings/booking-card';
import { BookingsCalendar } from '@/components/bookings/bookings-calendar';
import { RoutingPanel } from '@/components/bookings/routing-panel';
import { UnitCalendar } from '@/components/bookings/unit-calendar';
import { VenueRainCheckClosureForm } from '@/components/bookings/venue-rain-checks';
import { CsrfField } from '@/components/csrf-field';
import { BookingLookup } from '@/components/bookings/booking-lookup';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { layOutWeek, weekFromParam, windowOfWeek } from '@/lib/booking-calendar';
import { can } from '@/lib/membership';
import { businessPath } from '@/lib/routes';
import { businessDetail } from '@/lib/server/business';
import { myFlagsOf } from '@/lib/server/flags';
import { membership } from '@/lib/server/memberships';
import { venueBookings, venueCalendar, venueRouting } from '@/lib/server/venue-bookings';

const DECIDE = 'permission.reservation.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('bookings');
  return { title: t('title') };
}

export default async function BookingsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query, t] = await Promise.all([
    params,
    searchParams,
    getTranslations('bookings'),
  ]);

  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, DECIDE)) return <PermissionRequired permission={DECIDE} />;

  const detail = await businessDetail(businessId);
  const timezone = detail.ok ? detail.data.timezone : null;
  const capacity = detail.ok ? (detail.data.venueCapacity ?? null) : null;
  const zone = timezone ?? 'UTC';

  const weekStart = weekFromParam(
    typeof query['week'] === 'string' ? query['week'] : undefined,
    zone,
    new Date(),
  );
  // Not `window`: shadowing the DOM global in a file React also renders on the
  // client would be a name that means two things.
  const shown = windowOfWeek(weekStart, zone);

  const [page, routing, flags] = await Promise.all([
    venueBookings(businessId, shown),
    venueRouting(businessId),
    myFlagsOf(['venue_units', 'venue_rain_checks']),
  ]);
  // TASK-241a: the same week split by court, while `venue_units` is on.
  const byUnit = flags.venue_units ? await venueCalendar(businessId, shown) : undefined;

  const items: readonly VenueBooking[] = page.ok ? page.data.items : [];
  // Only what the venue can still answer: an accepted booking or a hold is on
  // the calendars below, not in "Needs an answer" (prod walk, 2026-11-23).
  const waiting = items.filter((booking) => venueBookingAwaitsVenue(booking.status));
  const week = layOutWeek(items, { weekStart, timezone: zone, now: new Date() });

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />

      {/* TASK-247c (q1417): tournaments' requests have their own list — their wire names no event. */}
      <p className="text-sm">
        <Link
          href={businessPath(businessId, 'bookings/tournaments') as Route}
          className="text-link underline underline-offset-2"
          data-testid="tournament-holds-link"
        >
          {t('tournaments.link')}
        </Link>
      </p>

      <BookingLookup businessId={businessId} csrfField={<CsrfField />} />

      <Panel title={t('queue', { count: waiting.length })} description={t('queueHint')}>
        {!page.ok ? (
          <ReadNotice reason={page.reason} />
        ) : waiting.length === 0 ? (
          <EmptyNotice>{t('queueEmpty')}</EmptyNotice>
        ) : (
          <ul className="divide-y divide-border">
            {waiting.map((booking) => (
              <li key={booking.id} className="space-y-3 py-4 first:pt-0 last:pb-0">
                <BookingCard
                  booking={booking}
                  pageBookings={items}
                  capacity={capacity}
                  timezone={timezone}
                />
                <Link
                  href={businessPath(businessId, `bookings/${booking.id}`) as Route}
                  className="inline-block text-sm text-link underline underline-offset-2"
                  data-testid="booking-open"
                >
                  {t('open')}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel title={t('calendar')} description={t('calendarHint')}>
        {page.ok ? (
          <BookingsCalendar businessId={businessId} week={week} timezone={timezone} />
        ) : (
          <ReadNotice reason={page.reason} />
        )}
      </Panel>

      {byUnit === undefined ? null : (
        <Panel title={t('units.title')} description={t('units.subtitle')}>
          {byUnit.ok ? (
            <UnitCalendar
              businessId={businessId}
              calendar={byUnit.data}
              weekStart={weekStart}
              timezone={timezone}
            />
          ) : (
            <ReadNotice reason={byUnit.reason} />
          )}
        </Panel>
      )}

      {/* TASK-243f: a closure gives every booking it reached a rain check. */}
      {flags.venue_rain_checks && timezone !== null ? (
        <Panel title={t('rainChecks.closureTitle')} description={t('rainChecks.closureSubtitle')}>
          <VenueRainCheckClosureForm
            businessId={businessId}
            timezone={timezone}
            csrfField={<CsrfField />}
          />
        </Panel>
      ) : null}

      <Panel title={t('routing.title')} description={t('routing.subtitle')}>
        {routing.ok ? (
          <RoutingPanel routing={routing.data} />
        ) : (
          <ReadNotice reason={routing.reason} />
        )}
      </Panel>
    </>
  );
}
