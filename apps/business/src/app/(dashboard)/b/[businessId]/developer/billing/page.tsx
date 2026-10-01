/**
 * Who pays for a listing's API use, which applications are past due, and the
 * API invoices (P93c · `MON-3`, `MON-1`; P91b's routes, PRD §12 q760) — drawn
 * by `DeveloperBillingView`, which a Pro Network's portal shares (P100i).
 *
 * The tab opens on either `permission.developer.manage` (the standing) or
 * `permission.billing.manage` (the payer and the invoices), and the view draws
 * each half its viewer may read. The card is the payer's saved one, managed on
 * the listing's Billing section — linked, not duplicated.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { DeveloperBillingView } from '@/components/developer/billing-view';
import { PermissionRequired } from '@/components/section';
import {
  DEVELOPER_BILLING_PERMISSION,
  DEVELOPER_PERMISSION,
  businessDeveloper,
} from '@/lib/developer-nav';
import { can } from '@/lib/membership';
import { businessPath } from '@/lib/routes';
import { membership } from '@/lib/server/memberships';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('developer');
  return { title: t('tabs.billing') };
}

export default async function DeveloperBillingPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, DEVELOPER_PERMISSION) && !can(mine, DEVELOPER_BILLING_PERMISSION)) {
    return <PermissionRequired permission={DEVELOPER_PERMISSION} />;
  }

  return (
    <DeveloperBillingView
      owner={businessDeveloper(businessId)}
      permissions={mine.permissions}
      done={query['done']}
      cardHref={businessPath(businessId, 'billing')}
    />
  );
}
