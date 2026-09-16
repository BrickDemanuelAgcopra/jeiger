/**
 * Events ▸ Community/Elite (feature map §11, §40).
 *
 * Yelp's two official kinds: `community` is an event JEIGER runs, `elite_only`
 * is one open to a closed audience. Both are gated on their own flag, and
 * `elite_only` is **never indexed** — it is open to people who have been
 * recognised, and listing it to everybody else advertises an exclusion.
 */

import type { Metadata } from 'next';

import { EventScreen } from '@/components/community/event-screen';
import { EVENT_SCREENS } from '@/lib/server/community';

export const metadata: Metadata = { title: 'Community/Elite' };

export default async function CommunityEliteEventsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  return (
    <EventScreen
      title="Community and Elite events"
      description="The two official kinds: community events JEIGER runs, and Elite-only events open to a recognised audience. Elite-only events are never indexed, which is why they do not appear in consumer search."
      filter={EVENT_SCREENS['community-elite']}
      params={await searchParams}
      emptyUnfiltered="No community or Elite-only event has been created yet. Both kinds are gated on their own flag — the Events landing page shows whether each switch is thrown."
    />
  );
}
