/**
 * Bought promotions (P93a · `ADS-2`), with Cancel where the buyer may still
 * cancel — `campaignCancellableByBuyer`, the transition table's column. A
 * promotion cancelled before it goes live is refunded in full; one already
 * running is not (PRD §12 q515), which is the API's decision and not drawn
 * here as a promise.
 */

import { getTranslations } from 'next-intl/server';
import { Badge, formatMoney } from '@jeiger/ui';
import type { AdCampaign } from '@jeiger/contracts';

import { CampaignActions } from '@/components/ads/campaign-actions';
import { DataTable } from '@/components/table';
import { businessAds } from '@/lib/ads-owner';

export async function PromotionRows({
  businessId,
  items,
  canStart,
  csrf,
  locale,
  from,
}: {
  readonly businessId: string;
  readonly items: readonly AdCampaign[];
  readonly canStart: boolean;
  readonly csrf: React.ReactNode;
  readonly locale: string;
  readonly from: 'list' | 'promotions';
}): Promise<React.JSX.Element> {
  const t = await getTranslations('ads');
  return (
    <DataTable
      caption={t('promotions.heading')}
      empty={t('promotions.empty')}
      columns={[
        { key: 'name', header: t('campaigns.name') },
        { key: 'status', header: t('campaigns.status') },
        { key: 'price', header: t('promotions.price'), numeric: true },
        { key: 'actions', header: '' },
      ]}
      rows={items.map((item) => ({
        key: item.id,
        cells: {
          name: (
            <span className="flex flex-col">
              <span className="font-medium">{item.creative.headline}</span>
              <span className="text-xs text-foreground-muted">
                {t(`kinds.${item.kind}`)}
                {item.statusNote === null ? '' : ` · ${item.statusNote}`}
              </span>
            </span>
          ),
          status: (
            <Badge size="sm" data-testid={`ads-status-${item.id}`} data-status={item.status}>
              {t(`statuses.${item.status}`)}
            </Badge>
          ),
          price:
            item.priceMinor === null ? '—' : formatMoney(item.priceMinor, item.currency, locale),
          actions: (
            <CampaignActions
              owner={businessAds(businessId)}
              campaign={item}
              csrfField={csrf}
              from={from}
              canStart={canStart}
            />
          ),
        },
      }))}
    />
  );
}
