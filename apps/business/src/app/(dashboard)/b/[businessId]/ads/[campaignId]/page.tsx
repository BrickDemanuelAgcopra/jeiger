/**
 * One campaign (P93a · `ADS-1`; feature map §26 "Campaign wizard &
 * analytics", "AI optimization", "click/lead/spend/conversion reports").
 *
 * What it is and where review got to; the moves it has
 * (`campaignActionsFor`); its report over a range of **campaign days** — days
 * in the listing's timezone, which is what the stats are keyed by; the
 * optimiser's suggestions, which are advice only and empty until an optimiser
 * is configured (PRD §12 q517); and the editor in whichever mode the service
 * allows (`campaignEditMode`).
 *
 * An auction campaign also draws its partner network reach (P106q,
 * `NetworkReachPanel`).
 *
 * The report's default range is computed from the server's clock, after the
 * query string has been read — a page that reads the clock before anything
 * dynamic fails `next build` prerendering (P89c).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { gateOutcome } from '@jeiger/contracts';
import { Badge, Button, Input, formatMoney } from '@jeiger/ui';

import { AdReportTable } from '@/components/ads/ad-report';
import { AdsHeader, AdsStartNotice } from '@/components/ads/ads-header';
import { CampaignActions } from '@/components/ads/campaign-actions';
import { CampaignForm } from '@/components/ads/campaign-form';
import { NetworkReachPanel } from '@/components/ads/network-reach-panel';
import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { adsTabPath } from '@/lib/ads-nav';
import { campaignEditMode, defaultReportRange, reportRangeOf } from '@/lib/ads-view';
import { can } from '@/lib/membership';
import {
  campaign as readCampaign,
  campaignReport,
  campaignReview,
  campaignSuggestions,
  targetingOptions,
} from '@/lib/server/ads';
import { networkReach } from '@/lib/server/ads-placements';
import { adSubjectOptions } from '@/lib/server/ads-subjects';
import { businessDetail } from '@/lib/server/business';
import { canAt } from '@/lib/server/can';
import { gallery, toPhotoOptions } from '@/lib/server/media';
import { membership } from '@/lib/server/memberships';
import { businessAds } from '@/lib/ads-owner';

const MARKETING = 'permission.marketing.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('ads');
  return { title: t('title') };
}

export default async function CampaignPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string; campaignId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId, campaignId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, MARKETING)) return <PermissionRequired permission={MARKETING} />;

  const read = await readCampaign(businessId, campaignId);
  if (!read.ok && read.reason === 'not_found') notFound();

  const [t, locale, decision] = await Promise.all([
    getTranslations('ads'),
    getLocale(),
    canAt(businessId, 'ads.campaigns'),
  ]);
  const outcome = gateOutcome(decision);

  const header = (
    <AdsHeader
      businessId={businessId}
      permissions={mine.permissions}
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

  const range =
    reportRangeOf(query['from'], query['to']) ?? defaultReportRange(new Date(), item.timezone);
  const mode = campaignEditMode(item);
  const editable = mode !== 'none' && outcome === 'allow';

  const [report, suggestions, reach, detail, photos, review] = await Promise.all([
    campaignReport(businessId, campaignId, range),
    campaignSuggestions(businessId, campaignId),
    // P106q · only an auction campaign can reach partner networks.
    item.kind === 'auction' ? networkReach(businessId, campaignId) : Promise.resolve(undefined),
    businessDetail(businessId),
    editable ? gallery(businessId) : Promise.resolve(undefined),
    // TASK-319 · read only for a rejected creative: the rule the reviewer named.
    item.creative.reviewStatus === 'rejected'
      ? campaignReview(businessId, campaignId)
      : Promise.resolve(undefined),
  ]);
  const reviewReason = review?.ok === true ? review.data.reason : null;
  const subjects = editable
    ? await adSubjectOptions(businessId, detail.ok ? detail.data.name : mine.name)
    : [];
  // TASK-316 · read only when the form is drawn.
  const targets = editable ? await targetingOptions(businessId, locale) : undefined;
  const money = (minor: number | null): string =>
    minor === null ? '—' : formatMoney(minor, item.currency, locale);

  return (
    <div className="flex flex-col gap-6">
      {header}
      <p>
        <Link
          href={adsTabPath(businessId, '') as Route}
          className="text-sm text-link underline underline-offset-2"
        >
          {t('campaign.back')}
        </Link>
      </p>

      <Panel title={item.name} description={t(`kinds.${item.kind}`)}>
        <dl className="grid gap-3 text-sm sm:grid-cols-2" data-testid="campaign-details">
          <div>
            <dt className="text-foreground-muted">{t('campaigns.status')}</dt>
            <dd>
              <Badge size="sm" data-testid="campaign-status" data-status={item.status}>
                {t(`statuses.${item.status}`)}
              </Badge>
            </dd>
          </div>
          <div>
            <dt className="text-foreground-muted">{t('campaign.review')}</dt>
            <dd data-testid="campaign-review" data-status={item.creative.reviewStatus}>
              {t(`reviewStatuses.${item.creative.reviewStatus}`)}
            </dd>
          </div>
          {reviewReason === null ? null : (
            <div className="sm:col-span-2">
              <dt className="text-foreground-muted">{t('campaign.reviewReason')}</dt>
              <dd data-testid="campaign-review-reason" data-reason={reviewReason}>
                {t(`campaign.reviewReasons.${reviewReason}`)}
              </dd>
            </div>
          )}
          {item.creative.reviewNote === null ? null : (
            <div className="sm:col-span-2">
              <dt className="text-foreground-muted">{t('campaign.reviewNote')}</dt>
              <dd>{item.creative.reviewNote}</dd>
            </div>
          )}
          {item.statusNote === null ? null : (
            <div className="sm:col-span-2">
              <dt className="text-foreground-muted">{t('campaign.statusNote')}</dt>
              <dd>{item.statusNote}</dd>
            </div>
          )}
          <div>
            <dt className="text-foreground-muted">{t('campaigns.bid')}</dt>
            <dd className="tabular-nums">
              {item.bidModel === null
                ? '—'
                : `${money(item.bidMinor)} · ${t(`bidModels.${item.bidModel}`)}`}
            </dd>
          </div>
          <div>
            <dt className="text-foreground-muted">{t('campaigns.daily')}</dt>
            <dd className="tabular-nums">{money(item.dailyBudgetMinor)}</dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="text-foreground-muted">{t('form.placements')}</dt>
            <dd>{item.placements.map((placement) => t(`placements.${placement}`)).join(', ')}</dd>
          </div>
        </dl>
        <p className="mt-3 text-xs text-foreground-muted">
          {t('campaign.currency', { currency: item.currency, timezone: item.timezone })}
        </p>
      </Panel>

      <Panel title={t('campaign.actions')}>
        <div className="flex flex-col gap-3">
          <AdsStartNotice businessId={businessId} outcome={outcome} />
          <CampaignActions
            owner={businessAds(businessId)}
            campaign={item}
            csrfField={<CsrfField />}
            from="campaign"
            canStart={outcome === 'allow'}
          />
        </div>
      </Panel>

      <Panel title={t('report.heading')} description={t('report.range', range)}>
        <div className="flex flex-col gap-4">
          <form method="get" className="flex flex-wrap items-end gap-3" data-testid="report-range">
            <Input type="date" name="from" label={t('report.from')} defaultValue={range.from} />
            <Input type="date" name="to" label={t('report.to')} defaultValue={range.to} />
            <Button type="submit" size="sm" variant="secondary">
              {t('report.apply')}
            </Button>
          </form>
          {report.ok ? (
            <AdReportTable report={report.data} locale={locale} />
          ) : (
            <ReadNotice reason={report.reason} />
          )}
        </div>
      </Panel>

      {reach === undefined ? null : (
        <NetworkReachPanel
          businessId={businessId}
          campaign={item}
          reach={reach}
          gate={outcome}
          locale={locale}
        />
      )}

      <Panel title={t('suggestions.heading')} description={t('suggestions.adviceOnly')}>
        {!suggestions.ok ? (
          <ReadNotice reason={suggestions.reason} />
        ) : suggestions.data.length === 0 ? (
          <EmptyNotice>{t('suggestions.empty')}</EmptyNotice>
        ) : (
          <ul className="list-disc space-y-1 pl-5 text-sm" data-testid="campaign-suggestions">
            {suggestions.data.map((suggestion, index) => (
              <li key={`${suggestion.kind}-${String(index)}`}>{suggestion.message}</li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel title={t('campaign.editHeading')}>
        {item.kind !== 'auction' ? (
          <EmptyNotice>{t('campaign.promotionNote')}</EmptyNotice>
        ) : mode === 'none' ? (
          <EmptyNotice>{t('campaign.notEditable')}</EmptyNotice>
        ) : !editable ? (
          <AdsStartNotice businessId={businessId} outcome={outcome} />
        ) : (
          <div className="flex flex-col gap-4">
            {mode === 'settings' ? (
              <p className="text-sm text-foreground-muted" data-testid="campaign-locked">
                {t('campaign.lockedNote')}
              </p>
            ) : null}
            <CampaignForm
              key={item.updatedAt}
              businessId={businessId}
              csrfField={<CsrfField />}
              campaign={item}
              mode={mode}
              subjects={subjects}
              photos={photos?.ok === true ? toPhotoOptions(photos.data) : []}
              listingLocationId={detail.ok ? detail.data.locationId : null}
              timezone={detail.ok ? detail.data.timezone : null}
              {...(targets === undefined ? {} : { targets })}
            />
          </div>
        )}
      </Panel>
    </div>
  );
}
