/**
 * A listing's Developer portal landing page (P93c · `INT-1`; feature map §36
 * row 2, §39) — the applications and a new one, drawn by
 * `DeveloperApplicationsView`, which a Pro Network's portal shares (P100i).
 *
 * Every read here asks `permission.developer.manage` at the business, so the
 * page is refused as a whole without it (a Billing Only member reaches the
 * one tab they may open, Billing, from the account's Billing section).
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { DeveloperApplicationsView } from '@/components/developer/applications-view';
import { PermissionRequired } from '@/components/section';
import { DEVELOPER_PERMISSION, businessDeveloper } from '@/lib/developer-nav';
import { can } from '@/lib/membership';
import { membership } from '@/lib/server/memberships';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('developer');
  return { title: t('tabs.applications') };
}

export default async function DeveloperPage({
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
    <DeveloperApplicationsView
      owner={businessDeveloper(businessId)}
      permissions={mine.permissions}
      done={query['done']}
    />
  );
}
