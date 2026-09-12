/**
 * Trust & Safety ▸ Moderation Queue (`TS-1`, `TS-2`, feature map §38, §40).
 *
 * The case desk, plus the board of approval queues that are *not* cases.
 *
 * ## Two different kinds of work, on one screen, clearly separated
 *
 * A **case** is a report somebody filed, with a priority, a tier and an
 * enforcement ladder. An **approval queue** — business submissions, licence
 * verifications, the media pipeline — is work with no accusation in it, owned
 * by the module it belongs to and contributed to `/admin/moderation/queues`.
 * Merging them would put "approve this menu photograph" in the same list as
 * "this account is being reported for harassment".
 *
 * ## An empty queue list and an empty case list are different sentences
 *
 * `queues` says which desks this operator may work. Empty means the account has
 * no moderation grant at all, which is a role problem; a non-empty `queues`
 * with no cases means there is nothing to do, which is the state the platform
 * should normally be in. Saying "no results" for both would send somebody to
 * the wrong person.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button, Select } from '@jeiger/ui';
import {
  CASE_PRIORITIES,
  CASE_QUEUES,
  CASE_STATUSES,
  type CaseQueue,
  type CaseStatus,
} from '@jeiger/contracts';

import { CaseTable } from '@/components/trust/case-table';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { pageSummary } from '@/components/table';
import { listCases, moderationBoard } from '@/lib/server/trust';

export const metadata: Metadata = { title: 'Moderation Queue' };

export default async function ModerationQueuePage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const queue = CASE_QUEUES.find((value) => value === one(params['queue']));
  const status = CASE_STATUSES.find((value) => value === one(params['status']));
  const mine = one(params['mine']) === 'true';
  const includeClosed = one(params['includeClosed']) === 'true';

  const [cases, board] = await Promise.all([
    listCases({
      ...(queue === undefined ? {} : { queue: queue as CaseQueue }),
      ...(status === undefined ? {} : { status: status as CaseStatus }),
      mine,
      includeClosed,
    }),
    moderationBoard(),
  ]);

  return (
    <>
      <PageHeader
        title="Moderation Queue"
        description="Cases on the desks you may work, worst priority first and then oldest first. A case is a report somebody filed; the approval queues below are work with no accusation in them."
      />

      <Panel title="Filter">
        <form className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <Select
            name="queue"
            label="Desk"
            defaultValue={queue ?? ''}
            options={[
              { value: '', label: '— every desk you hold —' },
              ...CASE_QUEUES.map((value) => ({ value, label: value })),
            ]}
          />
          <Select
            name="status"
            label="Status"
            defaultValue={status ?? ''}
            options={[
              { value: '', label: '— any —' },
              ...CASE_STATUSES.map((value) => ({ value, label: value })),
            ]}
          />
          <Select
            name="mine"
            label="Assignment"
            defaultValue={mine ? 'true' : ''}
            options={[
              { value: '', label: 'everyone’s' },
              { value: 'true', label: 'assigned to me' },
            ]}
          />
          <Select
            name="includeClosed"
            label="Closed cases"
            defaultValue={includeClosed ? 'true' : ''}
            options={[
              { value: '', label: 'hidden' },
              { value: 'true', label: 'included' },
            ]}
          />
          <Button type="submit" variant="secondary">
            Filter
          </Button>
        </form>
      </Panel>

      <Panel
        title="Cases"
        description={
          cases.ok
            ? `${pageSummary(cases.data.items.length, cases.data.total, 'cases')} Desks: ${
                cases.data.queues.length === 0 ? 'none' : cases.data.queues.join(', ')
              }.`
            : undefined
        }
      >
        {cases.ok ? (
          cases.data.queues.length === 0 ? (
            <EmptyNotice>
              You hold no moderation desk. <span className="font-mono">permission.case.read</span>{' '}
              lets you open this console; which cases you may <em>work</em> is decided per desk by{' '}
              <span className="font-mono">CASE_QUEUE_PERMISSION</span>, and your account matches
              none of them. That is a role grant rather than a bug — ask for the desk you need.
            </EmptyNotice>
          ) : (
            <CaseTable
              cases={cases.data.items}
              caption="Open cases on your desks, worst priority first and then oldest first."
              empty={
                includeClosed
                  ? 'No cases match that filter.'
                  : 'Nothing is waiting on your desks. That is the state the platform should normally be in — tick “closed cases” to see what was decided.'
              }
            />
          )
        ) : (
          <ReadNotice reason={cases.reason} />
        )}
      </Panel>

      <Panel
        title="Approval queues"
        description="Work that is not a case: submissions, verifications and the media pipeline, each reported by the module that owns it."
      >
        {board.ok ? (
          board.data.length === 0 ? (
            <EmptyNotice>No module has contributed a queue.</EmptyNotice>
          ) : (
            <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {board.data.map((row) => (
                <li key={row.queue}>
                  <Link
                    href={row.path as Route}
                    className="flex items-center justify-between gap-3 rounded-card border border-border p-3 hover:bg-surface-muted"
                  >
                    <span className="min-w-0">
                      <span className="block font-medium">{row.label}</span>
                      <span className="block font-mono text-xs text-foreground-subtle">
                        {row.queue}
                      </span>
                    </span>
                    {row.pending === null ? (
                      /*
                       * `null` is a contributor that could not answer, not a
                       * zero. A to-do list that silently omits work is worse
                       * than one that says a section is broken.
                       */
                      <Badge mono size="sm" tone="danger" title={row.error ?? undefined}>
                        unknown
                      </Badge>
                    ) : (
                      <Badge mono size="sm" tone={row.pending > 0 ? 'warning' : 'neutral'}>
                        {row.pending}
                      </Badge>
                    )}
                  </Link>
                </li>
              ))}
            </ul>
          )
        ) : (
          <ReadNotice reason={board.reason} />
        )}
      </Panel>

      <Panel title="How a case is prioritised">
        <p className="text-sm text-foreground-muted">
          {CASE_PRIORITIES.join(' › ')} — worst first, then oldest first, so nothing starves. A case
          escalated to a higher tier goes back to its queue with the assignee cleared, and{' '}
          <span className="font-mono">trust.case_max_tier</span> bounds that: escalating at the top
          is refused, because a case that can always be escalated is a case that is never decided.
        </p>
      </Panel>
    </>
  );
}

function one(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  return first === undefined || first.length === 0 ? undefined : first;
}
