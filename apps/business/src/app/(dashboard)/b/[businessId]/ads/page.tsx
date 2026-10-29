/**
 * The Ads console's landing page (P93a · `ADS-1`, `ADS-2`; feature map §26
 * "Campaign wizard & analytics").
 *
 * ## Two lists, because they are two ways of paying
 *
 * An **auction** campaign is postpaid — charged per click or thousand views,
 * invoiced daily to the billing member's card. A **promotion** is prepaid —
 * bought outright for a package's days. `splitCampaigns` divides them by
 * `fundingOf(kind)`, the same function the API's serving and billing ask.
 *
 * ## Starting is gated, stopping never is
 *
 * `can('ads.campaigns')` decides whether "New campaign", Submit and Resume are
 * drawn — the routes behind them carry `@Requires('ads.campaigns')` — while
 * Pause, Cancel and every read carry none, so a listing whose plan lapsed can
 * still stop spending and see what it spent (P79's rule). The refusal is worded
 * by the pipeline's step (`AdsStartNotice`), never by a plan name.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { gateOutcome, type AdCampaign } from '@jeiger/contracts';
import { Badge, Button, formatMoney } from '@jeiger/ui';

import { AdsHeader, AdsStartNotice } from '@/components/ads/ads-header';
import { CampaignActions } from '@/components/ads/campaign-actions';
import { PromotionRows } from '@/components/ads/promotion-rows';
import { CsrfField } from '@/components/csrf-field';
import { Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { DataTable } from '@/components/table';
import { adsCampaignPath, adsTabPath } from '@/lib/ads-nav';
import { splitCampaigns } from '@/lib/ads-view';
import { can } from '@/lib/membership';
import { advertiser, campaigns } from '@/lib/server/ads';
import { canAt } from '@/lib/server/can';
import { membership } from '@/lib/server/memberships';
import { businessAds } from '@/lib/ads-owner';

const MARKETING = 'permission.marketing.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('ads');
  return { title: t('title') };
}

export default async function AdsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, MARKETING)) return <PermissionRequired permission={MARKETING} />;

  const [t, locale, list, payer, decision] = await Promise.all([
    getTranslations('ads'),
    getLocale(),
    campaigns(businessId),
    advertiser(businessId),
    canAt(businessId, 'ads.campaigns'),
  ]);
  const outcome = gateOutcome(decision);
  const canStart = outcome === 'allow';

  const csrf = <CsrfField />;

  return (
    <div className="flex flex-col gap-6">
      <AdsHeader
        businessId={businessId}
        permissions={mine.permissions}
        active=""
        done={query['done']}
      />

      {payer.ok && payer.data.status === 'past_due' ? (
        <output
          className="block rounded-md border border-danger px-3 py-2 text-sm"
          data-testid="ads-past-due"
        >
          {t('pastDue')}{' '}
          <Link
            href={adsTabPath(businessId, 'billing') as Route}
            className="text-link underline underline-offset-2"
          >
            {t('pastDueLink')}
          </Link>
        </output>
      ) : null}

      <AdsStartNotice businessId={businessId} outcome={outcome} />

      {list.ok ? (
        <Lists
          businessId={businessId}
          items={list.data}
          canStart={canStart}
          csrf={csrf}
          locale={locale}
        />
      ) : (
        <Panel title={t('campaigns.heading')}>
          <ReadNotice reason={list.reason} />
        </Panel>
      )}
    </div>
  );
}

async function Lists({
  businessId,
  items,
  canStart,
  csrf,
  locale,
}: {
  readonly businessId: string;
  readonly items: readonly AdCampaign[];
  readonly canStart: boolean;
  readonly csrf: React.ReactNode;
  readonly locale: string;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('ads');
  const { auctions, promotions } = splitCampaigns(items);
  const money = (minor: number | null, currency: string): string =>
    minor === null ? '—' : formatMoney(minor, currency, locale);

  return (
    <>
      <Panel
        title={t('campaigns.heading')}
        description={t('campaigns.hint')}
        actions={
          canStart ? (
            <Button asChild size="sm">
              <Link href={adsTabPath(businessId, 'new') as Route} data-testid="ads-new">
                {t('campaigns.new')}
              </Link>
            </Button>
          ) : undefined
        }
      >
        <DataTable
          caption={t('campaigns.heading')}
          empty={t('campaigns.empty')}
          columns={[
            { key: 'name', header: t('campaigns.name') },
            { key: 'status', header: t('campaigns.status') },
            { key: 'bid', header: t('campaigns.bid'), numeric: true },
            { key: 'daily', header: t('campaigns.daily'), numeric: true },
            { key: 'actions', header: '' },
          ]}
          rows={auctions.map((item) => ({
            key: item.id,
            cells: {
              name: (
                <Link
                  href={adsCampaignPath(businessId, item.id) as Route}
                  className="text-link underline underline-offset-2"
                  data-testid={`ads-campaign-link-${item.id}`}
                >
                  {item.name}
                </Link>
              ),
              status: (
                <Badge size="sm" data-testid={`ads-status-${item.id}`} data-status={item.status}>
                  {t(`statuses.${item.status}`)}
                </Badge>
              ),
              bid:
                item.bidModel === null
                  ? '—'
                  : `${money(item.bidMinor, item.currency)} ${item.bidModel.toUpperCase()}`,
              daily: money(item.dailyBudgetMinor, item.currency),
              actions: (
                <CampaignActions
                  owner={businessAds(businessId)}
                  campaign={item}
                  csrfField={csrf}
                  from="list"
                  canStart={canStart}
                />
              ),
            },
          }))}
        />
      </Panel>

      <Panel
        title={t('promotions.heading')}
        description={t('promotions.hint')}
        actions={
          canStart ? (
            <Button asChild size="sm" variant="secondary">
              <Link href={adsTabPath(businessId, 'promotions') as Route}>
                {t('promotions.buyHeading')}
              </Link>
            </Button>
          ) : undefined
        }
      >
        <PromotionRows
          businessId={businessId}
          items={promotions}
          canStart={canStart}
          csrf={csrf}
          locale={locale}
          from="list"
        />
      </Panel>
    </>
  );
}
