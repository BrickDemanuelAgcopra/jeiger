/**
 * Events ▸ Paid (`RSVP-4`, feature map §11, §14 row 5, §40; P86c).
 *
 * The one Events list with `isPaid: true` — a fifth thin page beside the four
 * P55 built, because that is what the node is.
 *
 * **Paid is what the organizer said**, not "has a ticket tier":
 * `events.is_paid` is gated on `event.ticketing` at creation, and an event
 * that says it is paid and has nothing on sale yet is precisely the row
 * somebody investigating "why can nobody buy a ticket" is looking for. The
 * orders themselves are RSVPs & Attendance ▸ Tickets.
 */

import type { Metadata } from 'next';

import { EventScreen } from '@/components/community/event-screen';
import { EVENT_SCREENS } from '@/lib/server/community';

export const metadata: Metadata = { title: 'Paid events' };

export default async function PaidEventsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  return (
    <EventScreen
      title="Paid events"
      description="Events whose organizer said they charge for a place — `events.is_paid`, which `event.ticketing` gates at creation. An event can be here with nothing on sale: what is on sale is the organizer’s own catalogue, and the orders are under RSVPs & Attendance ▸ Tickets."
      filter={EVENT_SCREENS.paid}
      params={await searchParams}
      emptyUnfiltered="No event is selling tickets yet."
    />
  );
}
