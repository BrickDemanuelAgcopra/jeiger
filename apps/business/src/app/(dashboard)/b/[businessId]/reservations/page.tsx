/**
 * The book (P81b · `RST-1`; feature map §22 row 1).
 *
 * One day at a time, in the venue's own zone, because that is the unit a
 * restaurant works in: a shift reads today's book, and "this week's bookings"
 * is not a thing anybody stands at a host stand holding.
 *
 * ## One read for the day, and the day decides the window
 *
 * `GET …/reservations` filters overlap-shaped — bookings that **end after**
 * the window opens and **start before** it closes — so asking for one local
 * day returns every service touching it, including last night's late table
 * that is still seated. The page then lays each booking on the day it
 * *starts*, so that table stays on the evening it belongs to.
 *
 * ## `now` is the server's, and it decides what the shift is offered
 *
 * Whether "No-show" may be pressed yet is `noShowAllowed` over the booking's
 * start, the grace from `reservation.no_show_grace_minutes` and the current
 * instant. That instant is rendered here and passed down, never taken from the
 * tablet — a host stand with a wrong clock would otherwise offer no-shows an
 * hour early. The API re-checks under the row's lock regardless.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { HostBookingForm } from '@/components/reservations/host-booking-form';
import { ReservationActions } from '@/components/reservations/reservation-actions';
import { ReservationCard } from '@/components/reservations/reservation-card';
import { ReservationTabs } from '@/components/reservations/reservation-tabs';
import { can } from '@/lib/membership';
import { bookingsOnDay, dateFromParam, shiftDay, windowOfDay } from '@/lib/reservation-day';
import { ReservationFeePanel } from '@/components/reservations/fee-panel';
import { FEE_DONE_PARAM, FEE_PARAM } from '@/lib/reservation-fee-form';
import { reservationTabPath } from '@/lib/reservation-nav';
import { businessDetail } from '@/lib/server/business';
import { membership } from '@/lib/server/memberships';
import {
  reservationAreas,
  reservationRules,
  reservationSettings,
  reservations,
} from '@/lib/server/restaurant';

const MANAGE = 'permission.reservation.manage';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

/** The API's own default when no config row is readable. Only ever a fallback. */
const FALLBACK_GRACE_MINUTES = 15;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reservations');
  return { title: t('title') };
}

export default async function ReservationsBookPage({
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

  const feeParam = query[FEE_PARAM];
  const feeFor = typeof feeParam === 'string' && UUID.test(feeParam) ? feeParam : undefined;

  const detail = await businessDetail(businessId);
  const timezone = detail.ok ? detail.data.timezone : null;
  const zone = timezone ?? 'UTC';

  const now = new Date();
  const date = dateFromParam(
    typeof query['date'] === 'string' ? query['date'] : undefined,
    zone,
    now,
  );
  const shown = windowOfDay(date, zone);

  const [page, settings, areas, rules] = await Promise.all([
    reservations(businessId, shown),
    reservationSettings(businessId),
    reservationAreas(businessId),
    reservationRules(businessId),
  ]);

  const items = page.ok ? page.data.items : [];
  const onDay = bookingsOnDay(items, date, zone);
  const graceMinutes = rules.ok ? rules.data.noShowGraceMinutes : FALLBACK_GRACE_MINUTES;
  const nowIso = now.toISOString();

  const actionCopy = {
    arrive: t('actions.arrive'),
    seat: t('actions.seat'),
    complete: t('actions.complete'),
    no_show: t('actions.no_show'),
    cancel: t('actions.cancel'),
    settled: t('actions.settled'),
    saved: t('actions.saved'),
  };

  const dayLabel = format.dateTime(new Date(shown.from), {
    timeZone: zone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <ReservationTabs businessId={businessId} active="" />

      {/*
        TASK-330 · `RST-8`. A booking's fee is a state of the book (`?fee=`),
        reached from the booking's own card, never a tab of the section.
      */}
      {feeFor === undefined ? null : (
        <ReservationFeePanel
          businessId={businessId}
          reservationId={feeFor}
          done={query[FEE_DONE_PARAM]}
        />
      )}

      {/*
        A restaurant that has never saved settings takes nothing, and one with
        no seating area cannot be accepting at all (P81a's own self-review
        found it answering `full` to every slot instead). Both are ordinary
        states, so they are a sentence pointing at the page that fixes them
        rather than an empty book.
      */}
      {settings.ok && !settings.data.accepting ? (
        <Panel title={t('notAccepting')}>
          <p className="text-sm">
            {t('notAcceptingBody')}{' '}
            <Link
              href={reservationTabPath(businessId, 'settings') as Route}
              className="text-link underline underline-offset-2"
              data-testid="book-open-settings"
            >
              {t('tabs.settings')}
            </Link>
          </p>
        </Panel>
      ) : null}

      <Panel
        title={t('book', { day: dayLabel })}
        description={t('bookHint')}
        actions={
          <nav aria-label={t('changeDay')} className="flex flex-wrap gap-2 text-sm">
            <Link
              href={`${reservationTabPath(businessId, '')}?date=${shiftDay(date, -1)}` as Route}
              className="text-link underline underline-offset-2"
              data-testid="book-previous-day"
            >
              {t('previousDay')}
            </Link>
            <Link
              href={reservationTabPath(businessId, '') as Route}
              className="text-link underline underline-offset-2"
              data-testid="book-today"
            >
              {t('today')}
            </Link>
            <Link
              href={`${reservationTabPath(businessId, '')}?date=${shiftDay(date, 1)}` as Route}
              className="text-link underline underline-offset-2"
              data-testid="book-next-day"
            >
              {t('nextDay')}
            </Link>
          </nav>
        }
      >
        {!page.ok ? (
          <ReadNotice reason={page.reason} />
        ) : onDay.length === 0 ? (
          <EmptyNotice>{t('bookEmpty')}</EmptyNotice>
        ) : (
          <ul className="divide-y divide-border">
            {onDay.map((booking) => (
              <li key={booking.id} className="space-y-3 py-4 first:pt-0 last:pb-0">
                <ReservationCard booking={booking} timezone={timezone} />
                <ReservationActions
                  booking={booking}
                  businessId={businessId}
                  csrfField={<CsrfField />}
                  graceMinutes={graceMinutes}
                  nowIso={nowIso}
                  copy={actionCopy}
                />
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel title={t('takeBooking')} description={t('takeBookingHint')}>
        {timezone === null ? (
          // Without the listing's zone there is no wall clock to write a
          // booking against, and the API refuses `no_timezone` anyway. Saying
          // so beats a form that cannot succeed.
          <EmptyNotice>{t('noTimezone')}</EmptyNotice>
        ) : (
          <HostBookingForm
            businessId={businessId}
            timezone={timezone}
            defaultDate={date}
            areas={areas.ok ? areas.data : []}
            csrfField={<CsrfField />}
            copy={{
              date: t('fields.date'),
              time: t('fields.time'),
              partySize: t('fields.partySize'),
              area: t('fields.area'),
              anyArea: t('fields.anyArea'),
              guarantee: t('fields.guarantee'),
              guaranteeHint: t('fields.guaranteeHint'),
              guestName: t('fields.guestName'),
              phone: t('fields.phone'),
              email: t('fields.email'),
              requests: t('fields.requests'),
              take: t('actions.take'),
              taken: t('actions.taken'),
            }}
          />
        )}
      </Panel>
    </>
  );
}
