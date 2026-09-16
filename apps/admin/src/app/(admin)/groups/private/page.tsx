/**
 * Groups ▸ Private (feature map §10 "Public vs private groups … permanent
 * privacy change"; §40).
 *
 * The same list narrowed to `visibility=private`, because that is what §40
 * names — and the column that matters here is the one an operator is usually
 * looking for: whether the change is **locked**. §10 makes narrowing privacy
 * permanent, so a locked group cannot be made public again by anybody,
 * including this console.
 */

import type { Metadata } from 'next';

import { GroupTable } from '@/components/community/group-table';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { pageSummary } from '@/components/table';
import { listGroups } from '@/lib/server/community';

export const metadata: Metadata = { title: 'Private Groups' };

export default async function PrivateGroupsPage(): Promise<React.JSX.Element> {
  const groups = await listGroups({ visibility: ['private'] });

  return (
    <>
      <PageHeader
        title="Private groups"
        description="Groups that hide some of themselves from non-members. “locked” means §10’s permanent privacy change has been made: the group cannot be returned to public by its organizers or from here, which is deliberate — members joined something they were told was private."
      />

      <Panel
        title="Private groups"
        description={
          groups.ok
            ? pageSummary(groups.data.items.length, groups.data.total, 'private groups')
            : undefined
        }
      >
        {groups.ok ? (
          <GroupTable
            groups={groups.data.items}
            caption="Groups whose visibility is private"
            empty="No group has been made private."
          />
        ) : (
          <ReadNotice reason={groups.reason} />
        )}
      </Panel>
    </>
  );
}
