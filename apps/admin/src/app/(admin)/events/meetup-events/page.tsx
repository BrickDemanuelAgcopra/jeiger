/**
 * Events ▸ Meetup Events (`EVT-1`, `CS-1`, feature map §11, §40).
 *
 * JEIGER's own kind: a group event that can carry a cost share across many
 * participants. Its negotiation, when it has one, is on the Cost-Share
 * Proposals screen.
 */

import type { Metadata } from 'next';

import { EventScreen } from '@/components/community/event-screen';
import { EVENT_SCREENS } from '@/lib/server/community';

export const metadata: Metadata = { title: 'Meetup Events' };

export default async function MeetupEventsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  return (
    <EventScreen
      title="Meetup Events"
      description="Events of the meetup kind — the one JEIGER adds a multi-participant cost share to. Their negotiations, where one has been sent, are on Cost-Share Proposals."
      filter={EVENT_SCREENS['meetup-events']}
      params={await searchParams}
      emptyUnfiltered="No Meetup Event has been created yet."
    />
  );
}
