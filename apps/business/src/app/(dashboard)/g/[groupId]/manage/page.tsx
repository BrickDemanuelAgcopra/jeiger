/**
 * Transfer, close, restore, delete (`GRP-1`, feature map §10 "transfer; close").
 *
 * Two permissions, two panels: `permission.group.transfer` and
 * `permission.group.close`, both the Primary Organizer's. A panel the viewer
 * holds neither for is not drawn. The section itself is reachable with either
 * (or with `permission.group.privacy`, which lives on Settings), matching
 * `lib/group-nav.ts`.
 *
 * A transfer names an account id, with the group's organizers and members
 * offered as suggestions. The outgoing Primary Organizer is left with no role
 * (q222), which the hint says before anyone presses the button.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { GroupPermissionRequired } from '@/components/groups/group-gate';
import { LifecycleForm, TransferForm } from '@/components/groups/moderation-forms';
import { PageHeader, Panel } from '@/components/panel';
import { canAtGroup, membersIn, myGroup } from '@/lib/server/groups';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('groups.manage');
  return { title: t('title') };
}

export default async function GroupManagePage({
  params,
}: {
  readonly params: Promise<{ groupId: string }>;
}): Promise<React.JSX.Element> {
  const { groupId } = await params;
  const group = await myGroup(groupId);
  if (group === undefined) notFound();

  const mayTransfer = canAtGroup(group, 'permission.group.transfer');
  const mayClose = canAtGroup(group, 'permission.group.close');
  if (!mayTransfer && !mayClose) {
    return <GroupPermissionRequired permission="permission.group.close" />;
  }

  const [t, members] = await Promise.all([
    getTranslations('groups.manage'),
    mayTransfer ? membersIn(groupId, ['active']) : Promise.resolve(null),
  ]);
  const candidates =
    members?.ok === true
      ? members.data.items.map((member) => ({
          userId: member.userId,
          name: member.displayName ?? member.userId,
        }))
      : [];

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      {mayTransfer ? (
        <Panel title={t('transferTitle')}>
          <TransferForm groupId={groupId} candidates={candidates} csrfField={<CsrfField />} />
        </Panel>
      ) : null}
      {mayClose ? (
        <Panel title={t('lifecycleTitle')}>
          <LifecycleForm groupId={groupId} status={group.status} csrfField={<CsrfField />} />
        </Panel>
      ) : null}
    </>
  );
}
