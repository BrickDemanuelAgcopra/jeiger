/**
 * An organization's campaigns (P101i · `ADS-3` over P101c; feature map §26
 * row 4 "Enterprise campaigns", §27 row 1 "brand & location ads").
 *
 * `permission.marketing.manage` at the organization, the key every campaign
 * route asks. Each row is a Showcase (the brand, or one location, in search)
 * or a Spotlight (a location's product at the head of the home masonry),
 * priced by the active contract's line; its moves and report are on its own
 * page. Reading is never behind the plan.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';

import { OrganizationAdsHeader } from '@/components/organizations/organization-ads-header';
import { gateOrganization } from '@/components/organizations/organization-gate';
import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import {
  ADS_MARKETING,
  adsCampaignConsolePath,
  adsConsolePath,
  organizationAds,
} from '@/lib/ads-owner';
import { locationsOf } from '@/lib/server/organizations';
import { organizationCampaigns } from '@/lib/server/organization-ads';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('organizations.ads');
  return { title: t('title') };
}

export default async function OrganizationCampaignsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ organizationId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ organizationId }, query] = await Promise.all([params, searchParams]);
  const gate = await gateOrganization(organizationId, ADS_MARKETING);
  if (!gate.ok) return gate.page;

  const [t, tAds, campaigns, locations] = await Promise.all([
    getTranslations('organizations.ads'),
    getTranslations('ads'),
    organizationCampaigns(organizationId),
    locationsOf(organizationId),
  ]);
  const owner = organizationAds(organizationId);
  const locationName = new Map(
    (locations.ok ? locations.data : []).map((location) => [
      location.businessId,
      location.businessName ?? t('goneListing'),
    ]),
  );

  return (
    <div className="flex flex-col gap-6">
      <OrganizationAdsHeader
        organizationId={organizationId}
        permissions={gate.organization.permissions}
        active=""
        done={query['done']}
      />
      <Panel
        title={t('campaigns.title')}
        description={t('campaigns.hint')}
        actions={
          <Link
            href={adsConsolePath(owner, 'new') as Route}
            prefetch={false}
            className="text-sm text-link underline underline-offset-2"
          >
            {t('campaigns.new')}
          </Link>
        }
      >
        {!campaigns.ok ? (
          <ReadNotice reason={campaigns.reason} />
        ) : campaigns.data.length === 0 ? (
          <EmptyNotice>{t('campaigns.empty')}</EmptyNotice>
        ) : (
          <DataTable
            caption={t('campaigns.title')}
            empty={t('campaigns.empty')}
            columns={[
              { key: 'name', header: t('campaigns.name') },
              { key: 'product', header: t('campaigns.product') },
              { key: 'subject', header: t('campaigns.subject') },
              { key: 'status', header: t('campaigns.status') },
              { key: 'review', header: t('campaigns.review') },
            ]}
            rows={campaigns.data.map((campaign) => ({
              key: campaign.id,
              cells: {
                name: (
                  <Link
                    href={adsCampaignConsolePath(owner, campaign.id) as Route}
                    prefetch={false}
                    className="text-link underline underline-offset-2"
                    data-testid={`campaign-link-${campaign.id}`}
                  >
                    {campaign.name}
                  </Link>
                ),
                product:
                  campaign.enterpriseProduct === null
                    ? '—'
                    : t(`form.products.${campaign.enterpriseProduct}`),
                subject:
                  campaign.subject.type === 'organization'
                    ? t('form.subjects.organization')
                    : campaign.subject.type === 'business'
                      ? (locationName.get(campaign.subject.id) ?? t('goneListing'))
                      : t('form.subjects.product'),
                status: (
                  <Badge size="sm" data-status={campaign.status}>
                    {tAds(`statuses.${campaign.status}`)}
                  </Badge>
                ),
                review: tAds(`reviewStatuses.${campaign.creative.reviewStatus}`),
              },
            }))}
          />
        )}
      </Panel>
    </div>
  );
}
