/**
 * The events table, shared by the five §40 Events screens that are lists.
 *
 * *All*, *Meetup Events*, *Date Events*, *Community/Elite* and
 * *Online/Hybrid/Recurring* differ only in their filter, so they differ only in
 * what they pass here.
 *
 * ## Both state columns, always
 *
 * `status` is publication (P43's) and `state` is PDD §8.1's negotiation machine
 * (P45's). They answer different questions and routinely disagree — a published
 * Date Event whose invitee never answered is `published` and `Sent` — so a
 * table showing one of them would hide exactly the rows an operator opens this
 * console to find.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { Badge } from '@jeiger/ui';
import type { AdminEvent } from '@jeiger/contracts';

import { DataTable, Dash, type Row } from '@/components/table';

const COLUMNS = [
  { key: 'title', header: 'Event' },
  { key: 'type', header: 'Kind' },
  { key: 'status', header: 'Published' },
  { key: 'state', header: 'Negotiation' },
  { key: 'shape', header: 'Shape' },
  { key: 'starts', header: 'Starts', mono: true },
] as const;

type Key = (typeof COLUMNS)[number]['key'];

function statusTone(status: AdminEvent['status']): 'neutral' | 'success' | 'danger' {
  if (status === 'published') return 'success';
  if (status === 'cancelled') return 'danger';
  return 'neutral';
}

export function EventTable({
  events,
  caption,
  empty,
  hrefFor,
}: {
  readonly events: readonly AdminEvent[];
  readonly caption: string;
  readonly empty: React.ReactNode;
  /**
   * Where a row opens, when this screen has a page for it (P88f: an official
   * event opens in its console). `undefined` for a row with nowhere to go —
   * every other kind is its organizer's, and this console only reads it.
   */
  readonly hrefFor?: (event: AdminEvent) => string | undefined;
}): React.JSX.Element {
  const rows: Row<Key>[] = events.map((event) => {
    const title =
      event.title === null ? (
        // A draft has no title yet, and that is a real state rather than
        // missing data — saying so beats an empty cell.
        <span className="text-foreground-muted">untitled draft</span>
      ) : (
        <span className="font-medium">{event.title}</span>
      );
    const href = hrefFor?.(event);
    return {
      key: event.id,
      cells: {
        title:
          href === undefined ? (
            title
          ) : (
            <Link href={href as Route} className="underline underline-offset-4">
              {title}
            </Link>
          ),
        type: <Badge tone="neutral">{event.type}</Badge>,
        status: <Badge tone={statusTone(event.status)}>{event.status}</Badge>,
        state:
          event.state === 'Draft' ? (
            // `Draft` here means "no negotiation has ever started", which is the
            // normal state for every event that is not a cost share.
            <span className="text-foreground-muted">—</span>
          ) : (
            <Badge tone={event.state === 'Confirmed' ? 'success' : 'warning'}>{event.state}</Badge>
          ),
        shape: <Shape event={event} />,
        starts: event.startsAt === null ? <Dash /> : formatStart(event),
      },
    };
  });

  return <DataTable caption={caption} columns={COLUMNS} rows={rows} empty={empty} />;
}

/**
 * The dimensions of §11's "types" that are not a kind: format, whether it is
 * paid, and whether it is one occurrence of a series.
 */
function Shape({ event }: { readonly event: AdminEvent }): React.JSX.Element {
  const parts: React.ReactNode[] = [];
  if (event.format !== 'in_person') {
    parts.push(
      <Badge key="format" tone="uv">
        {event.format}
      </Badge>,
    );
  }
  if (event.isPaid) {
    parts.push(
      <Badge key="paid" tone="ember">
        paid
      </Badge>,
    );
  }
  if (event.seriesId !== null) {
    parts.push(
      <Badge key="series" tone="neutral">
        recurring
      </Badge>,
    );
  }
  if (event.venueBusinessId !== null) {
    parts.push(
      <Badge key="venue" tone="neutral">
        venue
      </Badge>,
    );
  }
  if (parts.length === 0) return <span className="text-foreground-muted">in person</span>;
  return <span className="flex flex-wrap gap-1">{parts}</span>;
}

/**
 * The start, as a date and a time in **the event's own zone**.
 *
 * Not the operator's: an event at 19:00 in Berlin is at 19:00 whoever is
 * reading about it, and rendering it in the reader's zone is how somebody
 * concludes a venue was booked for the wrong evening. The zone is named so the
 * reader knows which one they are looking at.
 */
function formatStart(event: AdminEvent): string {
  if (event.startsAt === null) return '';
  const zone = event.timezone ?? 'UTC';
  try {
    const formatted = new Intl.DateTimeFormat('en-GB', {
      dateStyle: 'short',
      timeStyle: 'short',
      timeZone: zone,
    }).format(new Date(event.startsAt));
    return `${formatted} ${zone}`;
  } catch {
    // An unknown IANA zone is a data problem, not a reason to fail the page.
    return `${event.startsAt.slice(0, 16).replace('T', ' ')} UTC`;
  }
}

/** A link to the proposals console for an event that has a negotiation. */
export function ProposalLink({ eventId }: { readonly eventId: string }): React.JSX.Element {
  return (
    <Link
      href={`/events/cost-share-proposals/${eventId}` as Route}
      className="text-xs underline-offset-2 hover:underline"
    >
      rounds
    </Link>
  );
}
