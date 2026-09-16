/**
 * Events ▸ Online/Hybrid/Recurring (`EVT-8`, feature map §11, §40).
 *
 * §40 names three things in one node, and they are three **shapes** rather than
 * three kinds — any kind of event can be online, hybrid or repeating. So this
 * screen offers the shape as a control instead of fixing one, and defaults to
 * showing all three together, which is what the node's name asks for.
 *
 * ## Recurring is a null test, not a type
 *
 * ADR-057: a repeating event is **materialised rows** — `event_series` holds
 * the rule and each occurrence is an ordinary `events` row with a `series_id`.
 * There is no recurring *kind* to filter on, which is why "recurring" here
 * means "has a series" and why the list shows occurrences rather than series.
 *
 * ## No meeting links, deliberately
 *
 * The online bundle — URL, password, instructions — has exactly one decision
 * service (`EventOnlineAccess`), and P49's rule is that lists never carry what
 * it decides. Being an administrator does not make a list of every online event
 * on the platform the right place for a column of meeting passwords.
 */

import type { Metadata } from 'next';
import { Button, Select } from '@jeiger/ui';

import { EventTable } from '@/components/community/event-table';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { pageSummary } from '@/components/table';
import { listEvents, type EventListQuery } from '@/lib/server/community';

export const metadata: Metadata = { title: 'Online/Hybrid/Recurring' };

/** The three shapes §40 names, plus the default that shows all of them. */
const SHAPES = {
  '': { format: ['online', 'hybrid'] },
  online: { format: ['online'] },
  hybrid: { format: ['hybrid'] },
  recurring: { recurring: true },
} as const satisfies Record<string, EventListQuery>;

type Shape = keyof typeof SHAPES;

export default async function OnlineHybridRecurringPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const raw = Array.isArray(params['shape']) ? params['shape'][0] : params['shape'];
  const shape: Shape = raw === 'online' || raw === 'hybrid' || raw === 'recurring' ? raw : '';

  const events = await listEvents(SHAPES[shape]);

  return (
    <>
      <PageHeader
        title="Online, hybrid and recurring"
        description="Three shapes rather than three kinds: any kind of event can be online, hybrid or repeating. A recurring row is one occurrence — a repeating event is materialised rows, not a rule readers expand, so the series shows up here as its occurrences."
      />

      <Panel
        title="Events"
        description={
          events.ok
            ? pageSummary(events.data.items.length, events.data.total, 'events on this page')
            : undefined
        }
        actions={
          <form className="flex items-end gap-2">
            <Select
              name="shape"
              label="Shape"
              defaultValue={shape}
              options={[
                { value: '', label: 'online and hybrid' },
                { value: 'online', label: 'online only' },
                { value: 'hybrid', label: 'hybrid only' },
                { value: 'recurring', label: 'recurring occurrences' },
              ]}
            />
            <Button type="submit" size="sm" variant="secondary">
              Show
            </Button>
          </form>
        }
      >
        {events.ok ? (
          <EventTable
            events={events.data.items}
            caption="Events that are online, hybrid or occurrences of a series"
            empty={
              shape === 'recurring'
                ? 'No event belongs to a series. Recurrence is gated on a capability, so this may mean no plan sells it rather than that nobody has used it.'
                : 'No online or hybrid event exists. Both shapes need a capability on top of the event’s kind — event.online and event.hybrid — so this may mean no plan sells them.'
            }
          />
        ) : (
          <ReadNotice reason={events.reason} />
        )}
      </Panel>

      <Panel title="What this screen does not show">
        <p className="text-sm text-foreground-muted">
          No meeting link, password or joining instruction appears in this list, or in any list.
          Those have one decision service that answers per viewer per event, and a column of them
          here would be a standing copy of every meeting credential on the platform.
        </p>
      </Panel>
    </>
  );
}
