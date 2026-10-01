/**
 * One of a listing's API applications (P93c · feature map §36 row 2; §39) —
 * drawn by `DeveloperApplicationView`, which a Pro Network's portal shares
 * (P100i). Every read asks `permission.developer.manage` at the business.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { DeveloperApplicationView } from '@/components/developer/application-view';
import { PermissionRequired } from '@/components/section';
import { DEVELOPER_PERMISSION, businessDeveloper } from '@/lib/developer-nav';
import { can } from '@/lib/membership';
import { membership } from '@/lib/server/memberships';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('developer');
  return { title: t('applications.one') };
}

export default async function DeveloperApplicationPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string; applicationId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId, applicationId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, DEVELOPER_PERMISSION)) {
    return <PermissionRequired permission={DEVELOPER_PERMISSION} />;
  }

  return (
    <DeveloperApplicationView
      owner={businessDeveloper(businessId)}
      permissions={mine.permissions}
      applicationId={applicationId}
      query={query}
    />
  );
}
