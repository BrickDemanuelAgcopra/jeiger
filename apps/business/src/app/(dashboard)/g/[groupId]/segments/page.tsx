/**
 * A group's saved segments (P100k · TASK-100k over P100e; `NET-1`, feature map
 * §27 row 3, §32; ADR-140) — the group's gate plus the shared view.
 *
 * `permission.group.broadcast` at this group: the key the API's
 * `GroupBroadcastAudience.mayBroadcast` asks for every segment route, so the
 * people who may define an audience are the people who may send to it.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { gateGroup } from '@/components/groups/group-gate';
import { SegmentsView } from '@/components/segments/segments-view';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('segments');
  return { title: t('title') };
}

export default async function GroupSegmentsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ groupId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ groupId }, query] = await Promise.all([params, searchParams]);
  const gate = await gateGroup(groupId, 'permission.group.broadcast');
  if (!gate.ok) return gate.page;
  return <SegmentsView subject={{ type: 'group', id: groupId }} query={query} />;
}
