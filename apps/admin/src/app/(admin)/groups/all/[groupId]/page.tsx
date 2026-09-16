/**
 * One group: the evidence a decision is made from, who runs it, and §10's three
 * administrative decisions (`GRP-1`, `GRP-2`, feature map §10, §40).
 *
 * ## The decisions are here rather than on the queue, on purpose
 *
 * §10's approval workflow is "policy scan, duplicate detection, flagged
 * keywords, reviewer notes" — a reviewer is meant to read them. Approving from
 * a list of rows would be approving without reading, which is the one thing the
 * findings exist to prevent.
 *
 * ## The role holders are read and not edited
 *
 * §10 gives "Assign" to the Business/Organizer column and the Super Admin
 * column the *matrix*, which is `/system/roles-permissions`. Taking a group off
 * somebody is the **transfer**, which moves the `group.primary_organizer` role
 * and the column together; a grant form here would be a second way to mint an
 * owner and would make the transfer decorative.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { Badge } from '@jeiger/ui';

import {
  GroupDecisionForm,
  GroupStatusForm,
  GroupTransferForm,
} from '@/components/community/group-decisions';
import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, Dash } from '@/components/table';
import { can } from '@/lib/operator';
import { groupRoleHolders, readGroup } from '@/lib/server/community';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Group' };

export default async function GroupDetailPage({
  params,
}: {
  readonly params: Promise<{ readonly groupId: string }>;
}): Promise<React.JSX.Element> {
  const { groupId } = await params;
  const [session, group, holders] = await Promise.all([
    currentSession(),
    readGroup(groupId),
    groupRoleHolders(groupId),
  ]);

  if (!group.ok && group.reason === 'not_found') notFound();

  const canManage = session !== undefined && can(session, 'permission.community.manage');

  return (
    <>
      <PageHeader
        title={group.ok ? group.data.name : 'Group'}
        description={
          group.ok ? (
            <>
              <span className="font-mono">{group.data.slug}</span>{' '}
              <Badge tone={group.data.status === 'pending' ? 'warning' : 'neutral'}>
                {group.data.status}
              </Badge>{' '}
              <Badge tone="neutral">{group.data.visibility}</Badge>
            </>
          ) : undefined
        }
      />

      {group.ok ? (
        <>
          <Panel
            title="Review evidence"
            description="What the policy scan and the duplicate detector found when this group was submitted, and the decision if one has been made."
          >
            <dl className="grid gap-3 sm:grid-cols-2">
              <Fact label="Duplicate of">
                {group.data.duplicateOfId === null ? (
                  <Dash />
                ) : (
                  <Link
                    href={`/groups/all/${group.data.duplicateOfId}` as Route}
                    className="font-mono text-xs underline-offset-2 hover:underline"
                  >
                    {group.data.duplicateOfId}
                  </Link>
                )}
              </Fact>
              <Fact label="Duplicate score">
                {group.data.duplicateScore === null ? (
                  <Dash />
                ) : (
                  `${String(Math.round(group.data.duplicateScore * 100))}%`
                )}
              </Fact>
              <Fact label="Decision note">{group.data.decisionNote ?? <Dash />}</Fact>
              <Fact label="Decided at">{group.data.decidedAt ?? <Dash />}</Fact>
            </dl>

            <div className="mt-4">
              {group.data.policyFindings.length === 0 ? (
                <EmptyNotice>
                  The policy scan found nothing. That is not the same as &ldquo;not
                  scanned&rdquo;: every submission is scanned, and a clean result is recorded as
                  one.
                </EmptyNotice>
              ) : (
                <DataTable
                  caption="What the policy scan found in this group’s submission"
                  columns={[
                    { key: 'kind', header: 'Finding' },
                    { key: 'detail', header: 'Detail' },
                  ]}
                  rows={group.data.policyFindings.map((finding, index) => ({
                    key: `${finding.kind}-${String(index)}`,
                    cells: {
                      kind: <Badge tone="warning">{finding.kind}</Badge>,
                      detail: <span className="text-sm">{JSON.stringify(finding)}</span>,
                    },
                  }))}
                  empty="Nothing."
                />
              )}
            </div>
          </Panel>

          <Panel
            title="Organizer roles"
            description="Who holds a role at this group. Read-only here: assigning one is the organizers’ own decision at their own scope, and taking the group off somebody is the transfer below, which moves the role and the column together."
          >
            {holders.ok ? (
              <DataTable
                caption="Accounts holding an organizer role at this group"
                columns={[
                  { key: 'role', header: 'Role' },
                  { key: 'user', header: 'Account', mono: true },
                  { key: 'granted', header: 'Granted', mono: true },
                ]}
                rows={holders.data.map((assignment) => ({
                  key: assignment.id,
                  cells: {
                    role: <Badge tone="neutral">{assignment.role}</Badge>,
                    user: assignment.userId,
                    granted: assignment.grantedAt?.slice(0, 10) ?? '—',
                  },
                }))}
                empty="Nobody holds an organizer role at this group. That is the state a group is in when its Primary Organizer’s account has been erased — the transfer below is the recovery path."
              />
            ) : (
              <ReadNotice reason={holders.reason} />
            )}
          </Panel>

          {canManage ? (
            <>
              {group.data.status === 'pending' ? (
                <Panel
                  title="Decision"
                  description="Only a pending group. A rejection needs a reason the organizer can read; an approval’s note is optional. Both are recorded with the evidence above."
                >
                  <GroupDecisionForm group={group.data} csrfField={<CsrfField />} />
                </Panel>
              ) : null}

              <Panel
                title="Status"
                description="The same state machine the organizer drives. An administrator has more reachable transitions — only they leave suspended — not a different machine, so an unreachable one is refused with the reason."
              >
                <GroupStatusForm group={group.data} csrfField={<CsrfField />} />
              </Panel>

              <Panel
                title="Force transfer"
                description="§10’s recovery path for a group whose organizer has gone. Moves the group.primary_organizer role as well as the column."
              >
                <GroupTransferForm group={group.data} csrfField={<CsrfField />} />
              </Panel>
            </>
          ) : (
            <Panel title="Decisions">
              <EmptyNotice>
                Approving, closing and transferring a group need{' '}
                <span className="font-mono">permission.community.manage</span>, which this account
                does not hold. Everything above is readable with{' '}
                <span className="font-mono">permission.community.read</span>.
              </EmptyNotice>
            </Panel>
          )}
        </>
      ) : (
        <Panel title="Group">
          <ReadNotice reason={group.reason} />
        </Panel>
      )}
    </>
  );
}

function Fact({
  label,
  children,
}: {
  readonly label: string;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div>
      <dt className="type-caption text-foreground-muted">{label}</dt>
      <dd className="text-sm">{children}</dd>
    </div>
  );
}
