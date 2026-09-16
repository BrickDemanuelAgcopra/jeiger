/**
 * Events ▸ Cost-Share Proposals (`CS-1`..`CS-7`, `CS-9`; feature map §12, §40).
 *
 * Two things on one screen, and they belong together: the **negotiations**, and
 * the **catalogue** that decides which schemes a negotiation can use. §40 gives
 * the scheme editor no node of its own, and inventing one would break the test
 * that compares `lib/nav.ts` to the document — so it goes where its effect is
 * visible.
 *
 * ## `CS-9`'s tables, not its charts
 *
 * > "Admin visualization: events by type, acceptance rate, counter-proposal
 * > rate, revenue, RPS outcomes"
 *
 * An acceptance rate is `Accepted / participants` and a counter-proposal rate
 * is `CounterProposed / participants`. Both are countable from the four numbers
 * on every row here, so this screen is `CS-9`'s data and **TASK-089** is its
 * analytics — a rollup computed here would be a second one, staler than the
 * read model P89 builds.
 *
 * ## Rounds used is per participant, not per event
 *
 * PDD §8.2 bounds the loop **per participant**, so an event with two
 * participants who have each countered once is at round 1. Counting rows would
 * tell an operator a negotiation was further along than it is, and closer to
 * the ceiling than it is.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button, Select } from '@jeiger/ui';
import { COST_SHARE_EVENT_TYPES, EVENT_STATES, type EventState } from '@jeiger/contracts';

import { SchemeRow } from '@/components/community/scheme-editor';
import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, Dash, pageSummary } from '@/components/table';
import { can } from '@/lib/operator';
import { listCostShareSchemes, listProposals } from '@/lib/server/community';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Cost-Share Proposals' };

export default async function CostShareProposalsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const state = EVENT_STATES.find((value) => value === one(params['state']));
  const type = COST_SHARE_EVENT_TYPES.find((value) => value === one(params['type']));

  const [session, proposals, schemes] = await Promise.all([
    currentSession(),
    listProposals({
      ...(state === undefined ? {} : { state: state as EventState }),
      ...(type === undefined ? {} : { type }),
    }),
    listCostShareSchemes(),
  ]);

  const canEditSchemes = session !== undefined && can(session, 'permission.config.edit');

  return (
    <>
      <PageHeader
        title="Cost-share proposals"
        description="Every negotiation, and the catalogue of schemes they can use. The four counts on each row are what an acceptance or counter-proposal rate is computed from — the charts themselves are Analytics’, which owns the read model."
      />

      <Panel
        title="Negotiations"
        description={
          proposals.ok
            ? pageSummary(
                proposals.data.items.length,
                proposals.data.total,
                'negotiations on this page',
              )
            : undefined
        }
        actions={
          <form className="flex items-end gap-2">
            <Select
              name="state"
              label="State"
              defaultValue={state ?? ''}
              options={[
                { value: '', label: '— any —' },
                ...EVENT_STATES.map((value) => ({ value, label: value })),
              ]}
            />
            <Select
              name="type"
              label="Kind"
              defaultValue={type ?? ''}
              options={[
                { value: '', label: 'meetup and date' },
                ...COST_SHARE_EVENT_TYPES.map((value) => ({ value, label: value })),
              ]}
            />
            <Button type="submit" size="sm" variant="secondary">
              Filter
            </Button>
          </form>
        }
      >
        {proposals.ok ? (
          <DataTable
            caption="Cost-share negotiations, with their scheme, state and participant counts"
            columns={[
              { key: 'event', header: 'Event' },
              { key: 'state', header: 'State' },
              { key: 'scheme', header: 'Scheme' },
              { key: 'rounds', header: 'Rounds', numeric: true },
              { key: 'counts', header: 'Participants' },
              { key: 'expires', header: 'Invitations expire', mono: true },
            ]}
            rows={proposals.data.items.map((proposal) => ({
              key: proposal.eventId,
              cells: {
                event: (
                  <Link
                    href={`/events/cost-share-proposals/${proposal.eventId}` as Route}
                    className="font-medium underline-offset-2 hover:underline"
                  >
                    {proposal.eventTitle ?? 'untitled'}
                  </Link>
                ),
                state: (
                  <Badge tone={proposal.state === 'Confirmed' ? 'success' : 'warning'}>
                    {proposal.state}
                  </Badge>
                ),
                scheme:
                  proposal.scheme === null ? (
                    <span className="text-foreground-muted">not chosen</span>
                  ) : (
                    <span className="font-mono text-xs">{proposal.scheme}</span>
                  ),
                rounds:
                  proposal.maxRounds === null
                    ? proposal.roundsUsed
                    : `${String(proposal.roundsUsed)} / ${String(proposal.maxRounds)}`,
                counts: <Counts counts={proposal.counts} />,
                expires: proposal.inviteExpiresAt?.slice(0, 16).replace('T', ' ') ?? <Dash />,
              },
            }))}
            empty={
              state === undefined && type === undefined
                ? 'No cost share has been sent. A negotiation exists once an organizer chooses a scheme and sends the invitations.'
                : 'No negotiation matched that filter.'
            }
          />
        ) : (
          <ReadNotice reason={proposals.reason} />
        )}
      </Panel>

      <Panel
        title="Scheme catalogue"
        description="Which schemes are offered, where, and behind which capability. Unticking “offered” here changes what an organizer is shown on the event form — the same rows are what the form asks for, so there is no second catalogue to keep in step."
      >
        {schemes.ok ? (
          schemes.data.items.length === 0 ? (
            <EmptyNotice>
              The catalogue has no rows, which means the seed has not run. The five codes are PDD
              §8.3’s and are seeded rather than created here.
            </EmptyNotice>
          ) : (
            <div>
              {schemes.data.items.map((scheme) => (
                <SchemeRow
                  key={scheme.id}
                  scheme={scheme}
                  canEdit={canEditSchemes}
                  csrfField={<CsrfField />}
                />
              ))}
              {canEditSchemes ? null : (
                <p className="mt-4 text-sm text-foreground-muted">
                  Editing a scheme needs{' '}
                  <span className="font-mono">permission.config.edit</span>: a scheme row is a
                  product rule like a config row, which is a different decision from reading the
                  negotiations above.
                </p>
              )}
            </div>
          )
        ) : (
          <ReadNotice reason={schemes.reason} />
        )}

        <p className="mt-4 text-sm text-foreground-muted">
          The percentage steps a custom split must land on are{' '}
          <span className="font-mono">costshare.pct_steps</span>, and the round ceiling is{' '}
          <span className="font-mono">event.counter_proposal_max_rounds</span> — both{' '}
          <span className="font-mono">config</span> rows on{' '}
          <Link href="/system/global-settings" className="underline underline-offset-2">
            System ▸ Global Settings
          </Link>
          , resolvable per brand, plan or region. Which plans carry a scheme’s capability is{' '}
          <Link href="/subscriptions/entitlements" className="underline underline-offset-2">
            Subscriptions ▸ Entitlements
          </Link>
          : no row here names a plan.
        </p>
      </Panel>
    </>
  );
}

/** The four PDD §8.1 participant statuses, as one cell. */
function Counts({
  counts,
}: {
  readonly counts: Readonly<Record<string, number>>;
}): React.JSX.Element {
  const total = Object.values(counts).reduce((sum, value) => sum + value, 0);
  if (total === 0) return <span className="text-foreground-muted">none</span>;
  return (
    <span className="flex flex-wrap gap-1">
      {Object.entries(counts)
        .filter(([, value]) => value > 0)
        .map(([status, value]) => (
          <Badge key={status} size="sm" tone={status === 'Accepted' ? 'success' : 'neutral'}>
            {status} {value}
          </Badge>
        ))}
    </span>
  );
}

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
