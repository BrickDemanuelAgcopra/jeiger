/**
 * The Dashboard (feature map §40 ▸ Dashboard).
 *
 * ## It reports what the platform can answer, and names what it cannot
 *
 * The tiles are the things something already computes: the four store health
 * indicators, the flag catalogue's split, the number of configuration keys
 * carrying an override, the moderation queue depths, the most recent admin
 * actions — and, since P89 · TASK-089c, **usage and revenue** from the
 * analytics read models: monthly active accounts, new accounts, events created,
 * Rock-Paper-Scissors games decided and net revenue per currency over the last
 * 30 UTC days. Each is the Platform or Events & RPS console's own figure; a
 * figure nothing measured is a dash and a sentence, never a zero (P85e), and
 * money is never summed across currencies.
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
import { connection } from 'next/server';
import { Badge } from '@jeiger/ui';
import {
  ANALYTICS_DEFAULT_RANGE_PRESET,
  analyticsRangeOf,
  formatAnalyticsTotal,
  type AnalyticsDashboardResponse,
} from '@jeiger/contracts';

import { AuditTable } from '@/components/audit/audit-table';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { adminDashboard } from '@/lib/server/analytics';
import { AUDIT_PAGE_SIZE, auditPage } from '@/lib/server/audit';
import { listConfig } from '@/lib/server/config';
import { configTotals, flagTotals, moderationQueues } from '@/lib/server/dashboard';
import { listFlags } from '@/lib/server/flags';
import { readiness } from '@/lib/server/health';
import type { ReadResult } from '@/lib/server/read';

export const metadata: Metadata = { title: 'Dashboard' };

/** How many audit rows the "recent activity" panel shows. */
const RECENT_ACTIVITY = 8;

export default async function DashboardPage(): Promise<React.JSX.Element> {
  // The range ends yesterday, so it depends on the request's clock: opt out of
  // prerendering before reading it.
  await connection();
  const usageRange = analyticsRangeOf(ANALYTICS_DEFAULT_RANGE_PRESET, new Date());
  const [health, flags, config, queues, audit, platform, eventsRps] = await Promise.all([
    readiness(),
    listFlags(),
    listConfig(),
    moderationQueues(),
    auditPage({ limit: RECENT_ACTIVITY }),
    adminDashboard('platform', usageRange),
    adminDashboard('events-rps', usageRange),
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

      <UsageAndRevenue platform={platform} eventsRps={eventsRps} />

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

/** The metrics the Dashboard shows, each with the console it links to. */
const USAGE_TILES = [
  { metric: 'users.mau', label: 'Monthly active accounts (estimate)', from: 'platform' },
  { metric: 'users.registered', label: 'New accounts', from: 'platform' },
  { metric: 'events.created', label: 'Events created', from: 'platform' },
  { metric: 'rps.games_decided', label: 'RPS games decided', from: 'events-rps' },
  { metric: 'revenue.net', label: 'Net revenue', from: 'platform' },
] as const;

/**
 * §40 ▸ Dashboard's usage and revenue: five figures from two consoles' read
 * models. A read the session may not make is a notice, like every tile here.
 */
function UsageAndRevenue({
  platform,
  eventsRps,
}: {
  readonly platform: ReadResult<AnalyticsDashboardResponse>;
  readonly eventsRps: ReadResult<AnalyticsDashboardResponse>;
}): React.JSX.Element {
  const reads = { platform, 'events-rps': eventsRps } as const;
  const failed = [platform, eventsRps].find((read) => !read.ok);
  return (
    <Panel
      title="Usage and revenue"
      description="The last 30 UTC days, from the analytics read models (Feature map §40 ▸ Analytics). A dash is a figure nothing has measured yet, never a zero; money is per currency."
      actions={
        <Link className="text-sm text-link underline underline-offset-2" href="/analytics/platform">
          Open Analytics
        </Link>
      }
    >
      {failed !== undefined && !failed.ok ? (
        <ReadNotice reason={failed.reason} />
      ) : (
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5" data-testid="usage-and-revenue">
          {USAGE_TILES.flatMap((tile) => {
            const read = reads[tile.from];
            const series = read.ok
              ? read.data.metrics.filter((entry) => entry.metric === tile.metric)
              : [];
            const shown = series.length === 0 ? [undefined] : series;
            return shown.map((entry) => {
              const text = entry === undefined ? null : formatAnalyticsTotal(entry, 'en');
              const label =
                entry?.currency === null || entry === undefined
                  ? tile.label
                  : `${tile.label} (${entry.currency})`;
              return (
                <div key={`${tile.metric}:${entry?.currency ?? ''}`} data-metric={tile.metric}>
                  <dt className="text-xs text-foreground-muted">{label}</dt>
                  <dd className="font-mono text-lg tabular-nums">{text ?? '—'}</dd>
                  {text === null ? (
                    <dd className="text-xs text-foreground-subtle">Not measured yet</dd>
                  ) : null}
                </div>
              );
            });
          })}
        </dl>
      )}
    </Panel>
  );
}
