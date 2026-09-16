/**
 * Events ▸ All (`EVT-1`, feature map §11, §40).
 *
 * Every event of every kind, newest first. The other four list screens are this
 * one with a kind filter fixed — they exist because §40 names them, not because
 * they are different lists.
 */

import type { Metadata } from 'next';

import { EventScreen } from '@/components/community/event-screen';
import { EVENT_SCREENS } from '@/lib/server/community';

export const metadata: Metadata = { title: 'Events' };

export default async function AllEventsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  return (
    <EventScreen
      title="All events"
      description="Every event on the platform, newest first. Both state columns are shown because they answer different questions: “Published” is whether it is visible, “Negotiation” is PDD §8.1’s cost-share machine, and an event can be published and still waiting on somebody."
      filter={EVENT_SCREENS.all}
      params={await searchParams}
      emptyUnfiltered="No event has been created yet."
    />
  );
}
