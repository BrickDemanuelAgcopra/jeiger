/**
 * One of an organization's campaigns (P101i · `ADS-3` over P101c).
 *
 * `permission.marketing.manage` at the organization. What it is and where
 * review got to; its moves (`campaignActionsFor`, the transition table the
 * service asks — submitting and resuming need `can('enterprise.ads')`, pausing
 * and cancelling never do); its report over **campaign days** in its own
 * timezone; and, while it is a draft or was rejected, the editor. The report's
 * default range reads the clock only after the query string (P89c).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, Button, Input } from '@jeiger/ui';

import { AdReportTable } from '@/components/ads/ad-report';
import { CampaignActions } from '@/components/ads/campaign-actions';
import { CsrfField } from '@/components/csrf-field';
import {
  OrganizationAdsHeader,
  OrganizationAdsStep,
} from '@/components/organizations/organization-ads-header';
import { CampaignAttribution } from '@/components/organizations/campaign-attribution';
import { CampaignCreatives } from '@/components/organizations/campaign-creatives';
import { LocationBudgets } from '@/components/organizations/location-budgets';
import { OrganizationCampaignForm } from '@/components/organizations/organization-campaign-form';
import { gateOrganization } from '@/components/organizations/organization-gate';
import { Panel, ReadNotice } from '@/components/panel';
import { ADS_MARKETING, adsConsolePath, organizationAds } from '@/lib/ads-owner';
import { defaultReportRange, enterpriseCampaignEditable, reportRangeOf } from '@/lib/ads-view';
import { activeContractOf, campaignProductsOf } from '@/lib/organization-ads';
import { capabilityStepOf } from '@/lib/organization-capability';
import { organizationWritable } from '@/lib/organization-nav';
import { can } from '@/lib/server/can';
import { myFlagsOf } from '@/lib/server/flags';
import {
  campaignFormChoices,
  campaignCreatives,
  campaignLocationBudgets,
  campaignOfflineFigures,
  campaignTrackingNumbers,
  organizationAudiences,
  organizationCampaign,
  organizationCampaignReport,
  organizationContracts,
} from '@/lib/server/organization-ads';
import { locationsOf } from '@/lib/server/organizations';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('organizations.ads');
  return { title: t('title') };
}

export default async function OrganizationCampaignPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ organizationId: string; campaignId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ organizationId, campaignId }, query] = await Promise.all([params, searchParams]);
  const gate = await gateOrganization(organizationId, ADS_MARKETING);
  if (!gate.ok) return gate.page;

  const read = await organizationCampaign(organizationId, campaignId);
  if (!read.ok && read.reason === 'not_found') notFound();

  const [t, tAds, locale, decision, flags] = await Promise.all([
    getTranslations('organizations.ads'),
    getTranslations('ads'),
    getLocale(),
    can('enterprise.ads'),
    myFlagsOf(['ads_offline_attribution', 'ads_creative_engine']),
  ]);
  const owner = organizationAds(organizationId);
  const header = (
    <OrganizationAdsHeader
      organizationId={organizationId}
      permissions={gate.organization.permissions}
      active=""
      done={query['done']}
    />
  );
  if (!read.ok) {
    return (
      <div className="flex flex-col gap-6">
        {header}
        <ReadNotice reason={read.reason} />
      </div>
    );
  }
  const item = read.data;
  const step = organizationWritable(gate.organization.organization.status)
    ? capabilityStepOf(decision)
    : 'closed';
  const range =
    reportRangeOf(query['from'], query['to']) ?? defaultReportRange(new Date(), item.timezone);
  const editable = enterpriseCampaignEditable(item) && step === 'open';

  // TASK-335 · only a brand campaign is drawn as one location or another.
  const isBrand = item.subject.type === 'organization';
  const [report, audiences, locations, contracts, choices, numbers, figures, variants, budgets] =
    await Promise.all([
      organizationCampaignReport(organizationId, campaignId, range),
      organizationAudiences(organizationId),
      locationsOf(organizationId),
      editable ? organizationContracts(organizationId) : Promise.resolve(undefined),
      editable ? campaignFormChoices(organizationId) : Promise.resolve(undefined),
      campaignTrackingNumbers(organizationId, campaignId),
      campaignOfflineFigures(organizationId, campaignId, range),
      campaignCreatives(organizationId, campaignId),
      isBrand ? campaignLocationBudgets(organizationId, campaignId) : Promise.resolve(undefined),
    ]);
  // P101l · drafting a variant also asks `ads_creative_engine`, in the service.
  const creativeStep = organizationWritable(gate.organization.organization.status)
    ? capabilityStepOf(decision, flags.ads_creative_engine)
    : 'closed';
  // P101k · buying a number also asks `ads_offline_attribution`, in the service.
  const attributionStep = organizationWritable(gate.organization.organization.status)
    ? capabilityStepOf(decision, flags.ads_offline_attribution)
    : 'closed';
  const activeLocations = (locations.ok ? locations.data : [])
    .filter((location) => location.status === 'active')
    .map((location) => ({
      id: location.businessId,
      label: [location.businessName ?? t('goneListing'), location.storeCode]
        .filter((part): part is string => part !== null)
        .join(' · '),
    }));
  const audienceName =
    item.audienceId === null
      ? t('form.everybody')
      : ((audiences.ok ? audiences.data : []).find((audience) => audience.id === item.audienceId)
          ?.name ?? t('campaign.audienceGone'));
  const subject =
    item.subject.type === 'organization'
      ? t('form.subjects.organization')
      : item.subject.type === 'business'
        ? ((locations.ok ? locations.data : []).find(
            (location) => location.businessId === item.subject.id,
          )?.businessName ?? t('goneListing'))
        : t('form.subjects.product');
  const products =
    contracts?.ok === true ? campaignProductsOf(activeContractOf(contracts.data)) : [];

  return (
    <div className="flex flex-col gap-6">
      {header}
      <p>
        <Link
          href={adsConsolePath(owner) as Route}
          prefetch={false}
          className="text-sm text-link underline underline-offset-2"
        >
          {t('campaign.back')}
        </Link>
      </p>

      <Panel
        title={item.name}
        description={
          item.enterpriseProduct === null ? undefined : t(`form.products.${item.enterpriseProduct}`)
        }
      >
        <dl className="grid gap-3 text-sm sm:grid-cols-2" data-testid="campaign-details">
          <div>
            <dt className="text-foreground-muted">{t('campaigns.status')}</dt>
            <dd>
              <Badge size="sm" data-testid="campaign-status" data-status={item.status}>
                {tAds(`statuses.${item.status}`)}
              </Badge>
            </dd>
          </div>
          <div>
            <dt className="text-foreground-muted">{t('campaigns.review')}</dt>
            <dd data-testid="campaign-review" data-status={item.creative.reviewStatus}>
              {tAds(`reviewStatuses.${item.creative.reviewStatus}`)}
            </dd>
          </div>
          {item.creative.reviewNote === null ? null : (
            <div className="sm:col-span-2">
              <dt className="text-foreground-muted">{t('campaign.reviewNote')}</dt>
              <dd>{item.creative.reviewNote}</dd>
            </div>
          )}
          <div>
            <dt className="text-foreground-muted">{t('campaigns.subject')}</dt>
            <dd data-testid="campaign-subject-name">{subject}</dd>
          </div>
          <div>
            <dt className="text-foreground-muted">{t('form.audience')}</dt>
            <dd data-testid="campaign-audience-name">{audienceName}</dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="text-foreground-muted">{t('form.headline')}</dt>
            <dd>{item.creative.headline}</dd>
          </div>
        </dl>
        <p className="mt-3 text-xs text-foreground-muted">
          {t('campaign.priced', { currency: item.currency, timezone: item.timezone })}
        </p>
      </Panel>

      <Panel title={t('campaign.actions')}>
        <div className="flex flex-col gap-3">
          <OrganizationAdsStep step={step} />
          <CampaignActions
            owner={owner}
            campaign={item}
            csrfField={<CsrfField />}
            from="campaign"
            canStart={step === 'open'}
          />
        </div>
      </Panel>

      <Panel title={tAds('report.heading')} description={tAds('report.range', range)}>
        <div className="flex flex-col gap-4">
          <form method="get" className="flex flex-wrap items-end gap-3" data-testid="report-range">
            <Input type="date" name="from" label={tAds('report.from')} defaultValue={range.from} />
            <Input type="date" name="to" label={tAds('report.to')} defaultValue={range.to} />
            <Button type="submit" size="sm" variant="secondary">
              {tAds('report.apply')}
            </Button>
          </form>
          {report.ok ? (
            <AdReportTable report={report.data} locale={locale} />
          ) : (
            <ReadNotice reason={report.reason} />
          )}
        </div>
      </Panel>

      <CampaignCreatives
        organizationId={organizationId}
        campaignId={campaignId}
        variants={variants}
        step={creativeStep}
        csrfField={<CsrfField />}
      />

      <CampaignAttribution
        organizationId={organizationId}
        campaignId={campaignId}
        numbers={numbers}
        figures={figures}
        locations={activeLocations}
        step={attributionStep}
        csrfField={<CsrfField />}
      />

      {budgets === undefined ? null : (
        <LocationBudgets
          organizationId={organizationId}
          campaignId={campaignId}
          currency={item.currency}
          budgets={budgets}
          locations={activeLocations}
          writable={step === 'open'}
          csrfField={<CsrfField />}
        />
      )}

      {!editable || choices === undefined || products.length === 0 ? null : (
        <Panel title={t('campaign.edit')} description={t('form.hint')}>
          <OrganizationCampaignForm
            key={item.updatedAt}
            organizationId={organizationId}
            products={products}
            locations={choices.locations}
            locationProducts={choices.locationProducts}
            audiences={choices.audiences}
            campaign={item}
            csrfField={<CsrfField />}
          />
        </Panel>
      )}
    </div>
  );
}
