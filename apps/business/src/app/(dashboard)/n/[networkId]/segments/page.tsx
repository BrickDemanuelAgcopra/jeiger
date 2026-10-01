/**
 * A Pro Network's saved segments (P100k · TASK-100k over P100e; `NET-1`'s
 * "member segmentation & campaigns", feature map §27 row 3; ADR-140) — the
 * network's gate plus the shared view.
 *
 * `permission.group.broadcast` **at the network**, the key
 * `NetworkBroadcastAudience.mayBroadcast` asks. Only an **approved** network
 * is a subject the API answers (a pending one is "no such subject"), so for
 * any other status the page says why and reads nothing — the broadcasts
 * section's rule (P100i).
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { gateNetwork } from '@/components/networks/network-gate';
import { PageHeader } from '@/components/panel';
import { SegmentsView } from '@/components/segments/segments-view';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('segments');
  return { title: t('title') };
}

export default async function NetworkSegmentsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ networkId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ networkId }, query] = await Promise.all([params, searchParams]);
  const gate = await gateNetwork(networkId, 'permission.group.broadcast');
  if (!gate.ok) return gate.page;

  if (gate.network.status !== 'approved') {
    const t = await getTranslations('segments');
    return (
      <>
        <PageHeader title={t('title')} />
        <p className="text-sm text-foreground-muted" data-testid="segments-not-approved">
          {t('notApproved')}
        </p>
      </>
    );
  }
  return <SegmentsView subject={{ type: 'network', id: networkId }} query={query} />;
}
