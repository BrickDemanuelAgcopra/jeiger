/**
 * The Dashboard (feature map §40 ▸ Dashboard).
 *
 * ## It reports what the platform can answer, and names what it cannot
 *
 * There is no analytics module yet — TASK-089 builds it — so the tiles here are
 * the things something already computes: the four store health indicators, the
 * flag catalogue's split, the number of configuration keys carrying an
 * override, the moderation queue depths, and the most recent admin actions.
 *
 * A tile reading "12,480 active users" would be a number nobody computes. The
 * two tiles that would need one say so instead, which is the difference between
 * a dashboard that is incomplete and a dashboard that is wrong.
 *
 * ## Each tile is read independently, in parallel, and may fail alone
 *
 * A Read-only Auditor holds `permission.config.read` and `permission.audit.read`
 * but not `permission.case.read`, so their moderation tile is legitimately
 * refused. `Promise.all` over five reads that each answer a reason rather than
 * throwing is what lets the page render the other four — see
 * `lib/server/read.ts`.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge } from '@jeiger/ui';

import { AuditTable } from '@/components/audit/audit-table';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { AUDIT_PAGE_SIZE, auditPage } from '@/lib/server/audit';
import { listConfig } from '@/lib/server/config';
import { configTotals, flagTotals, moderationQueues } from '@/lib/server/dashboard';
import { listFlags } from '@/lib/server/flags';
import { readiness } from '@/lib/server/health';

export const metadata: Metadata = { title: 'Dashboard' };

/** How many audit rows the "recent activity" panel shows. */
const RECENT_ACTIVITY = 8;

export default async function DashboardPage(): Promise<React.JSX.Element> {
  const [health, flags, config, queues, audit] = await Promise.all([
    readiness(),
    listFlags(),
    listConfig(),
    moderationQueues(),
    auditPage({ limit: RECENT_ACTIVITY }),
  ]);

  return (
    <>
      <PageHeader
        title="Dashboard"
        description="What the platform can currently answer about itself. Sections that need the analytics module are named rather than mocked."
      />

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel
          title="Data stores"
          description="The four indicators /health/ready checks, concurrently."
        >
          {health.kind === 'unreachable' ? (
            <output className="block text-sm text-foreground-muted">
              The API did not answer, which says nothing about whether the stores are up. Check that
              <code className="mx-1 font-mono">api-core</code> is running.
            </output>
          ) : (
            <ul className="space-y-2">
              {health.indicators.map((indicator) => (
                <li
                  key={indicator.name}
                  className="flex items-center justify-between gap-3 text-sm"
                >
                  <span className="font-mono">{indicator.name}</span>
                  <Badge tone={indicator.status === 'up' ? 'success' : 'danger'} mono size="sm">
                    {indicator.status}
                  </Badge>
                </li>
              ))}
              {health.indicators.length === 0 ? (
                <EmptyNotice>The probe answered with no indicators.</EmptyNotice>
              ) : null}
            </ul>
          )}
        </Panel>

        <Panel
          title="Feature flags"
          description="States as they stand. A flag with no row resolves off, which is not the same as one somebody turned off."
          actions={
            <Link
              className="text-sm text-link underline underline-offset-2"
              href="/system/feature-flags"
            >
              Manage
            </Link>
          }
        >
          {flags.ok ? (
            <Counts
              rows={[
                ['Catalogued', flagTotals(flags.data).catalogued],
                ['With a stored decision', flagTotals(flags.data).stored],
                ['On for everyone', flagTotals(flags.data).enabled],
                ['On for some (beta or rollout)', flagTotals(flags.data).partial],
              ]}
            />
          ) : (
            <ReadNotice reason={flags.reason} />
          )}
        </Panel>

        <Panel
          title="Configuration"
          description="Product rules as rows, resolving brand > plan > region > global."
          actions={
            <Link
              className="text-sm text-link underline underline-offset-2"
              href="/system/global-settings"
            >
              Edit
            </Link>
          }
        >
          {config.ok ? (
            <>
              <Counts
                rows={[
                  ['Catalogued keys', configTotals(config.data).catalogued],
                  ['With an override', configTotals(config.data).overridden],
                  ['Awaiting a value', configTotals(config.data).awaitingValue],
                ]}
              />
              {configTotals(config.data).awaitingValue > 0 ? (
                <p role="alert" className="mt-3 text-sm text-danger">
                  A key with no catalogued default and no row throws when it is read. Those are
                  features that will fail the first time somebody reaches them.
                </p>
              ) : null}
            </>
          ) : (
            <ReadNotice reason={config.reason} />
          )}
        </Panel>

        <Panel
          title="Moderation"
          description="Pending work per queue, as each queue's own module reports it."
        >
          {queues.ok ? (
            queues.data.length === 0 ? (
              <EmptyNotice>No queue is registered yet.</EmptyNotice>
            ) : (
              <Counts
                rows={queues.data.map((queue) => [
                  queue.label,
                  // `null` means the queue could not answer, which is a
                  // different fact from an empty queue and must not read as
                  // zero.
                  queue.pending ?? '—',
                ])}
              />
            )
          ) : (
            <ReadNotice reason={queues.reason} />
          )}
        </Panel>
      </div>

      <Panel
        title="Recent admin activity"
        description="The append-only log, newest first."
        actions={
          <Link
            className="text-sm text-link underline underline-offset-2"
            href="/system/audit-logs"
          >
            Open the audit log
          </Link>
        }
      >
        {audit.ok ? (
          audit.data.items.length === 0 ? (
            <EmptyNotice>Nothing has been changed through an admin route yet.</EmptyNotice>
          ) : (
            <AuditTable entries={audit.data.items} />
          )
        ) : (
          <ReadNotice reason={audit.reason} />
        )}
      </Panel>

      <Panel title="Usage and revenue" description="Feature map §40 ▸ Analytics, §40 ▸ Money.">
        <p className="text-sm text-foreground-muted">
          Active accounts, events created, RPS matches played and revenue by stream all need read
          models the <span className="font-mono">analytics</span> module builds in{' '}
          <span className="font-mono">TASK-089c</span>. Nothing computes them today, so nothing is
          shown — a tile with an invented number would be worse than this sentence.
        </p>
      </Panel>

      <p className="text-xs text-foreground-subtle">
        Audit rows shown here are capped at {AUDIT_PAGE_SIZE} per page on the full log.
      </p>
    </>
  );
}

/** A two-column list of counts. The shape four tiles share. */
function Counts({
  rows,
}: {
  readonly rows: readonly (readonly [string, number | string])[];
}): React.JSX.Element {
  return (
    <dl className="space-y-2">
      {rows.map(([label, value]) => (
        <div key={label} className="flex items-baseline justify-between gap-3 text-sm">
          <dt className="text-foreground-muted">{label}</dt>
          <dd className="font-mono tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
