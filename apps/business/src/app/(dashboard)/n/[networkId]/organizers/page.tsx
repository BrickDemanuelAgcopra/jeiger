/**
 * A Pro Network's local organizers (P100f · `NET-1`, feature map §27 row 2
 * "local organizers"; PRD §12 q908).
 *
 * Derived, not granted: every organizer role at each group active in the
 * network. Read-only — a group's roles are its Primary Organizer's to assign,
 * in that group's own console.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { gateNetwork } from '@/components/networks/network-gate';
import { LocalOrganizerTable } from '@/components/networks/network-people';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { localOrganizersOf } from '@/lib/server/networks';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('networks.organizers');
  return { title: t('title') };
}

export default async function NetworkOrganizersPage({
  params,
}: {
  readonly params: Promise<{ networkId: string }>;
}): Promise<React.JSX.Element> {
  const { networkId } = await params;
  const gate = await gateNetwork(networkId, 'permission.network.manage');
  if (!gate.ok) return gate.page;

  const [t, organizers] = await Promise.all([
    getTranslations('networks.organizers'),
    localOrganizersOf(networkId),
  ]);

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <Panel title={t('current')}>
        {organizers.ok ? (
          <LocalOrganizerTable organizers={organizers.data} />
        ) : (
          <ReadNotice reason={organizers.reason} />
        )}
      </Panel>
    </>
  );
}
