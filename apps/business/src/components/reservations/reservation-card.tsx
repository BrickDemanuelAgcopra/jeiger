/**
 * One booking, as the front of house reads it (P81b · `RST-1`).
 *
 * Async Server Component: every instant is formatted in the **venue's** own
 * zone, explicitly, because a host in one city taking bookings for a
 * restaurant in another must see the restaurant's clock. `timezone ?? 'UTC'`
 * rather than the browser's default is the same rule P54's booking card
 * follows.
 *
 * ## The card draws no buttons
 *
 * They are `reservation-actions.tsx`, a Client Component, for the reason the
 * venue-booking pair splits the same way: the card is rendered in three places
 * and only one of them is a screen where somebody may act. A viewer who holds
 * the permission gets the actions beside the card; one who does not gets the
 * card.
 *
 * ## The guest's record is shown because `RST-1` asks for it
 *
 * "No-show tracking" is visits, no-shows and late cancels **at this
 * restaurant** — never a platform-wide reputation, which nobody has agreed to
 * and which would make one bad evening follow somebody across a city. The API
 * answers exactly that, scoped, and this renders it without arithmetic.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { getFormatter, getTranslations } from 'next-intl/server';
import { Badge, type BadgeProps } from '@jeiger/ui';
import type { BusinessReservation, ReservationStatus } from '@jeiger/contracts';

import { keyLabel } from '@/lib/floor';
import { reservationFeePath } from '@/lib/reservation-fee-form';

/** The tone each status carries. Total, so a new status must state one. */
const TONES = {
  held: 'warning',
  confirmed: 'success',
  arrived: 'uv',
  seated: 'uv',
  completed: 'neutral',
  cancelled: 'neutral',
  no_show: 'danger',
  expired: 'neutral',
} as const satisfies Record<ReservationStatus, NonNullable<BadgeProps['tone']>>;

export async function ReservationCard({
  booking,
  timezone,
  headingLevel = 'h3',
}: {
  readonly booking: BusinessReservation;
  /** The venue's IANA zone; `null` falls back to UTC rather than the browser. */
  readonly timezone: string | null;
  readonly headingLevel?: 'h2' | 'h3';
}): Promise<React.JSX.Element> {
  const [t, tRequests, format] = await Promise.all([
    getTranslations('reservations'),
    getTranslations('guestRequests'),
    getFormatter(),
  ]);
  const zone = timezone ?? 'UTC';
  const Heading = headingLevel;

  const time = (iso: string): string =>
    format.dateTime(new Date(iso), { timeZone: zone, hour: '2-digit', minute: '2-digit' });

  const history = booking.guestHistory;
  const hasRecord = history.visits > 0 || history.noShows > 0 || history.lateCancels > 0;

  return (
    <article
      className="space-y-2"
      data-testid="reservation-card"
      data-status={booking.status}
      data-reservation-id={booking.id}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <Heading className="type-h4">
          <span data-testid="reservation-slot">
            {t('card.slot', { start: time(booking.startsAt), end: time(booking.endsAt) })}
          </span>
        </Heading>
        <Badge tone={TONES[booking.status]} data-testid="reservation-status">
          {t(`statuses.${booking.status}`)}
        </Badge>
      </div>

      <p className="text-sm">
        <span data-testid="reservation-guest">{booking.guestName ?? t('card.noName')}</span>
        {' · '}
        <span data-testid="reservation-party">
          {t('card.people', { count: booking.partySize })}
        </span>
        {booking.areaName === null ? null : <> · {booking.areaName}</>}
        {/*
          A guaranteed area is worth saying on the card: the engine refuses
          rather than substituting, so this table cannot quietly be moved to the
          terrace when the dining room fills.
        */}
        {booking.areaGuaranteed ? <> · {t('card.guaranteed')}</> : null}
      </p>

      <p className="text-sm text-foreground-muted">
        <span data-testid="reservation-code">{t('card.code', { code: booking.code })}</span>
        {' · '}
        {t(`sources.${booking.source}`)}
        {booking.guestPhone === null ? null : <> · {booking.guestPhone}</>}
      </p>

      {booking.specialRequests === null ? null : (
        <p className="text-sm" data-testid="reservation-requests">
          {t('card.requests', { text: booking.specialRequests })}
        </p>
      )}

      {/*
        P97c: what the guest tapped at a kiosk check-in, as keys (q870), drawn
        in the host's language whatever the guest's.
      */}
      {booking.guestRequests.length === 0 ? null : (
        <p className="text-sm" data-testid="reservation-guest-requests">
          {t('card.guestRequests', {
            list: booking.guestRequests
              .map((key) => (tRequests.has(key) ? tRequests(key) : keyLabel(key, {})))
              .join(', '),
          })}
        </p>
      )}

      {booking.hostNote === null ? null : (
        <p className="text-sm text-foreground-muted">
          {t('card.hostNote', { text: booking.hostNote })}
        </p>
      )}

      {hasRecord ? (
        <p className="text-sm text-foreground-muted" data-testid="reservation-history">
          {t('card.history', {
            visits: history.visits,
            noShows: history.noShows,
            lateCancels: history.lateCancels,
          })}
        </p>
      ) : null}

      {/*
        The fee the policy fixed on this row when it was confirmed. Recorded,
        never charged — no `MON-2` stream prices it and no document says who is
        paid (PRD §12 q537) — so the wording says "recorded" rather than
        implying the guest has been billed.
      */}
      {booking.feeDueMinor > 0 && booking.feeCurrency !== null ? (
        <p className="text-sm" data-testid="reservation-fee">
          {t('card.feeRecorded', {
            amount: format.number(booking.feeDueMinor / 100, {
              style: 'currency',
              currency: booking.feeCurrency,
            }),
          })}{' '}
          {/* TASK-330 · `RST-8`: a person decides it — charge, part, or waive. */}
          <Link
            href={reservationFeePath(booking.businessId, booking.id) as Route}
            prefetch={false}
            className="text-link underline underline-offset-2"
            data-testid="reservation-fee-link"
          >
            {t('card.feeDecide')}
          </Link>
        </p>
      ) : null}
    </article>
  );
}
