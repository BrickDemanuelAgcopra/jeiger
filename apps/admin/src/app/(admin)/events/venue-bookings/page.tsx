/**
 * Events ▸ Venue Bookings (`EVT-4`, `RST-4`; feature map §11, §22, §40).
 *
 * Every venue request on the platform, across every venue — the row a support
 * agent reaches for when an organizer says the restaurant never answered.
 *
 * ## Read-only, because the answer is the venue's
 *
 * PDD §8.5 gives accept, decline and propose-time to the venue, under
 * `permission.reservation.manage` at that business, and the capacity ledger
 * that makes an acceptance safe is held under that venue's advisory lock. An
 * administrator answering on a restaurant's behalf would be a commitment the
 * restaurant never made.
 *
 * ## `capacityBlocked` is a fact about the venue, not about this row
 *
 * It means accepting this booking would take the venue past its stated capacity
 * for that slot — which is why a `requested` row can carry it and still be
 * answerable once something else is declined.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge, Button, Select } from '@jeiger/ui';
import { VENUE_BOOKING_STATUSES, type VenueBookingStatus } from '@jeiger/contracts';

import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, Dash, pageSummary } from '@/components/table';
import { listVenueBookings } from '@/lib/server/community';

export const metadata: Metadata = { title: 'Venue Bookings' };

function tone(status: VenueBookingStatus): 'neutral' | 'success' | 'warning' | 'danger' {
  if (status === 'accepted') return 'success';
  if (status === 'requested') return 'warning';
  if (status === 'declined' || status === 'cancelled') return 'danger';
  return 'neutral';
}

export default async function VenueBookingsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const raw = Array.isArray(params['status']) ? params['status'][0] : params['status'];
  const status = VENUE_BOOKING_STATUSES.find((value) => value === raw);

  const bookings = await listVenueBookings(
    status === undefined ? {} : { status: status as VenueBookingStatus },
  );

  return (
    <>
      <PageHeader
        title="Venue bookings"
        description="Requests JEIGER has sent venues on organizers’ behalf, across every venue. Answering one is the venue’s own decision on its dashboard — this console reads them, which is what makes “the restaurant never replied” an answerable question."
      />

      <Panel
        title="Bookings"
        description={
          bookings.ok
            ? pageSummary(bookings.data.items.length, bookings.data.total, 'bookings on this page')
            : undefined
        }
        actions={
          <form className="flex items-end gap-2">
            <Select
              name="status"
              label="Status"
              defaultValue={status ?? ''}
              options={[
                { value: '', label: '— any —' },
                ...VENUE_BOOKING_STATUSES.map((value) => ({ value, label: value })),
              ]}
            />
            <Button type="submit" size="sm" variant="secondary">
              Filter
            </Button>
          </form>
        }
      >
        {bookings.ok ? (
          <DataTable
            caption="Venue booking requests across every venue"
            columns={[
              { key: 'venue', header: 'Venue' },
              { key: 'event', header: 'Event' },
              { key: 'slot', header: 'Slot', mono: true },
              { key: 'party', header: 'Party', numeric: true },
              { key: 'status', header: 'Status' },
              { key: 'decided', header: 'Answered', mono: true },
            ]}
            rows={bookings.data.items.map((booking) => ({
              key: booking.id,
              cells: {
                venue:
                  booking.businessName === null ? (
                    // The row survives a venue that can no longer be resolved:
                    // a booking somebody agreed to must not vanish because the
                    // account behind it was erased.
                    <span className="font-mono text-xs text-foreground-muted">
                      {booking.businessId}
                    </span>
                  ) : (
                    <span className="font-medium">{booking.businessName}</span>
                  ),
                event: booking.eventTitle ?? <Dash />,
                slot: `${booking.slotStart.slice(0, 16).replace('T', ' ')}–${booking.slotEnd.slice(11, 16)}`,
                party: booking.partySize,
                status: (
                  <span className="flex flex-wrap gap-1">
                    <Badge tone={tone(booking.status)}>{booking.status}</Badge>
                    {booking.capacityBlocked ? <Badge tone="danger">over capacity</Badge> : null}
                  </span>
                ),
                decided: booking.decidedAt?.slice(0, 16).replace('T', ' ') ?? <Dash />,
              },
            }))}
            empty={
              status === undefined
                ? 'No venue request has been sent. One is created when a confirmed event with a bound venue reaches the trigger venue.request_on_send names.'
                : `No ${String(status)} bookings.`
            }
          />
        ) : (
          <ReadNotice reason={bookings.reason} />
        )}
      </Panel>

      <Panel title="How a request reaches a venue">
        <p className="text-sm text-foreground-muted">
          The trigger is the <span className="font-mono">venue.request_on_send</span> config row,
          resolvable per brand, plan or region on{' '}
          <Link href="/system/global-settings" className="underline underline-offset-2">
            System ▸ Global Settings
          </Link>
          . Which accounts at a venue see and may answer a request is{' '}
          <span className="font-mono">permission.inbox.manage</span> and{' '}
          <span className="font-mono">permission.reservation.manage</span> at that business — the
          venue’s own dashboard shows the resolved routing.
        </p>
      </Panel>
    </>
  );
}
