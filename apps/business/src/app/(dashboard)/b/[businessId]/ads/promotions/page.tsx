/**
 * Promotions (P93a · `ADS-2`; feature map §26 "Event Boost, Spotlight,
 * Featured placement in masonry" — Business column "Buy").
 *
 * The packages come from `GET /ads/packages`, priced for this listing's
 * country; the catalogue **ships empty** (P79), so a deployment where nobody
 * has put a package on sale says so. Spotlight is P68's dating consumable and
 * is not sold here.
 *
 * Buying carries `@Requires('ads.campaigns')`, so the checkout is drawn only
 * when `can()` allows; the list of what was bought — and Cancel on it — is
 * drawn regardless, because cancelling something already paid for is never
 * gated.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { gateOutcome } from '@jeiger/contracts';

import { AdsHeader, AdsStartNotice } from '@/components/ads/ads-header';
import { PromotionCheckout } from '@/components/ads/promotion-checkout';
import { PromotionRows } from '@/components/ads/promotion-rows';
import { CsrfField } from '@/components/csrf-field';
import { Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { adsTabPath } from '@/lib/ads-nav';
import { splitCampaigns } from '@/lib/ads-view';
import { can } from '@/lib/membership';
import { adPackages, campaigns } from '@/lib/server/ads';
import { adSubjectOptions } from '@/lib/server/ads-subjects';
import { businessDetail } from '@/lib/server/business';
import { canAt } from '@/lib/server/can';
import { stripePublishableKey } from '@/lib/server/env';
import { gallery, toPhotoOptions } from '@/lib/server/media';
import { membership } from '@/lib/server/memberships';

const MARKETING = 'permission.marketing.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('ads');
  return { title: t('tabs.promotions') };
}

export default async function PromotionsPage({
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

  const [t, locale, decision, list, packages, detail, photos] = await Promise.all([
    getTranslations('ads'),
    getLocale(),
    canAt(businessId, 'ads.campaigns'),
    campaigns(businessId),
    adPackages(mine.country),
    businessDetail(businessId),
    gallery(businessId),
  ]);
  const outcome = gateOutcome(decision);
  const csrf = <CsrfField />;
  const subjects =
    outcome === 'allow'
      ? await adSubjectOptions(businessId, detail.ok ? detail.data.name : mine.name)
      : [];

  return (
    <div className="flex flex-col gap-6">
      <AdsHeader
        businessId={businessId}
        permissions={mine.permissions}
        active="promotions"
        done={query['done']}
      />
      <AdsStartNotice businessId={businessId} outcome={outcome} />

      {outcome === 'allow' ? (
        <Panel title={t('promotions.buyHeading')} description={t('promotions.hint')}>
          {packages.ok ? (
            <PromotionCheckout
              businessId={businessId}
              csrfField={csrf}
              packages={packages.data}
              subjects={subjects}
              photos={photos.ok ? toPhotoOptions(photos.data) : []}
              listingLocationId={detail.ok ? detail.data.locationId : null}
              publishableKey={stripePublishableKey()}
              donePath={`${adsTabPath(businessId, 'promotions')}?done=bought`}
              locale={locale}
            />
          ) : (
            <ReadNotice reason={packages.reason} />
          )}
        </Panel>
      ) : null}

      <Panel title={t('promotions.heading')}>
        {list.ok ? (
          <PromotionRows
            businessId={businessId}
            items={splitCampaigns(list.data).promotions}
            canStart={outcome === 'allow'}
            csrf={csrf}
            locale={locale}
            from="promotions"
          />
        ) : (
          <ReadNotice reason={list.reason} />
        )}
      </Panel>
    </div>
  );
}
