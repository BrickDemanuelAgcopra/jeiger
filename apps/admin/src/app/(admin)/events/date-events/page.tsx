/**
 * Events ▸ Date Events (`EVT-1`, `EVT-2`, `CS-2`, `RPS-1`, feature map §11, §40).
 *
 * Two people and a table for two. A Date Event is **standalone by definition**
 * (`STANDALONE_ONLY_EVENT_TYPES`) and **never indexed**
 * (`UNINDEXED_EVENT_TYPES`) — a search result somebody cannot attend is a
 * disclosure rather than a listing — so the Group column is always empty here
 * and that is correct rather than missing.
 */

import type { Metadata } from 'next';

import { EventScreen } from '@/components/community/event-screen';
import { EVENT_SCREENS } from '@/lib/server/community';

export const metadata: Metadata = { title: 'Date Events' };

export default async function DateEventsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  return (
    <EventScreen
      title="Date Events"
      description="Events of the date kind: two people, standalone by definition and never indexed. Where the cost share is an RPS Challenge, the game decides who pays and the negotiation confirms itself."
      filter={EVENT_SCREENS['date-events']}
      params={await searchParams}
      emptyUnfiltered="No Date Event has been created yet. The kind is gated on the date_events flag as well as on a capability, so an empty list may mean the switch is off — the Events landing page shows both halves."
    />
  );
}
