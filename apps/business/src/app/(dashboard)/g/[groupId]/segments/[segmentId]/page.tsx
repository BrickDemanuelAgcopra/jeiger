/** One of a group's saved segments (P100k · TASK-100k) — the group's gate plus the shared view. */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { gateGroup } from '@/components/groups/group-gate';
import { SegmentView } from '@/components/segments/segments-view';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('segments');
  return { title: t('title') };
}

export default async function GroupSegmentPage({
  params,
}: {
  readonly params: Promise<{ groupId: string; segmentId: string }>;
}): Promise<React.JSX.Element> {
  const { groupId, segmentId } = await params;
  const gate = await gateGroup(groupId, 'permission.group.broadcast');
  if (!gate.ok) return gate.page;
  return <SegmentView subject={{ type: 'group', id: groupId }} segmentId={segmentId} />;
}
