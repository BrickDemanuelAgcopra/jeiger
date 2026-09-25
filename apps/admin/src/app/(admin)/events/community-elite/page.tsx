/**
 * Events ▸ Community/Elite (feature map §11, §19, §40).
 *
 * Yelp's two official kinds: `community` is an event JEIGER runs, `elite_only`
 * is one open to a closed audience. Both are gated on their own flag, and
 * `elite_only` is **never indexed** — it is open to people who have been
 * recognised, and listing it to everybody else advertises an exclusion.
 *
 * ## P88f · the official-events console
 *
 * §19's Super Admin column, "Staff permissions, events CMS": the Community
 * Manager's console for official events (ADR-114). The list stays P55's
 * `GET /admin/events?type=community&type=elite_only`; an official row now
 * opens its own page, where it is edited and moved through its lifecycle. An
 * Elite-only row does not open — it is its organizer's, and this console only
 * reads it.
 *
 * The page is drawn with `permission.community.read`, the read half the
 * Read-only Auditor holds, and the create form with
 * `permission.community.manage`, which is what `POST /admin/community/events`
 * asks. The form is built from `GET …/rules` — the switch, the formats whose
 * switch is on, the editor's limits — and has no price, venue, group or repeat
 * control, because an official event may have none (PRD §12 q701, q702;
 * ADR-114 Consequences).
 */

import type { Metadata } from 'next';

import { CsrfField } from '@/components/csrf-field';
import { EventScreen } from '@/components/community/event-screen';
import { OfficialEventForm } from '@/components/community/official-events';
import { Panel, ReadNotice } from '@/components/panel';
import { can } from '@/lib/operator';
import {
  OFFICIAL_EVENTS_MANAGE,
  officialEventPath,
  toOfficialEventOutcome,
} from '@/lib/official-events';
import {
  EVENT_SCREENS,
  OFFICIAL_EVENT_CITY_MAX,
  officialEventCities,
  officialEventRules,
} from '@/lib/server/community';
import { currentSession } from '@/lib/server/roles';
import { isOfficialEventType } from '@jeiger/contracts';

export const metadata: Metadata = { title: 'Community/Elite' };

export default async function CommunityEliteEventsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const [session, rules, cities] = await Promise.all([
    currentSession(),
    officialEventRules(),
    officialEventCities(),
  ]);
  const canManage = session !== undefined && can(session, OFFICIAL_EVENTS_MANAGE);
  const done = toOfficialEventOutcome(params['done']);

  return (
    <EventScreen
      title="Community and Elite events"
      description="The two official kinds: community events JEIGER runs, and Elite-only events open to a recognised audience. Elite-only events are never indexed, which is why they do not appear in consumer search."
      filter={EVENT_SCREENS['community-elite']}
      params={params}
      emptyUnfiltered="No community or Elite-only event has been created yet. Both kinds are gated on their own flag — the Events landing page shows whether each switch is thrown."
      hrefFor={(event) =>
        isOfficialEventType(event.type) ? officialEventPath(event.id) : undefined
      }
    >
      {done === 'deleted' ? (
        <output className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm">
          The draft was deleted.
        </output>
      ) : null}

      <Panel
        title="Official events"
        description="Community events are the platform's own, labelled Official to consumers: the whole community team runs each one, and consumer surfaces present it as run by JEIGER Community rather than by whoever created it. Open one from the list below to edit, publish or cancel it."
      >
        {rules.ok ? (
          <dl
            className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 pb-4 text-sm"
            data-testid="official-event-rules"
          >
            <dt className="text-foreground-muted">community_events</dt>
            <dd>
              {rules.data.flagOn
                ? 'On — new official events can be created and published.'
                : 'Off — nothing new can be created or published. Events already running are not affected, and can still be edited or cancelled.'}
            </dd>
            <dt className="text-foreground-muted">Formats</dt>
            <dd>{rules.data.formats.join(' · ')}</dd>
            <dt className="text-foreground-muted">Not offered</dt>
            <dd>
              Tickets, a venue booking and a group. Nothing names who would be paid for an official
              event&apos;s tickets or charged a venue&apos;s deposit, and an official event belongs
              to no group (PRD §12 q701, q702). Nor does it repeat.
            </dd>
          </dl>
        ) : (
          <ReadNotice reason={rules.reason} />
        )}
        <p className="pb-4 text-xs text-foreground-muted">
          The switch is resolved here for the whole platform; each create and publish asks it again
          for the event&apos;s own country, which the city decides. It is edited at System ▸ Feature
          Flags.
        </p>

        {!canManage ? (
          <p className="text-sm text-foreground-muted">
            Creating and changing official events needs permission.community.manage, which the
            Community Manager holds. This view is read-only.
          </p>
        ) : !rules.ok ? null : (
          <>
            <h3 className="pb-2 text-sm font-semibold">New official event</h3>
            {cities.ok && cities.data.total > OFFICIAL_EVENT_CITY_MAX ? (
              <p className="pb-2 text-xs text-foreground-muted">
                Only the first {OFFICIAL_EVENT_CITY_MAX} of {cities.data.total} supported cities are
                listed.
              </p>
            ) : null}
            <OfficialEventForm
              mode="create"
              csrfField={<CsrfField />}
              formats={rules.data.formats}
              cities={cities.ok ? cities.data.cities : []}
              titleMax={rules.data.limits.titleMaxLength}
              descriptionMax={rules.data.limits.descriptionMaxLength}
            />
          </>
        )}
      </Panel>
    </EventScreen>
  );
}
