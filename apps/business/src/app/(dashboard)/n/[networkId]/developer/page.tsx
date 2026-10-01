/**
 * A Pro Network's Developer portal — its API applications and a new one
 * (P100i · `NET-1`, `MON-3` over P100h; feature map §27 row 2 "API", §36 row
 * 2, §39; ADR-138).
 *
 * `permission.network.manage` at the network, every `/networks/:id/developer`
 * route's key. What may start an application is the network **founder's**
 * organizer plan while the network is approved, answered by the rules read and
 * worded by `can()`'s step, so a pending network sees a sentence rather than a
 * form; the applications already made stay listed and revocable.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { DeveloperApplicationsView } from '@/components/developer/applications-view';
import { gateNetwork } from '@/components/networks/network-gate';
import { NETWORK_DEVELOPER_PERMISSION, networkDeveloper } from '@/lib/developer-nav';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('developer');
  return { title: t('tabs.applications') };
}

export default async function NetworkDeveloperPage({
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
    <DeveloperApplicationsView
      owner={networkDeveloper(networkId)}
      permissions={gate.network.permissions}
      done={query['done']}
    />
  );
}
