/**
 * A Pro Network's admins (P100f · `NET-1`, feature map §27 row 2 "network
 * admins").
 *
 * `network.admin` grants at the network. A Network Admin holds the organizer
 * verbs the role carries at every group in the network while it is approved
 * (ADR-135), so the form says that before anyone is added. The suggestions are
 * the network's local organizers.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { gateNetwork } from '@/components/networks/network-gate';
import { AddNetworkAdminForm, NetworkAdminRoster } from '@/components/networks/network-people';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { networkEditable } from '@/lib/network-nav';
import { localOrganizersOf, networkAdminsOf } from '@/lib/server/networks';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('networks.admins');
  return { title: t('title') };
}

export default async function NetworkAdminsPage({
  params,
}: {
  readonly params: Promise<{ networkId: string }>;
}): Promise<React.JSX.Element> {
  const { networkId } = await params;
  const gate = await gateNetwork(networkId, 'permission.network.manage');
  if (!gate.ok) return gate.page;

  const [t, admins, organizers] = await Promise.all([
    getTranslations('networks.admins'),
    networkAdminsOf(networkId),
    localOrganizersOf(networkId),
  ]);

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <Panel title={t('current')}>
        {admins.ok ? (
          <NetworkAdminRoster
            networkId={networkId}
            admins={admins.data}
            csrfField={<CsrfField />}
          />
        ) : (
          <ReadNotice reason={admins.reason} />
        )}
      </Panel>
      {networkEditable(gate.network.status) ? (
        <Panel title={t('addTitle')}>
          <AddNetworkAdminForm
            networkId={networkId}
            candidates={organizers.ok ? organizers.data : []}
            csrfField={<CsrfField />}
          />
        </Panel>
      ) : null}
    </>
  );
}
