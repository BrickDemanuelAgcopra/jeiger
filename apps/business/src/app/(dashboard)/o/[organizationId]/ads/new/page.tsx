/**
 * Draft an organization's campaign (P101i · `ADS-3` over P101c's
 * `POST /organizations/:id/ads/campaigns`).
 *
 * `permission.marketing.manage` at the organization. Drafting is
 * `@Requires('enterprise.ads')`, so the form is drawn only where `can()` lets
 * it through, and otherwise a sentence worded by the step. A campaign is built
 * under the **active** contract — priced and capped by its line for the
 * product — so with none accepted yet the page says so and links to the
 * contracts instead of drawing a form every submit of which is refused.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import {
  OrganizationAdsHeader,
  OrganizationAdsStep,
} from '@/components/organizations/organization-ads-header';
import { OrganizationCampaignForm } from '@/components/organizations/organization-campaign-form';
import { gateOrganization } from '@/components/organizations/organization-gate';
import { Panel, ReadNotice } from '@/components/panel';
import { ADS_MARKETING, adsConsolePath, organizationAds } from '@/lib/ads-owner';
import { activeContractOf, campaignProductsOf } from '@/lib/organization-ads';
import { capabilityStepOf } from '@/lib/organization-capability';
import { organizationWritable } from '@/lib/organization-nav';
import { can } from '@/lib/server/can';
import { campaignFormChoices, organizationContracts } from '@/lib/server/organization-ads';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('organizations.ads');
  return { title: t('tabs.new') };
}

export default async function OrganizationNewCampaignPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ organizationId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ organizationId }, query] = await Promise.all([params, searchParams]);
  const gate = await gateOrganization(organizationId, ADS_MARKETING);
  if (!gate.ok) return gate.page;

  const [t, decision, contracts] = await Promise.all([
    getTranslations('organizations.ads'),
    can('enterprise.ads'),
    organizationContracts(organizationId),
  ]);
  const step = organizationWritable(gate.organization.organization.status)
    ? capabilityStepOf(decision)
    : 'closed';
  const contract = contracts.ok ? activeContractOf(contracts.data) : undefined;
  const products = campaignProductsOf(contract);
  const choices =
    step === 'open' && products.length > 0 ? await campaignFormChoices(organizationId) : null;

  return (
    <div className="flex flex-col gap-6">
      <OrganizationAdsHeader
        organizationId={organizationId}
        permissions={gate.organization.permissions}
        active="new"
        done={query['done']}
      />
      <Panel title={t('tabs.new')} description={t('form.hint')}>
        {!contracts.ok ? (
          <ReadNotice reason={contracts.reason} />
        ) : step !== 'open' ? (
          <OrganizationAdsStep step={step} />
        ) : choices === null ? (
          <p className="text-sm text-foreground-muted" data-testid="campaign-no-contract">
            {contract === undefined ? t('form.noContract') : t('form.noProducts')}{' '}
            <Link
              href={adsConsolePath(organizationAds(organizationId), 'contracts') as Route}
              prefetch={false}
              className="text-link underline underline-offset-2"
            >
              {t('tabs.contracts')}
            </Link>
          </p>
        ) : (
          <OrganizationCampaignForm
            organizationId={organizationId}
            products={products}
            locations={choices.locations}
            locationProducts={choices.locationProducts}
            audiences={choices.audiences}
            csrfField={<CsrfField />}
          />
        )}
      </Panel>
    </div>
  );
}
