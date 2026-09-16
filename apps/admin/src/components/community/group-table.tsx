/**
 * The groups table, shared by *All*, *Pending Approval* and *Private*.
 *
 * The three §40 screens differ only in their filter, so they differ only in
 * what they pass here. Three copies of a seven-column table is three places for
 * the policy-scan column to be forgotten on the one screen where a reviewer
 * needs it most.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { Badge } from '@jeiger/ui';
import type { AdminGroup } from '@jeiger/contracts';

import { DataTable, Dash, type Row } from '@/components/table';

const COLUMNS = [
  { key: 'name', header: 'Group' },
  { key: 'status', header: 'Status' },
  { key: 'visibility', header: 'Privacy' },
  { key: 'members', header: 'Members', numeric: true },
  { key: 'findings', header: 'Review evidence' },
  { key: 'created', header: 'Created', mono: true },
] as const;

type Key = (typeof COLUMNS)[number]['key'];

/** Amber for anything waiting on a person, red for anything stopped. */
function statusTone(status: AdminGroup['status']): 'neutral' | 'warning' | 'danger' | 'success' {
  if (status === 'pending') return 'warning';
  if (status === 'suspended' || status === 'rejected') return 'danger';
  if (status === 'approved') return 'success';
  return 'neutral';
}

export function GroupTable({
  groups,
  caption,
  empty,
}: {
  readonly groups: readonly AdminGroup[];
  readonly caption: string;
  readonly empty: React.ReactNode;
}): React.JSX.Element {
  const rows: Row<Key>[] = groups.map((group) => ({
    key: group.id,
    cells: {
      name: (
        <Link
          href={`/groups/all/${group.id}` as Route}
          className="font-medium underline-offset-2 hover:underline"
        >
          {group.name}
        </Link>
      ),
      status: <Badge tone={statusTone(group.status)}>{group.status}</Badge>,
      visibility:
        group.visibility === 'private' ? (
          <Badge tone="neutral">
            private{group.privacyLocked ? ' · locked' : ''}
          </Badge>
        ) : (
          'public'
        ),
      /*
       * `null` is not zero. §10's privacy rules withhold the member count from
       * a viewer who may not see the list, and rendering that as `0` would tell
       * an operator the group is empty.
       */
      members: group.memberCount === null ? <Dash /> : group.memberCount,
      findings: <Evidence group={group} />,
      created: group.createdAt.slice(0, 10),
    },
  }));

  return <DataTable caption={caption} columns={COLUMNS} rows={rows} empty={empty} />;
}

/**
 * What the policy scan and the duplicate detector found, in one cell.
 *
 * "Clean" rather than an empty cell: a blank where evidence would go reads as
 * "not scanned", and a reviewer needs to tell that from "scanned, nothing
 * found".
 */
function Evidence({ group }: { readonly group: AdminGroup }): React.JSX.Element {
  const parts: React.ReactNode[] = [];
  if (group.policyFindings.length > 0) {
    parts.push(
      <Badge key="policy" tone="warning">
        {group.policyFindings.length} policy
      </Badge>,
    );
  }
  if (group.duplicateOfId !== null) {
    parts.push(
      <Badge key="duplicate" tone="warning">
        duplicate
        {group.duplicateScore === null ? '' : ` ${Math.round(group.duplicateScore * 100)}%`}
      </Badge>,
    );
  }
  if (parts.length === 0) {
    return <span className="text-foreground-muted">clean</span>;
  }
  return <span className="flex flex-wrap gap-1">{parts}</span>;
}
