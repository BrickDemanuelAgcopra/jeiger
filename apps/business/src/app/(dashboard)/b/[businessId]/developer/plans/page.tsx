/**
 * The public API's tiers on sale, and each one's OpenAPI document, for a
 * listing (P93c · `MON-3`; feature map §39 "Developer portal: pick plan …
 * docs") — drawn by `DeveloperPlansView`, which a Pro Network's portal shares
 * (P100i). Asks `permission.developer.manage` at the business.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { DeveloperPlansView } from '@/components/developer/plans-view';
import { PermissionRequired } from '@/components/section';
import { DEVELOPER_PERMISSION, businessDeveloper } from '@/lib/developer-nav';
import { can } from '@/lib/membership';
import { membership } from '@/lib/server/memberships';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('developer');
  return { title: t('tabs.plans') };
}

export default async function DeveloperPlansPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, DEVELOPER_PERMISSION)) {
    return <PermissionRequired permission={DEVELOPER_PERMISSION} />;
  }

  return (
    <DeveloperPlansView
      owner={businessDeveloper(businessId)}
      permissions={mine.permissions}
      done={query['done']}
    />
  );
}
