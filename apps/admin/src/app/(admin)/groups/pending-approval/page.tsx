/**
 * Groups ▸ Pending Approval (`GRP-1`, feature map §10 "Group approval queue").
 *
 * The one screen where somebody decides, so it is the one screen that leads
 * with the evidence. Each row links to the group, where the decision is made —
 * approving from a list would be approving without reading the findings, which
 * is what the findings exist to prevent.
 */

import type { Metadata } from 'next';

import { GroupTable } from '@/components/community/group-table';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { pageSummary } from '@/components/table';
import { listGroups } from '@/lib/server/community';

export const metadata: Metadata = { title: 'Pending Approval' };

export default async function PendingGroupsPage(): Promise<React.JSX.Element> {
  const groups = await listGroups({ status: ['pending'] });

  return (
    <>
      <PageHeader
        title="Pending approval"
        description="Groups waiting on a decision, oldest first. Open one to approve or reject it: a rejection needs a reason the organizer can read, and both are recorded in admin_audit with the evidence they were decided against."
      />

      <Panel
        title="Queue"
        description={
          groups.ok
            ? pageSummary(groups.data.items.length, groups.data.total, 'groups waiting')
            : undefined
        }
      >
        {groups.ok ? (
          <GroupTable
            groups={groups.data.items}
            caption="Groups waiting on an approval decision"
            empty="Nothing is waiting. A group is only pending when group.approval_required is on, so an empty queue is the normal state for a platform that does not require approval."
          />
        ) : (
          <ReadNotice reason={groups.reason} />
        )}
      </Panel>
    </>
  );
}
