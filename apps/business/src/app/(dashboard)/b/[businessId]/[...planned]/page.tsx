/**
 * Everything under a listing that `src/lib/nav.ts` knows about and this task
 * did not build.
 *
 * ## A catch-all driven by the catalogue, not a wildcard
 *
 * A path the navigation names renders the task that builds it — `TASK-093` for
 * the whole Phase-4 suite. A path it does **not** name renders the 404, which
 * is what makes a genuinely missing route findable: a catch-all that answered
 * "planned in TASK-???" for anything would make a typo indistinguishable from a
 * roadmap item.
 *
 * `apps/admin`'s `[...section]` does the same thing for feature map §40's two
 * hundred nodes, and for the same reason.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { PermissionRequired, PlannedSection } from '@/components/section';
import { canHere, nodeForSegment } from '@/lib/nav';
import { membership } from '@/lib/server/memberships';

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ planned: string[] }>;
}): Promise<Metadata> {
  const { planned } = await params;
  const node = nodeForSegment(planned[0] ?? '');
  const t = await getTranslations();
  return { title: node === undefined ? 'Not found' : t(node.messageKey) };
}

export default async function PlannedPage({
  params,
}: {
  readonly params: Promise<{ businessId: string; planned: string[] }>;
}): Promise<React.JSX.Element> {
  const { businessId, planned } = await params;
  const [mine, t] = await Promise.all([membership(businessId), getTranslations()]);
  if (mine === undefined) notFound();

  /*
   * Only the first segment. `products/new` is a real route and never reaches
   * here; what does reach here is `analytics` or a path nobody has ever named.
   */
  const node = nodeForSegment(planned[0] ?? '');
  if (node === undefined || node.built) notFound();

  // Gated like any other section: a member who could not read Ads once it
  // exists should not be told it is coming either, because the answer to
  // "what is in there?" is still not theirs.
  if (!canHere(mine.permissions, node.permission)) {
    return <PermissionRequired permission={node.permission ?? 'permission.business.edit'} />;
  }

  return <PlannedSection title={t(node.messageKey)} task={node.task} />;
}
