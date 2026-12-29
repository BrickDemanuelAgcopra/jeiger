/**
 * A new auction campaign (P93a · `ADS-1`; feature map §26 "Campaign wizard").
 *
 * Saving creates a **draft** — `POST …/ads/campaigns` checks only the shape and
 * ownership — and lands on the campaign's own page, where it is submitted for
 * review. Submission is where the budget bounds, the bid floor and billing are
 * checked (`bid_below_floor`, `budget_out_of_range`, `no_billing`), so a draft
 * can be written before anybody has chosen who pays.
 *
 * The form is drawn only when `can('ads.campaigns')` allows: the create route
 * carries `@Requires('ads.campaigns')`, and a form whose save always refused
 * would be worse than the sentence that says why.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { gateOutcome } from '@jeiger/contracts';

import { AdsHeader, AdsStartNotice } from '@/components/ads/ads-header';
import { CampaignForm } from '@/components/ads/campaign-form';
import { CsrfField } from '@/components/csrf-field';
import { Panel } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { can } from '@/lib/membership';
import { targetingOptions } from '@/lib/server/ads';
import { adSubjectOptions } from '@/lib/server/ads-subjects';
import { businessDetail } from '@/lib/server/business';
import { canAt } from '@/lib/server/can';
import { gallery, toPhotoOptions } from '@/lib/server/media';
import { membership } from '@/lib/server/memberships';

const MARKETING = 'permission.marketing.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('ads');
  return { title: t('tabs.new') };
}

export default async function NewCampaignPage({
  params,
}: {
  readonly params: Promise<{ businessId: string }>;
}): Promise<React.JSX.Element> {
  const { businessId } = await params;
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, MARKETING)) return <PermissionRequired permission={MARKETING} />;

  const [t, decision, detail, photos] = await Promise.all([
    getTranslations('ads'),
    canAt(businessId, 'ads.campaigns'),
    businessDetail(businessId),
    gallery(businessId),
  ]);
  const outcome = gateOutcome(decision);
  const name = detail.ok ? detail.data.name : mine.name;
  const subjects = outcome === 'allow' ? await adSubjectOptions(businessId, name) : [];
  // TASK-316 · read only when the form is drawn.
  const targets =
    outcome === 'allow' ? await targetingOptions(businessId, await getLocale()) : undefined;

  return (
    <div className="flex flex-col gap-6">
      <AdsHeader
        businessId={businessId}
        permissions={mine.permissions}
        active="new"
        done={undefined}
      />
      <AdsStartNotice businessId={businessId} outcome={outcome} />
      {outcome === 'allow' ? (
        <Panel title={t('tabs.new')} description={t('campaigns.hint')}>
          <CampaignForm
            businessId={businessId}
            csrfField={<CsrfField />}
            mode="full"
            subjects={subjects}
            photos={photos.ok ? toPhotoOptions(photos.data) : []}
            listingLocationId={detail.ok ? detail.data.locationId : null}
            timezone={detail.ok ? detail.data.timezone : null}
            {...(targets === undefined ? {} : { targets })}
          />
        </Panel>
      ) : null}
    </div>
  );
}
