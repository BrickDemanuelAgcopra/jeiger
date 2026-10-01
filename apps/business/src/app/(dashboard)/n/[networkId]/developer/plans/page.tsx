/**
 * The public API's tiers on sale, for a Pro Network's applications (P100i over
 * P100h) — the resources a network key can read, and each tier's document.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { DeveloperPlansView } from '@/components/developer/plans-view';
import { gateNetwork } from '@/components/networks/network-gate';
import { NETWORK_DEVELOPER_PERMISSION, networkDeveloper } from '@/lib/developer-nav';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('developer');
  return { title: t('tabs.plans') };
}

export default async function NetworkDeveloperPlansPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ networkId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ networkId }, query] = await Promise.all([params, searchParams]);
  const gate = await gateNetwork(networkId, NETWORK_DEVELOPER_PERMISSION);
  if (!gate.ok) return gate.page;

  return (
    <DeveloperPlansView
      owner={networkDeveloper(networkId)}
      permissions={gate.network.permissions}
      done={query['done']}
    />
  );
}
