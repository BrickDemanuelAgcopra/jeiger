/**
 * Who pays for a Pro Network's API use, which applications are past due, and
 * its API invoices (P100i over P100h; PRD §12 q924; ADR-138 §3).
 *
 * Both halves ask `permission.network.manage`, so a Network Admin sees both;
 * the payer is whichever admin chooses to pay with their own saved card. There
 * is no card page for a network in this console (q940), so none is linked; a
 * failed invoice is paid here by hand.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { DeveloperBillingView } from '@/components/developer/billing-view';
import { gateNetwork } from '@/components/networks/network-gate';
import { NETWORK_DEVELOPER_PERMISSION, networkDeveloper } from '@/lib/developer-nav';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('developer');
  return { title: t('tabs.billing') };
}

export default async function NetworkDeveloperBillingPage({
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
    <DeveloperBillingView
      owner={networkDeveloper(networkId)}
      permissions={gate.network.permissions}
      done={query['done']}
    />
  );
}
