/**
 * A list of cases, as the queue and the appeals desk both render it.
 *
 * Worst priority first, then oldest first — the API's order, preserved. A
 * console that re-sorted would be a console whose first row is not the one the
 * queue says to work next.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { Badge } from '@jeiger/ui';
import type { CasePriority } from '@jeiger/contracts';

import { DataTable, type Column } from '@/components/table';
import type { AdminCase } from '@/lib/server/trust';

const COLUMNS = [
  { key: 'priority', header: 'Priority' },
  { key: 'subject', header: 'Subject' },
  { key: 'queue', header: 'Desk', mono: true },
  { key: 'status', header: 'Status' },
  { key: 'reports', header: 'Reports', numeric: true },
  { key: 'assignee', header: 'Assignee', mono: true },
  { key: 'opened', header: 'Opened', mono: true },
] as const satisfies readonly Column<string>[];

export function CaseTable({
  cases,
  caption,
  empty,
}: {
  readonly cases: readonly AdminCase[];
  readonly caption: string;
  readonly empty: React.ReactNode;
}): React.JSX.Element {
  return (
    <DataTable
      caption={caption}
      columns={COLUMNS}
      empty={empty}
      rows={cases.map((row) => ({
        key: row.id,
        cells: {
          priority: (
            <Badge mono size="sm" tone={priorityTone(row.priority)}>
              {row.priority}
            </Badge>
          ),
          subject: (
            <Link
              className="text-link underline underline-offset-2 font-mono text-xs"
              href={`/trust-safety/moderation-queue/${row.id}` as Route}
            >
              {row.entityType} {row.entityId.slice(0, 8)}
            </Link>
          ),
          queue: row.queue,
          status: (
            <span className="flex flex-wrap items-center gap-1.5">
              <Badge mono size="sm">
                {row.status}
              </Badge>
              {row.tier > 1 ? <Badge mono size="sm">{`tier ${row.tier}`}</Badge> : null}
              {row.appealStatus === 'none' ? null : (
                <Badge mono size="sm" tone="warning">
                  {`appeal ${row.appealStatus}`}
                </Badge>
              )}
            </span>
          ),
          reports: row.reportCount,
          assignee:
            row.assigneeId === null ? (
              <span className="text-foreground-subtle">unassigned</span>
            ) : (
              row.assigneeId.slice(0, 8)
            ),
          opened: row.createdAt.slice(0, 16).replace('T', ' '),
        },
      }))}
    />
  );
}

/**
 * The colour a priority carries.
 *
 * `CASE_PRIORITY_RANK` orders them; this is only the rendering, and it is
 * deliberately conservative — `urgent` is the only one that gets the alarm
 * colour, because a table where every row is red is a table nobody triages.
 */
function priorityTone(priority: CasePriority): 'danger' | 'warning' | 'neutral' {
  if (priority === 'urgent') return 'danger';
  if (priority === 'high') return 'warning';
  return 'neutral';
}
