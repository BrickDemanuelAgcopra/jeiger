/**
 * Groups ▸ All (`GRP-1`, feature map §10, §40).
 *
 * Every group, whatever its status, with the name search and the status filter
 * the API already takes. *Pending Approval* and *Private* are this screen with
 * a filter fixed — they are separate pages because §40 names them, not because
 * they are separate lists.
 */

import type { Metadata } from 'next';
import { Button, Input, Select } from '@jeiger/ui';
import { GROUP_STATUSES, type GroupStatus } from '@jeiger/contracts';

import { GroupTable } from '@/components/community/group-table';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { pageSummary } from '@/components/table';
import { listGroups } from '@/lib/server/community';

export const metadata: Metadata = { title: 'Groups' };

export default async function AllGroupsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const status = GROUP_STATUSES.find((value) => value === one(params['status']));
  const q = one(params['q']);

  const groups = await listGroups({
    ...(status === undefined ? {} : { status: [status as GroupStatus] }),
    ...(q === undefined ? {} : { q }),
  });

  return (
    <>
      <PageHeader
        title="All groups"
        description="Newest last. The review evidence column is what the policy scan and the duplicate detector found when the group was submitted — “clean” means it was scanned and nothing was found, which is not the same as not scanned."
      />

      <Panel
        title="Groups"
        description={
          groups.ok
            ? pageSummary(groups.data.items.length, groups.data.total, 'groups on this page')
            : undefined
        }
        actions={
          <form className="flex items-end gap-2">
            <Input name="q" label="Name or URL" defaultValue={q ?? ''} />
            <Select
              name="status"
              label="Status"
              defaultValue={status ?? ''}
              options={[
                { value: '', label: '— any —' },
                ...GROUP_STATUSES.map((value) => ({ value, label: value })),
              ]}
            />
            <Button type="submit" size="sm" variant="secondary">
              Filter
            </Button>
          </form>
        }
      >
        {groups.ok ? (
          <GroupTable
            groups={groups.data.items}
            caption="Every group, with its status, privacy and review evidence"
            empty={
              q === undefined && status === undefined
                ? 'No groups exist yet.'
                : 'No group matched that filter.'
            }
          />
        ) : (
          <ReadNotice reason={groups.reason} />
        )}
      </Panel>
    </>
  );
}

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
