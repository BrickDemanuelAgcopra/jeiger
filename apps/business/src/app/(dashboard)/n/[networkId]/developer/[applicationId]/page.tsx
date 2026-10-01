/**
 * One of a Pro Network's API applications: settings, keys, OAuth clients and a
 * month's usage (P100i over P100h; ADR-138). A network's credential is offered
 * every scope its tier sells except `leads:read`, which a network never holds.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { DeveloperApplicationView } from '@/components/developer/application-view';
import { gateNetwork } from '@/components/networks/network-gate';
import { NETWORK_DEVELOPER_PERMISSION, networkDeveloper } from '@/lib/developer-nav';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('developer');
  return { title: t('applications.one') };
}

export default async function NetworkDeveloperApplicationPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ networkId: string; applicationId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ networkId, applicationId }, query] = await Promise.all([params, searchParams]);
  const gate = await gateNetwork(networkId, NETWORK_DEVELOPER_PERMISSION);
  if (!gate.ok) return gate.page;

  return (
    <DeveloperApplicationView
      owner={networkDeveloper(networkId)}
      permissions={gate.network.permissions}
      applicationId={applicationId}
      query={query}
    />
  );
}
