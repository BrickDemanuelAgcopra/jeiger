/**
 * An organization's data feeds (P101h · `ADS-3`, `INT-1` over P101b; feature
 * map §27 row 1 "data feeds", ADR-142 §2): P91c's signed webhooks owned by the
 * organization, hearing every topic about a listing that is one of its
 * **active** locations when the event happens — drawn by the view a listing's
 * webhooks share.
 *
 * `permission.developer.manage` at the organization, every feed route's key.
 * Registering is `@Requires('enterprise.feeds')` (flag `enterprise_data_feeds`)
 * and the service still asks `outbound_webhooks`, so the form is drawn only
 * where both would let it through, and otherwise a sentence worded by the step.
 * Editing, rotating, deleting and redelivering are never gated by the plan.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { WebhooksView } from '@/components/developer/webhooks-view';
import { OrganizationFeedsHeader } from '@/components/organizations/organization-feeds-header';
import { gateOrganization } from '@/components/organizations/organization-gate';
import { capabilityStepOf } from '@/lib/organization-capability';
import { ORGANIZATION_FEEDS, organizationWritable } from '@/lib/organization-nav';
import { can } from '@/lib/server/can';
import { myFlagsOf } from '@/lib/server/flags';
import { organizationFeeds } from '@/lib/webhook-owner';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('organizations.feeds');
  return { title: t('title') };
}

export default async function OrganizationFeedsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ organizationId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ organizationId }, query] = await Promise.all([params, searchParams]);
  const gate = await gateOrganization(organizationId, ORGANIZATION_FEEDS);
  if (!gate.ok) return gate.page;

  const [t, flags, decision] = await Promise.all([
    getTranslations('organizations.feeds'),
    myFlagsOf(['outbound_webhooks']),
    can('enterprise.feeds'),
  ]);
  const step = organizationWritable(gate.organization.organization.status)
    ? capabilityStepOf(decision, flags.outbound_webhooks)
    : 'closed';

  return (
    <WebhooksView
      owner={organizationFeeds(organizationId)}
      header={<OrganizationFeedsHeader done={query['done']} />}
      registration={
        step === 'open' ? { open: true } : { open: false, sentence: t(`steps.${step}`) }
      }
    />
  );
}
