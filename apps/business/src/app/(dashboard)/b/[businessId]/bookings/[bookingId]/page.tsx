/**
 * One venue booking, with the three decisions (`RST-4`, PDD §8.5; P54).
 *
 * The page a calendar cell and a notification link both land on. It is the
 * *reservation* side of the record — the conversation with the organizer is the
 * Inbox thread, linked below and only when the viewer may actually open it
 * (`permission.inbox.manage`); a link to a 403 is worse than no link.
 *
 * ## The occupancy page is read around this booking's own slot
 *
 * The capacity view needs every accepted booking overlapping this slot, and the
 * list filter is overlap-shaped — so asking for `[slotStart, slotEnd)` returns
 * exactly those and nothing else. That is a smaller, more precise window than
 * the calendar's week, and it is the right one here: this screen is about one
 * booking.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { venueBookingReference } from '@jeiger/contracts';

import { BookingActions } from '@/components/bookings/booking-actions';
import { BookingCard } from '@/components/bookings/booking-card';
import { CsrfField } from '@/components/csrf-field';
import { VenueExtensionsPanel } from '@/components/bookings/venue-extensions';
import { VenuePaymentProof } from '@/components/bookings/venue-payment-proof';
import { VenueQuotePanel } from '@/components/bookings/venue-quote-form';
import { VenueRainChecksPanel } from '@/components/bookings/venue-rain-checks';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { bookingActionCopy } from '@/lib/booking-copy';
import { can } from '@/lib/membership';
import { businessPath } from '@/lib/routes';
import { businessDetail, venueBookingPayment } from '@/lib/server/business';
import { myFlagsOf } from '@/lib/server/flags';
import { membership } from '@/lib/server/memberships';
import {
  venueBooking,
  venueBookingExtensions,
  venueBookingUnits,
  venueBookings,
  venueQuote,
  venueRainChecks,
} from '@/lib/server/venue-bookings';

const DECIDE = 'permission.reservation.manage';
const INBOX = 'permission.inbox.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('bookings');
  return { title: t('one') };
}

export default async function BookingPage({
  params,
}: {
  readonly params: Promise<{ businessId: string; bookingId: string }>;
}): Promise<React.JSX.Element> {
  const [{ businessId, bookingId }, t] = await Promise.all([params, getTranslations('bookings')]);

  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, DECIDE)) return <PermissionRequired permission={DECIDE} />;

  const [found, detail] = await Promise.all([
    venueBooking(businessId, bookingId),
    businessDetail(businessId),
  ]);
  if (!found.ok && found.reason === 'not_found') notFound();

  const timezone = detail.ok ? detail.data.timezone : null;
  const capacity = detail.ok ? (detail.data.venueCapacity ?? null) : null;

  if (!found.ok) {
    return (
      <>
        <PageHeader title={t('one')} />
        <Panel title={t('one')}>
          <ReadNotice reason={found.reason} />
        </Panel>
      </>
    );
  }

  const booking = found.data;
  // Everything overlapping this slot, which is what the capacity view counts.
  const overlapping = await venueBookings(businessId, {
    from: booking.slotStart,
    to: booking.slotEnd,
  });
  const page = overlapping.ok ? overlapping.data.items : [booking];
  // TASK-243e: an outing or a party is answered with a quote.
  const flags = await myFlagsOf([
    'venue_quotes',
    'venue_rain_checks',
    'venue_session_extensions',
    'venue_manual_payment',
  ]);
  // TASK-282 (`EVT-26`): the organizer's QR payment and its proof, to confirm.
  const payment = flags.venue_manual_payment
    ? await venueBookingPayment(businessId, booking.id)
    : undefined;
  const quote = flags.venue_quotes ? await venueQuote(businessId, booking.id) : undefined;
  // TASK-243f: rain checks and lost time, issued for this booking or spent on it.
  const rainChecks = flags.venue_rain_checks
    ? await venueRainChecks(businessId, booking.id)
    : undefined;

  // TASK-243o: a session extension, while the booking is accepted and has not ended.
  const extensions = flags.venue_session_extensions
    ? await venueBookingExtensions(businessId, booking.id)
    : undefined;
  const extendable =
    booking.status === 'accepted' && Date.parse(booking.slotEnd) > new Date().getTime();

  return (
    <>
      <PageHeader title={booking.eventTitle ?? t('untitledEvent')} description={t('oneHint')} />
      {/* TASK-288: the reference the organizer quotes at the desk. */}
      <p className="mb-3 text-sm" data-testid="booking-reference">
        {t('reference', { reference: venueBookingReference(booking.id) })}
      </p>

      <Panel title={t('request')}>
        <BookingCard
          booking={booking}
          pageBookings={page}
          capacity={capacity}
          timezone={timezone}
          headingLevel="h3"
        />
      </Panel>

      <Panel title={t('decide')} description={t('decideHint')}>
        <BookingActions
          booking={booking}
          businessId={businessId}
          timezone={timezone ?? 'UTC'}
          csrfField={<CsrfField />}
          copy={await bookingActionCopy()}
          unitChoices={await venueBookingUnits(businessId, booking.id)}
        />
      </Panel>

      {payment === undefined || (payment.ok && payment.data === null) ? null : (
        <Panel title={t('qrPayment.title')} description={t('qrPayment.explainer')}>
          {payment.ok && payment.data !== null ? (
            <VenuePaymentProof
              businessId={businessId}
              bookingId={booking.id}
              payment={payment.data}
              locale={await getLocale()}
              timezone={timezone ?? 'UTC'}
              csrfField={<CsrfField />}
            />
          ) : payment.ok ? null : (
            <ReadNotice reason={payment.reason} />
          )}
        </Panel>
      )}
      {quote === undefined ? null : (
        <Panel title={t('quote.title')} description={t('quote.explainer')}>
          {quote.ok ? (
            <VenueQuotePanel
              businessId={businessId}
              bookingId={booking.id}
              quote={quote.data}
              open={booking.status === 'requested'}
              timezone={timezone ?? 'UTC'}
              csrfField={<CsrfField />}
            />
          ) : (
            <ReadNotice reason={quote.reason} />
          )}
        </Panel>
      )}

      {extensions === undefined ? null : (
        <Panel title={t('extensions.title')} description={t('extensions.explainer')}>
          {extensions.ok ? (
            <VenueExtensionsPanel
              businessId={businessId}
              bookingId={booking.id}
              extensions={extensions.data}
              open={extendable}
              timezone={timezone ?? 'UTC'}
              csrfField={<CsrfField />}
            />
          ) : (
            <ReadNotice reason={extensions.reason} />
          )}
        </Panel>
      )}

      {rainChecks === undefined ? null : (
        <Panel title={t('rainChecks.title')} description={t('rainChecks.explainer')}>
          {rainChecks.ok ? (
            <VenueRainChecksPanel
              businessId={businessId}
              bookingId={booking.id}
              checks={rainChecks.data}
              timezone={timezone ?? 'UTC'}
              csrfField={<CsrfField />}
            />
          ) : (
            <ReadNotice reason={rainChecks.reason} />
          )}
        </Panel>
      )}

      {booking.conversationId !== null && can(mine, INBOX) ? (
        <Panel title={t('thread')} description={t('threadHint')}>
          <Link
            href={businessPath(businessId, `inbox/${booking.conversationId}`) as Route}
            className="text-sm text-link underline underline-offset-2"
            data-testid="booking-thread-link"
          >
            {t('openThread')}
          </Link>
        </Panel>
      ) : null}
    </>
  );
}
