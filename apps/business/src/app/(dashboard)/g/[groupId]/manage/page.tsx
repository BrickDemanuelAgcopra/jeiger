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
 *
 * P100f · `NET-1`: the **Network** panel is the group's half of joining a Pro
 * Network (q907) — invitations to accept or decline, and leaving the network
 * the group is in. `permission.group.transfer`, because joining hands the
 * network's admins the organizer verbs here, so only the group's Primary
 * Organizer may say yes, which is also what every one of those routes asks.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { GroupPermissionRequired } from '@/components/groups/group-gate';
import { LifecycleForm, TransferForm } from '@/components/groups/moderation-forms';
import { LeaveNetworkForm, NetworkInvitationCard } from '@/components/networks/network-groups';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { canAtGroup, membersIn, myGroup } from '@/lib/server/groups';
import { networkInvitationsOf, networkOfGroup } from '@/lib/server/networks';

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

  const [t, tNetwork, members, invitations, network] = await Promise.all([
    getTranslations('groups.manage'),
    getTranslations('groups.network'),
    mayTransfer ? membersIn(groupId, ['active']) : Promise.resolve(null),
    mayTransfer ? networkInvitationsOf(groupId) : Promise.resolve(null),
    mayTransfer ? networkOfGroup(groupId) : Promise.resolve(null),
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
      {invitations !== null && network !== null ? (
        <Panel title={tNetwork('title')}>
          <div className="space-y-4" data-testid="group-network-panel">
            {network.ok ? (
              network.data.membership === null ? (
                <p className="text-sm text-foreground-muted">{tNetwork('none')}</p>
              ) : (
                <LeaveNetworkForm
                  groupId={groupId}
                  current={network.data.membership}
                  csrfField={<CsrfField />}
                />
              )
            ) : (
              <ReadNotice reason={network.reason} />
            )}
            {invitations.ok ? (
              invitations.data.length === 0 ? (
                <p className="text-sm text-foreground-muted">{tNetwork('noInvitations')}</p>
              ) : (
                <div className="space-y-2">
                  <p className="text-sm text-foreground-muted">{tNetwork('invitationsHint')}</p>
                  <ul className="divide-y divide-border">
                    {invitations.data.map((invitation) => (
                      <NetworkInvitationCard
                        key={invitation.id}
                        invitation={invitation}
                        csrfField={<CsrfField />}
                      />
                    ))}
                  </ul>
                </div>
              )
            ) : (
              <ReadNotice reason={invitations.reason} />
            )}
          </div>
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
