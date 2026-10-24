/**
 * My reservations (`RST-1`; P81b · TASK-081b).
 *
 * Every booking this account holds, latest first — the page the confirmation
 * email's "see your booking" and the app's own navigation both land on.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { getFormatter, getTranslations } from 'next-intl/server';
import { redirect } from 'next/navigation';

import { reservationPath } from '@/lib/reservation-view';
import { isRefused, myReservations, myWaitlistParties } from '@/lib/server/restaurant';
import { hasSessionCookie } from '@/lib/server/session';
import { waitlistPartyPath } from '@jeiger/contracts';
import { glassPanel } from '@/lib/glass';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reservations');
  return { title: t('mine.title'), robots: { index: false, follow: false } };
}

export default async function MyReservationsPage(): Promise<React.JSX.Element> {
  const [t, format, signedIn] = await Promise.all([
    getTranslations('reservations'),
    getFormatter(),
    hasSessionCookie(),
  ]);

  if (!signedIn) redirect(`/login?next=${encodeURIComponent('/reservations')}`);

  const [bookings, parties] = await Promise.all([myReservations(), myWaitlistParties()]);

  return (
    <section className="space-y-6">
      <header className="space-y-1">
        <h1 className="type-h2">{t('mine.title')}</h1>
        <p className="text-sm text-foreground-muted">{t('mine.subtitle')}</p>
      </header>

      <section className="space-y-3">
        <h2 className="type-h3">{t('mine.bookings')}</h2>
        {bookings === null || isRefused(bookings) || bookings.items.length === 0 ? (
          <p className={glassPanel('text-sm p-4')} data-testid="no-reservations">
            {t('mine.noBookings')}
          </p>
        ) : (
          <ul className={glassPanel('divide-y divide-border px-4')}>
            {bookings.items.map((booking) => (
              <li key={booking.id} className="py-3">
                <Link
                  href={reservationPath(booking.id) as Route}
                  className="block space-y-1"
                  data-testid="my-reservation"
                  data-status={booking.status}
                >
                  <span className="block font-medium">
                    {booking.businessName ?? t('mine.unnamedVenue')}
                  </span>
                  <span className="block text-sm text-foreground-muted">
                    {/*
                      The reader's own zone here, not the restaurant's: this is
                      a list of things in somebody's diary, and the booking's
                      own page is where the venue's clock is what matters.
                    */}
                    {format.dateTime(new Date(booking.startsAt), {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    })}
                    {' · '}
                    {t('mine.people', { count: booking.partySize })}
                    {' · '}
                    {t(`statuses.${booking.status}`)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/*
        The lines this account is standing in, beside the bookings, because
        from a guest's point of view they are the same question: "am I expected
        somewhere this evening?"
      */}
      <section className="space-y-3">
        <h2 className="type-h3">{t('mine.lines')}</h2>
        {parties === null || isRefused(parties) || parties.length === 0 ? (
          <p className={glassPanel('text-sm p-4')} data-testid="no-waitlist">
            {t('mine.noLines')}
          </p>
        ) : (
          <ul className={glassPanel('divide-y divide-border px-4')}>
            {parties.map((party) => (
              <li key={party.id} className="py-3">
                <Link
                  href={waitlistPartyPath(party.id) as Route}
                  className="block space-y-1"
                  data-testid="my-waitlist-party"
                  data-status={party.status}
                >
                  <span className="block font-medium">
                    {party.businessName ?? t('mine.unnamedVenue')}
                  </span>
                  <span className="block text-sm text-foreground-muted">
                    {party.position === null
                      ? t(`waitlist.statuses.${party.status}`)
                      : `${t('waitlist.position')} ${String(party.position)}`}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </section>
  );
}
