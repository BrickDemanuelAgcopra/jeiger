/**
 * One webhook endpoint of a listing (P93c; P91c): its settings, switching it
 * on and off, rotating its signing secret, deleting it, and what was sent to
 * it — the view an organization's data feeds share (P101h). None of these is
 * gated by `outbound_webhooks`: a switch turned off stops new endpoints and
 * never strands one somebody's integration depends on.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { DeveloperHeader } from '@/components/developer/developer-header';
import { WebhookView } from '@/components/developer/webhooks-view';
import { PermissionRequired } from '@/components/section';
import { DEVELOPER_PERMISSION, businessDeveloper } from '@/lib/developer-nav';
import { can } from '@/lib/membership';
import { membership } from '@/lib/server/memberships';
import { businessWebhooks } from '@/lib/webhook-owner';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('developer');
  return { title: t('webhooks.one') };
}

export default async function DeveloperWebhookPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string; endpointId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId, endpointId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, DEVELOPER_PERMISSION)) {
    return <PermissionRequired permission={DEVELOPER_PERMISSION} />;
  }

  return (
    <WebhookView
      owner={businessWebhooks(businessId)}
      endpointId={endpointId}
      query={query}
      header={
        <DeveloperHeader
          owner={businessDeveloper(businessId)}
          permissions={mine.permissions}
          active="webhooks"
          done={query['done']}
        />
      }
    />
  );
}
