/**
 * A campaign's creative variants on its page (P101l · `ADS-3` over P101g):
 * each variant's kind, status and partner, opening its own page, and a new
 * one drafted here. Drafting is `@Requires('enterprise.ads')` and the service
 * asks `ads_creative_engine`, so the form is drawn by that step; the list is
 * drawn either way. Every variant is reviewed before it serves, and the
 * campaign's own creative serves when none is approved.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';
import type { AdCreativeVariant } from '@jeiger/contracts';

import { OrganizationAdsStep } from '@/components/organizations/organization-ads-header';
import { VariantForm } from '@/components/organizations/variant-form';
import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { adsCampaignConsolePath, organizationAds } from '@/lib/ads-owner';
import type { CapabilityStep } from '@/lib/organization-capability';
import type { ReadResult } from '@/lib/server/read';

export function variantPath(organizationId: string, campaignId: string, variantId: string): string {
  return `${adsCampaignConsolePath(organizationAds(organizationId), campaignId)}/creatives/${encodeURIComponent(variantId)}`;
}

export async function CampaignCreatives({
  organizationId,
  campaignId,
  variants,
  step,
  csrfField,
}: {
  readonly organizationId: string;
  readonly campaignId: string;
  readonly variants: ReadResult<readonly AdCreativeVariant[]>;
  readonly step: CapabilityStep;
  readonly csrfField: React.ReactNode;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('organizations.ads.creatives');
  return (
    <Panel title={t('title')} description={t('hint')}>
      <div className="flex flex-col gap-4">
        {!variants.ok ? (
          <ReadNotice reason={variants.reason} />
        ) : variants.data.length === 0 ? (
          <EmptyNotice>{t('empty')}</EmptyNotice>
        ) : (
          <DataTable
            caption={t('title')}
            empty={t('empty')}
            columns={[
              { key: 'headline', header: t('headline') },
              { key: 'kind', header: t('kind') },
              { key: 'partner', header: t('partner') },
              { key: 'status', header: t('status') },
            ]}
            rows={variants.data.map((variant) => ({
              key: variant.id,
              cells: {
                headline: (
                  <Link
                    href={variantPath(organizationId, campaignId, variant.id) as Route}
                    prefetch={false}
                    className="text-link underline underline-offset-2"
                    data-testid={`variant-link-${variant.id}`}
                  >
                    {variant.headline}
                  </Link>
                ),
                kind: t(`kinds.${variant.kind}`),
                partner:
                  variant.partner === null ? '—' : (variant.partner.name ?? t('partnerGone')),
                status: (
                  <Badge size="sm" data-status={variant.status}>
                    {t(`statuses.${variant.status}`)}
                  </Badge>
                ),
              },
            }))}
          />
        )}
        {step === 'open' ? (
          <VariantForm
            organizationId={organizationId}
            campaignId={campaignId}
            csrfField={csrfField}
          />
        ) : (
          <OrganizationAdsStep step={step} />
        )}
      </div>
    </Panel>
  );
}
