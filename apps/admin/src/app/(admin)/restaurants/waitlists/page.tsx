/**
 * Restaurants ▸ Waitlists (`RST-1`; feature map §22 row "Waitlist": "AI wait
 * model, realtime service, SMS templates, timeout rules"; P95 · TASK-095).
 *
 * `GET /admin/restaurant/waitlists` — every walk-in party, newest first — and
 * the `waitlist.*` rows. The quoted wait says whether a model or the heuristic
 * produced it (`quotedSource`); the model is asked once, at the join, with
 * numbers only, and falls back to the heuristic (PRD §12 q539).
 */

import type { Metadata } from 'next';
import { Badge, Button, Input, Select } from '@jeiger/ui';
import { WAITLIST_STATUSES } from '@jeiger/contracts';

import { SettingsScreen } from '@/components/config/settings-screen';
import { EditorLink, Facts, Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { Pager, one } from '@/components/pager';
import { DataTable, Dash, pageSummary } from '@/components/table';
import { offsetOf } from '@/lib/page-queues';
import { can } from '@/lib/operator';
import { RESTAURANT_CONSOLES } from '@/lib/restaurant-consoles';
import { listConfig } from '@/lib/server/config';
import {
  listWaitlistParties,
  RESTAURANT_PAGE_SIZE,
  restaurantRules,
} from '@/lib/server/restaurant';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Waitlists' };

const PATH = '/restaurants/waitlists';

export default async function RestaurantWaitlistsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const status = WAITLIST_STATUSES.find((value) => value === one(params['status']));
  const businessId = one(params['businessId'])?.trim() || undefined;
  const offset = offsetOf(one(params['offset']));
  const [session, parties, rules, settings] = await Promise.all([
    currentSession(),
    listWaitlistParties({ status, businessId, offset }),
    restaurantRules(),
    listConfig(),
  ]);

  return (
    <>
      <PageHeader
        title="Waitlists"
        description="Walk-in parties waiting for a table at every restaurant, and the rules for how long a table is held for them. Read-only."
      />
      <Panel
        title="Parties"
        description={
          parties.ok
            ? pageSummary(parties.data.items.length, parties.data.total, 'parties')
            : undefined
        }
        actions={
          <form className="flex items-end gap-2">
            <Select
              name="status"
              label="Status"
              defaultValue={status ?? ''}
              options={[
                { value: '', label: '— any —' },
                ...WAITLIST_STATUSES.map((value) => ({ value, label: value })),
              ]}
            />
            <Input name="businessId" label="Restaurant" defaultValue={businessId ?? ''} mono />
            <Button type="submit" size="sm" variant="secondary">
              Filter
            </Button>
          </form>
        }
      >
        {parties.ok ? (
          <>
            <DataTable
              caption="Waitlist parties, newest first"
              empty={
                status === undefined && businessId === undefined
                  ? 'Nobody has joined a waitlist yet.'
                  : 'No party matched that filter.'
              }
              columns={[
                { key: 'restaurant', header: 'Restaurant' },
                { key: 'guest', header: 'Guest' },
                { key: 'party', header: 'Party', numeric: true },
                { key: 'status', header: 'Status' },
                { key: 'quoted', header: 'Quoted wait', numeric: true },
                { key: 'source', header: 'From', mono: true },
                { key: 'joined', header: 'Joined (UTC)', mono: true },
              ]}
              rows={parties.data.items.map((party) => ({
                key: party.id,
                cells: {
                  restaurant: party.businessName,
                  guest: party.guestName ?? <Dash />,
                  party: party.partySize,
                  status: (
                    <Badge mono size="sm">
                      {party.status}
                    </Badge>
                  ),
                  quoted:
                    party.quotedWaitMinutes === null ? (
                      <Dash />
                    ) : (
                      `${party.quotedWaitMinutes} min${party.quotedSource === null ? '' : ` (${party.quotedSource})`}`
                    ),
                  source: party.source,
                  joined: party.joinedAt.slice(0, 16).replace('T', ' '),
                },
              }))}
            />
            <Pager
              path={PATH}
              params={{ status, businessId }}
              offset={offset}
              shown={parties.data.items.length}
              total={parties.data.total}
              pageSize={RESTAURANT_PAGE_SIZE}
            />
          </>
        ) : (
          <ReadNotice reason={parties.reason} />
        )}
      </Panel>

      <Panel title="Waitlist rules in force" description="Global; a region row overrides it there.">
        {rules.ok ? (
          <>
            <Facts
              items={[
                ['Parties waiting, at most', String(rules.data.waitlist.maxParties)],
                ['A called party has', `${rules.data.waitlist.claimWindowMinutes} minutes`],
                ['A status link lasts', `${rules.data.waitlist.statusLinkHours} hours`],
                [
                  'Heuristic per party',
                  `${rules.data.waitlist.estimateRules.defaultMinutesPerParty} minutes`,
                ],
                ['Model prompt', rules.data.waitlist.estimatePromptKey],
                ['Model bound', `${rules.data.waitlist.estimateTimeoutMs} ms`],
              ]}
            />
            <p className="pt-3 text-sm text-foreground-muted">
              The model&rsquo;s prompt is edited at{' '}
              <EditorLink href="/ai/models-prompts">AI ▸ Models/Prompts</EditorLink>; with it
              unregistered, every quote is the heuristic. The whole waitlist is behind the{' '}
              <Key>{rules.data.flagKey}</Key> flag, and a guest&rsquo;s status page is polled rather
              than pushed (PRD §12 q540).
            </p>
          </>
        ) : (
          <ReadNotice reason={rules.reason} />
        )}
      </Panel>

      <SettingsScreen
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
        keys={RESTAURANT_CONSOLES.waitlists.keys}
        emptyMessage="The waitlist rows are not in the catalogue this API serves."
      />
    </>
  );
}
