/** One of a Pro Network's saved segments (P100k · TASK-100k) — the network's gate plus the shared view. */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { gateNetwork } from '@/components/networks/network-gate';
import { SegmentView } from '@/components/segments/segments-view';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('segments');
  return { title: t('title') };
}

export default async function NetworkSegmentPage({
  params,
}: {
  readonly params: Promise<{ networkId: string; segmentId: string }>;
}): Promise<React.JSX.Element> {
  const { networkId, segmentId } = await params;
  const gate = await gateNetwork(networkId, 'permission.group.broadcast');
  if (!gate.ok) return gate.page;
  return <SegmentView subject={{ type: 'network', id: networkId }} segmentId={segmentId} />;
}
