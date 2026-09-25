/**
 * One §40 Events screen.
 *
 * *All*, *Meetup Events*, *Date Events* and *Community/Elite* are the same list
 * under a fixed filter plus the two the operator chooses (publication status
 * and a title search), so they are one component and four thin pages. Four
 * copies would be four places for the status filter to stop being offered.
 *
 * *Online/Hybrid/Recurring* is not built from this: it offers a third control
 * of its own and says what it is showing, so it has its own page.
 */

import { Button, Input, Select } from '@jeiger/ui';
import { EVENT_STATUSES, type AdminEvent, type EventStatus } from '@jeiger/contracts';

import { EventTable } from '@/components/community/event-table';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { pageSummary } from '@/components/table';
import { listEvents, type EventListQuery } from '@/lib/server/community';

export async function EventScreen({
  title,
  description,
  filter,
  params,
  emptyUnfiltered,
  hrefFor,
  children,
}: {
  readonly title: string;
  readonly description: string;
  /** The screen's own fixed filter — what makes it this screen. */
  readonly filter: EventListQuery;
  readonly params: Record<string, string | string[] | undefined>;
  /** What to say when the screen's own filter matched nothing at all. */
  readonly emptyUnfiltered: string;
  /** Where a row opens, when the screen has a page for it — see `EventTable`. */
  readonly hrefFor?: (event: AdminEvent) => string | undefined;
  /** Panels drawn between the header and the list (P88f's official-events console). */
  readonly children?: React.ReactNode;
}): Promise<React.JSX.Element> {
  const status = EVENT_STATUSES.find((value) => value === one(params['status']));
  const q = one(params['q']);

  const events = await listEvents({
    ...filter,
    ...(status === undefined ? {} : { status: [status as EventStatus] }),
    ...(q === undefined ? {} : { q }),
  });

  return (
    <>
      <PageHeader title={title} description={description} />

      {children}

      <Panel
        title="Events"
        description={
          events.ok
            ? pageSummary(events.data.items.length, events.data.total, 'events on this page')
            : undefined
        }
        actions={
          <form className="flex items-end gap-2">
            <Input name="q" label="Title" defaultValue={q ?? ''} />
            <Select
              name="status"
              label="Published"
              defaultValue={status ?? ''}
              options={[
                { value: '', label: '— any —' },
                ...EVENT_STATUSES.map((value) => ({ value, label: value })),
              ]}
            />
            <Button type="submit" size="sm" variant="secondary">
              Filter
            </Button>
          </form>
        }
      >
        {events.ok ? (
          <EventTable
            events={events.data.items}
            caption={`${title}, with their publication and negotiation state`}
            {...(hrefFor === undefined ? {} : { hrefFor })}
            empty={
              status === undefined && q === undefined
                ? emptyUnfiltered
                : 'No event matched that filter.'
            }
          />
        ) : (
          <ReadNotice reason={events.reason} />
        )}
      </Panel>
    </>
  );
}

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
