/**
 * One of an organization's data feeds (P101h over P101b): its settings,
 * switching it on and off, rotating its secret, deleting it, and what was sent
 * — the view a listing's webhook shares. `permission.developer.manage` at the
 * organization; nothing here is gated by the plan.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { WebhookView } from '@/components/developer/webhooks-view';
import { OrganizationFeedsHeader } from '@/components/organizations/organization-feeds-header';
import { gateOrganization } from '@/components/organizations/organization-gate';
import { ORGANIZATION_FEEDS } from '@/lib/organization-nav';
import { organizationFeeds } from '@/lib/webhook-owner';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('organizations.feeds');
  return { title: t('one') };
}

export default async function OrganizationFeedPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ organizationId: string; endpointId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ organizationId, endpointId }, query] = await Promise.all([params, searchParams]);
  const gate = await gateOrganization(organizationId, ORGANIZATION_FEEDS);
  if (!gate.ok) return gate.page;

  return (
    <WebhookView
      owner={organizationFeeds(organizationId)}
      endpointId={endpointId}
      query={query}
      header={<OrganizationFeedsHeader done={query['done']} />}
    />
  );
}
