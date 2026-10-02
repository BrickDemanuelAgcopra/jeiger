/**
 * One delivery of an organization's data feed (P101h over P101b): what was
 * sent, every attempt, and sending it again — the view a listing's webhook
 * delivery shares. `permission.developer.manage` at the organization.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { WebhookDeliveryView } from '@/components/developer/webhooks-view';
import { OrganizationFeedsHeader } from '@/components/organizations/organization-feeds-header';
import { gateOrganization } from '@/components/organizations/organization-gate';
import { ORGANIZATION_FEEDS } from '@/lib/organization-nav';
import { organizationFeeds } from '@/lib/webhook-owner';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('developer');
  return { title: t('deliveries.one') };
}

export default async function OrganizationFeedDeliveryPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ organizationId: string; endpointId: string; deliveryId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ organizationId, endpointId, deliveryId }, query] = await Promise.all([
    params,
    searchParams,
  ]);
  const gate = await gateOrganization(organizationId, ORGANIZATION_FEEDS);
  if (!gate.ok) return gate.page;

  return (
    <WebhookDeliveryView
      owner={organizationFeeds(organizationId)}
      endpointId={endpointId}
      deliveryId={deliveryId}
      header={<OrganizationFeedsHeader done={query['done']} />}
    />
  );
}
