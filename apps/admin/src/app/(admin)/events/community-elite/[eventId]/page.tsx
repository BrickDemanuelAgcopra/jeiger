/**
 * One official event, in the community team's console (P88f · `SOC-4`; feature
 * map §19 "events CMS", §40 Events ▸ Community/Elite; ADR-114).
 *
 * ## Two reads, because two people open this page
 *
 * The summary is P55's `GET /admin/events/:id` (`permission.community.read`),
 * so a Read-only Auditor sees the row. The edit form needs the description,
 * address and online fields, which only the event's own `GET /events/:id`
 * carries — and only to an editor. Every holder of
 * `permission.community.manage` **is** an editor of an official event
 * (`EventAccess.canEdit`, P88c), so the form reads that route with the
 * operator's token and is drawn for them alone.
 *
 * ## Controls are the service's own guards
 *
 * Which lifecycle controls appear is `officialEventActions` over the server's
 * `now`, restating `EventService` from `EVENT_STATUS_TRANSITIONS` — a
 * published event that has not ended offers Cancel and not Archive, a draft
 * offers Publish and Delete, an archived one Restore. The cut-off before the
 * start is left to the API, whose refusal names the minutes.
 *
 * ## What is not here
 *
 * RSVP settings, the waitlist, the door and broadcasts are the event's own
 * organizer consoles in the consumer app, which every Community Manager
 * reaches as an editor — a second copy here would be a second place for a
 * capacity to be set. The page says so rather than linking to another
 * deployable's origin it does not know.
 */

import type { Metadata } from 'next';
import type { Route } from 'next';
import Link from 'next/link';
import { Badge } from '@jeiger/ui';
import { isOfficialEventType, isoToZonedLocal } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import {
  OfficialEventForm,
  OfficialEventTransitionForm,
} from '@/components/community/official-events';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { can } from '@/lib/operator';
import {
  OFFICIAL_EVENTS_MANAGE,
  OFFICIAL_EVENTS_PATH,
  officialEventActions,
  officialEventEditable,
  toOfficialEventOutcome,
  type OfficialEventOutcome,
} from '@/lib/official-events';
import {
  officialEventCities,
  officialEventRules,
  readEvent,
  readOfficialEvent,
} from '@/lib/server/community';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Official event' };

const OUTCOME_COPY: Readonly<Record<OfficialEventOutcome, string>> = {
  created: 'Created as a draft. Nobody can see it until it is published.',
  saved: 'Saved.',
  published: 'Published. It is on the consumer surfaces now, labelled Official.',
  cancelled: 'Cancelled. Everybody who answered is told, with the reason.',
  archived: 'Archived.',
  restored: 'Restored to the status it was archived from.',
  deleted: 'Deleted.',
};

export default async function OfficialEventPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ eventId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ eventId }, query, session] = await Promise.all([params, searchParams, currentSession()]);
  const canManage = session !== undefined && can(session, OFFICIAL_EVENTS_MANAGE);
  const summary = await readEvent(eventId);
  const done = toOfficialEventOutcome(query['done']);

  const back = (
    <Link href={OFFICIAL_EVENTS_PATH as Route} className="text-sm underline underline-offset-4">
      Back to Community/Elite
    </Link>
  );

  if (!summary.ok) {
    return (
      <>
        <PageHeader title="Official event" description="This event could not be read." />
        <ReadNotice reason={summary.reason} />
        {back}
      </>
    );
  }
  const event = summary.data;

  if (!isOfficialEventType(event.type)) {
    return (
      <>
        <PageHeader title={event.title ?? 'Untitled draft'} description="Not an official event." />
        <p className="text-sm">
          This console runs official (community) events only. A {event.type} event is its
          organizer&apos;s to run, and the Events lists show it read-only.
        </p>
        {back}
      </>
    );
  }

  const [editable, rules, cities] = canManage
    ? await Promise.all([readOfficialEvent(eventId), officialEventRules(), officialEventCities()])
    : [undefined, undefined, undefined];
  const actions = canManage ? officialEventActions(event, new Date()) : [];
  const zone = event.timezone ?? 'UTC';
  const start =
    editable?.ok === true && editable.data.startsAt !== null
      ? isoToZonedLocal(editable.data.startsAt, editable.data.timezone ?? 'UTC')
      : undefined;

  return (
    <>
      <PageHeader
        title={event.title ?? 'Untitled draft'}
        description="An official event: the platform's own, run by the whole community team. Consumers see it labelled Official and run by JEIGER Community."
      />
      {back}

      {done === undefined ? null : (
        <output
          className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm"
          data-testid="official-event-done"
        >
          {OUTCOME_COPY[done]}
        </output>
      )}

      <Panel title="Where it stands">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-foreground-muted">Status</dt>
          <dd>
            <Badge
              tone={event.status === 'published' ? 'success' : 'neutral'}
              data-testid="official-event-status"
            >
              {event.status}
            </Badge>
          </dd>
          <dt className="text-foreground-muted">Starts</dt>
          <dd className="font-mono">
            {event.startsAt === null
              ? '— not set; a start is needed to publish'
              : `${event.startsAt} (${zone})`}
          </dd>
          <dt className="text-foreground-muted">Format</dt>
          <dd>{event.format}</dd>
          <dt className="text-foreground-muted">Created by</dt>
          <dd>
            <span className="font-mono">{event.organizerUserId ?? '—'}</span>
            <span className="block text-xs text-foreground-muted">
              Recorded for the audit trail only. It confers nothing: every Community Manager edits
              this event, and its creator loses it on leaving the team (PRD §12 q703).
            </span>
          </dd>
          {event.cancelReason === null ? null : (
            <>
              <dt className="text-foreground-muted">Cancelled because</dt>
              <dd>{event.cancelReason}</dd>
            </>
          )}
        </dl>
      </Panel>

      {canManage ? (
        <Panel
          title="Lifecycle"
          description="Only the moves the event's current state allows are offered. Publishing and creating ask the community_events switch for the event's own country; cancelling, archiving and editing never do."
        >
          {actions.length === 0 ? (
            <p className="text-sm text-foreground-muted">
              Nothing to do here now — a published event can be archived once it has ended.
            </p>
          ) : (
            <div className="flex flex-col gap-3">
              {actions.map((transition) => (
                <OfficialEventTransitionForm
                  key={transition}
                  eventId={event.id}
                  transition={transition}
                  csrfField={<CsrfField />}
                />
              ))}
            </div>
          )}
        </Panel>
      ) : (
        <p className="text-sm text-foreground-muted">
          Changing an official event needs permission.community.manage. This view is read-only.
        </p>
      )}

      {canManage && officialEventEditable(event.status) ? (
        <Panel title="Details">
          {editable === undefined ||
          rules === undefined ||
          cities === undefined ? null : !editable.ok ? (
            <ReadNotice reason={editable.reason} />
          ) : !rules.ok ? (
            <ReadNotice reason={rules.reason} />
          ) : (
            <OfficialEventForm
              mode="update"
              csrfField={<CsrfField />}
              formats={rules.data.formats}
              cities={cities.ok ? cities.data.cities : []}
              titleMax={rules.data.limits.titleMaxLength}
              descriptionMax={rules.data.limits.descriptionMaxLength}
              event={editable.data}
              start={start}
            />
          )}
        </Panel>
      ) : null}

      <Panel title="Attendance and broadcasts">
        <p className="text-sm text-foreground-muted">
          Capacity, the waitlist, the door and broadcasts to the people coming are the event&apos;s
          own organizer consoles on its page in the consumer app, which every Community Manager
          reaches as an editor. A broadcast sent from there goes out as JEIGER Community, never
          under the sender&apos;s own name.
        </p>
        <p className="pt-2 text-xs text-foreground-muted">
          Event id <span className="font-mono">{event.id}</span>
        </p>
      </Panel>
    </>
  );
}
