/**
 * One booking (`RST-1`; P81b · TASK-081b).
 *
 * The path is `/reservations/:id` because that is what
 * `RestaurantAnnouncer.reservationUrl` already links every reservation email
 * and reminder to, and what the seeded `/reservations/{{reservationId}}` deep
 * link opens on the phone. `reservationPath` in `@jeiger/contracts` is where
 * all three read it from, so none of them can move alone.
 *
 * ## Times are the **restaurant's**
 *
 * A booking is a wall clock at a place. Formatting it in the reader's zone
 * would tell somebody in another country that their table is at four in the
 * afternoon, which is true and useless.
 *
 * ## `?booked=1`
 *
 * Set by the confirmation's own `redirect()`. Checked against the literal and
 * never rendered — the P53 rule about query values on a page somebody lands on
 * from an action.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { cancellationCharge } from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
import { MyReservationActions } from '@/components/reservations/my-reservation';
import { csrfToken } from '@/lib/server/csrf';
import { isRefused, myReservation } from '@/lib/server/restaurant';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reservations');
  return { title: t('one.title'), robots: { index: false, follow: false } };
}

export default async function ReservationPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ reservationId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ reservationId }, query, t, format] = await Promise.all([
    params,
    searchParams,
    getTranslations('reservations'),
    getFormatter(),
  ]);

  const booking = await myReservation(reservationId);
  // Another account's booking is the same 404 as one that is not there.
  if (booking === null) notFound();

  if (isRefused(booking)) {
    return (
      <section className="space-y-2">
        <h1 className="type-h2">{t('one.title')}</h1>
        <p className="text-sm" data-testid="reservation-refused">
          {booking.message}
        </p>
      </section>
    );
  }

  const justBooked = query['booked'] === '1';
  const csrf = await csrfToken();
  const now = new Date();

  /*
   * Whether cancelling *now* would fall outside the free window, asked with
   * the same contracts function the API uses and against the policy **fixed on
   * this row at confirmation** — not the restaurant's current one, which it
   * may have changed since.
   */
  const charge = cancellationCharge(
    booking.policy,
    booking.partySize,
    new Date(booking.startsAt),
    now,
  );

  return (
    <section className="space-y-4">
      {justBooked ? (
        <output
          className="block rounded-md border border-success bg-success-soft px-3 py-2 text-sm"
          data-testid="just-booked"
        >
          {t('one.justBooked')}
        </output>
      ) : null}

      <header className="space-y-1">
        <h1 className="type-h2">{booking.businessName ?? t('mine.unnamedVenue')}</h1>
        <p className="text-sm" data-testid="reservation-when">
          {format.dateTime(new Date(booking.startsAt), {
            dateStyle: 'full',
            timeStyle: 'short',
          })}
        </p>
      </header>

      <dl className={glassPanel('grid gap-2 p-5 text-sm sm:grid-cols-2')}>
        <Row label={t('one.party')} value={t('mine.people', { count: booking.partySize })} />
        <Row label={t('one.status')} value={t(`statuses.${booking.status}`)} />
        <Row label={t('one.code')} value={booking.code} testId="reservation-code" />
        {booking.areaName === null ? null : <Row label={t('one.area')} value={booking.areaName} />}
        {booking.specialRequests === null ? null : (
          <Row label={t('one.requests')} value={booking.specialRequests} />
        )}
        {/*
          A card the restaurant's policy asked for. Held, never charged — and
          `cardHeld` is the only thing about it this app has ever seen.
        */}
        {booking.cardHeld ? <Row label={t('one.card')} value={t('one.cardHeld')} /> : null}
      </dl>

      {booking.feeDueMinor > 0 && booking.feeCurrency !== null ? (
        <p className="text-sm" data-testid="reservation-fee">
          {t('one.feeRecorded', {
            amount: format.number(booking.feeDueMinor / 100, {
              style: 'currency',
              currency: booking.feeCurrency,
            }),
          })}
        </p>
      ) : null}

      <MyReservationActions
        booking={booking}
        csrf={csrf}
        lateCancel={charge.late}
        copy={{
          change: t('one.change'),
          changing: t('one.changing'),
          changeOpen: t('one.changeOpen'),
          changeCancel: t('one.changeCancel'),
          partySize: t('waitlist.partySize'),
          requests: t('one.requests'),
          cancel: t('one.cancel'),
          cancelling: t('one.cancelling'),
          cancelWarnFree: t('one.cancelWarnFree'),
          cancelWarnFee: t('one.cancelWarnFee'),
          settled: t('one.settled'),
        }}
      />
    </section>
  );
}

function Row({
  label,
  value,
  testId,
}: {
  readonly label: string;
  readonly value: string;
  readonly testId?: string;
}): React.JSX.Element {
  return (
    <div>
      <dt className="text-foreground-muted">{label}</dt>
      <dd data-testid={testId}>{value}</dd>
    </div>
  );
}
