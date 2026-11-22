/**
 * One venue request, as the venue's staff read it (`RST-4`, PDD §8.5; P54).
 *
 * The same component on three screens — the Bookings queue, a booking's own
 * page and its Inbox thread — because a venue answering from the thread and a
 * Restaurant Host answering from the calendar must be looking at the same
 * facts. One card, one place those facts are laid out.
 *
 * ## Times are in the venue's zone, not the reader's
 *
 * The dashboard's `stamp` format uses the *reader's* zone, resolved from a
 * country header. That is right for "when did this message arrive" and wrong
 * for "when is the table booked": a manager checking Friday from an airport
 * abroad has to see the venue's Friday. So every instant here is formatted with
 * an explicit `timeZone`, and the zone is named on screen so nobody has to
 * guess which clock they are reading.
 *
 * ## The capacity view is a view
 *
 * `occupancyOf` is the same arithmetic `VenueBookingService.decide` runs under
 * a lock, computed over the page the screen already read. It is a **hint** for
 * the same reason the availability hint is one: the refusal is the API's, taken
 * against the database at the moment of acceptance, and a screen loaded a minute
 * ago cannot know what a colleague has just agreed to. So the copy says what is
 * held and whether this party fits, and never that the acceptance will succeed.
 *
 * A venue that has stated no capacity gets no number at all rather than a zero —
 * an unknown is not an empty room.
 *
 * ## Prices are the ones the organizer saw
 *
 * The pre-order carries the price and currency copied when the request was
 * made, so the venue reads what was chosen even after the catalogue moves. A
 * line with no price says so; it is not rendered as free.
 */

import { getFormatter, getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';
import { occupancyOf, type VenueBooking, type VenueBookingStatus } from '@jeiger/contracts';

import { fromMinorUnits } from '@/lib/product-form';
import { DataTable } from '@/components/table';

/** Which badge tone each status reads as. A decision, not a decoration. */
const TONES: Readonly<Record<VenueBookingStatus, 'neutral' | 'success' | 'danger' | 'warning'>> = {
  requested: 'warning',
  proposed_time: 'warning',
  accepted: 'success',
  declined: 'danger',
  cancelled: 'neutral',
  // TASK-241c: an instant booking's hold, and one that lapsed.
  held: 'warning',
  expired: 'neutral',
};

export async function BookingCard({
  booking,
  pageBookings,
  capacity,
  timezone,
  headingLevel = 'h3',
}: {
  readonly booking: VenueBooking;
  /**
   * The page the screen read. Every accepted booking overlapping this slot is
   * in it, because the list filter is overlap-shaped — see
   * `lib/server/venue-bookings.ts`.
   */
  readonly pageBookings: readonly VenueBooking[];
  readonly capacity: number | null;
  /** The venue's IANA zone. Null when the listing has none recorded. */
  readonly timezone: string | null;
  readonly headingLevel?: 'h2' | 'h3';
}): Promise<React.JSX.Element> {
  const [t, format] = await Promise.all([getTranslations('bookings'), getFormatter()]);
  const zone = timezone ?? 'UTC';
  const Heading = headingLevel;

  const when = (iso: string): string =>
    format.dateTime(new Date(iso), {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: zone,
    });

  const occupancy = occupancyOf(pageBookings, booking, capacity);

  return (
    <article className="space-y-4" data-testid="booking-card" data-status={booking.status}>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <Heading className="type-h4 truncate">{booking.eventTitle ?? t('untitledEvent')}</Heading>
          <p className="text-sm text-foreground-muted" data-testid="booking-slot">
            {t('slot', { start: when(booking.slotStart), end: when(booking.slotEnd) })}
            {timezone === null ? null : <span className="ml-2 text-xs">({timezone})</span>}
          </p>
        </div>
        <Badge tone={TONES[booking.status]} data-testid="booking-status">
          {t(`statuses.${booking.status}`)}
        </Badge>
      </header>

      <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
        <div>
          <dt className="type-label text-foreground-muted">{t('party')}</dt>
          <dd data-testid="booking-party">{t('people', { count: booking.partySize })}</dd>
        </div>
        <div>
          <dt className="type-label text-foreground-muted">{t('capacityHeld')}</dt>
          <dd data-testid="booking-capacity">
            {occupancy.capacity === null
              ? t('capacityUnknown')
              : t('capacityOf', { held: occupancy.held, capacity: occupancy.capacity })}
          </dd>
        </div>
        <div>
          <dt className="type-label text-foreground-muted">{t('fit')}</dt>
          <dd data-testid="booking-fit">
            {occupancy.fits === null
              ? t('fitUnknown')
              : occupancy.fits
                ? t('fitYes', { remaining: occupancy.remaining ?? 0 })
                : t('fitNo', { party: occupancy.partySize })}
          </dd>
        </div>
      </dl>

      {booking.proposedSlot === null ? null : (
        <p className="rounded-md bg-surface-muted px-3 py-2 text-sm" data-testid="booking-proposed">
          {t('proposed', {
            start: when(booking.proposedSlot.start),
            end: when(booking.proposedSlot.end),
          })}
        </p>
      )}

      {booking.notes === null ? null : (
        <p className="text-sm text-foreground-muted" data-testid="booking-notes">
          {t('lastNote', { note: booking.notes })}
        </p>
      )}

      <section aria-labelledby={`preorder-${booking.id}`} className="space-y-2">
        <h4 id={`preorder-${booking.id}`} className="type-label">
          {t('preorder')}
        </h4>
        {booking.preorder.length === 0 ? (
          <p className="text-sm text-foreground-muted">{t('preorderEmpty')}</p>
        ) : (
          <DataTable
            caption={t('preorderCaption')}
            columns={[
              { key: 'name', header: t('preorderProduct') },
              { key: 'quantity', header: t('preorderQuantity'), numeric: true },
              { key: 'price', header: t('preorderPrice'), numeric: true },
            ]}
            rows={booking.preorder.map((item) => ({
              key: item.productId,
              cells: {
                name: item.name,
                quantity: String(item.quantity),
                price:
                  item.unitPriceMinor === null || item.currency === null
                    ? t('preorderNoPrice')
                    : `${fromMinorUnits(item.unitPriceMinor * item.quantity)} ${item.currency}`,
              },
            }))}
            empty={t('preorderEmpty')}
          />
        )}
      </section>
    </article>
  );
}
