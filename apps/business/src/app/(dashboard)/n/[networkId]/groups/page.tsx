/**
 * A Pro Network's groups (P100f · `NET-1`, feature map §27 row 2 "unlimited
 * groups"; PRD §12 q906, q907).
 *
 * Every group the network invited, holds or held, with withdraw/remove where
 * the transition table allows it, and the invitation form while the network
 * is still gathering (`pending` or `approved`). A group joins when its own
 * Primary Organizer accepts in their console — or at once, when the admin
 * inviting it is that Primary Organizer.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { InviteGroupForm, NetworkMembershipList } from '@/components/networks/network-groups';
import { gateNetwork } from '@/components/networks/network-gate';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { networkEditable, networkGathering } from '@/lib/network-nav';
import { myGroups } from '@/lib/server/groups';
import { membershipsOf } from '@/lib/server/networks';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('networks.groups');
  return { title: t('title') };
}

export default async function NetworkGroupsPage({
  params,
}: {
  readonly params: Promise<{ networkId: string }>;
}): Promise<React.JSX.Element> {
  const { networkId } = await params;
  const gate = await gateNetwork(networkId, 'permission.network.manage');
  if (!gate.ok) return gate.page;

  const [t, memberships, mine] = await Promise.all([
    getTranslations('networks.groups'),
    membershipsOf(networkId),
    myGroups(),
  ]);
  const status = gate.network.status;

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <Panel title={t('current')}>
        {memberships.ok ? (
          <NetworkMembershipList
            networkId={networkId}
            memberships={memberships.data}
            mayChange={networkEditable(status)}
            csrfField={<CsrfField />}
          />
        ) : (
          <ReadNotice reason={memberships.reason} />
        )}
      </Panel>
      <Panel title={t('inviteTitle')}>
        {networkGathering(status) ? (
          <InviteGroupForm
            networkId={networkId}
            suggestions={mine.map((group) => ({ id: group.id, name: group.name }))}
            csrfField={<CsrfField />}
          />
        ) : (
          <p className="text-sm text-foreground-muted">{t('notGathering')}</p>
        )}
      </Panel>
    </>
  );
}
