/**
 * One creative variant of an organization's campaign (P101l · `ADS-3` over
 * P101g; ADR-145 §3): what it says, its partner and their answer, how a
 * dynamic one fills for each covered location, the review note, its moves
 * (`variantMovesFor` — the variant table for the organization: submit a draft,
 * recall one waiting for its partner, retire), and the editor while it is a
 * draft, rejected or declined (saving returns it to draft). Submitting and
 * editing are drawn by the `can('enterprise.ads')` step with
 * `ads_creative_engine`; recalling and retiring never are.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';

import { moveVariantAction } from '@/actions/organization-ads.actions';
import { ActionForm, Submit } from '@/components/action-form';
import { CsrfField } from '@/components/csrf-field';
import {
  OrganizationAdsHeader,
  OrganizationAdsStep,
} from '@/components/organizations/organization-ads-header';
import { gateOrganization } from '@/components/organizations/organization-gate';
import { VariantForm } from '@/components/organizations/variant-form';
import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { ADS_MARKETING, adsCampaignConsolePath, organizationAds } from '@/lib/ads-owner';
import { capabilityStepOf } from '@/lib/organization-capability';
import { variantEditable, variantMovesFor } from '@/lib/organization-creatives';
import { organizationWritable } from '@/lib/organization-nav';
import { can } from '@/lib/server/can';
import { myFlagsOf } from '@/lib/server/flags';
import { campaignCreative } from '@/lib/server/organization-ads';
import { locationsOf } from '@/lib/server/organizations';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('organizations.ads.creatives');
  return { title: t('one') };
}

export default async function OrganizationVariantPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ organizationId: string; campaignId: string; variantId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ organizationId, campaignId, variantId }, query] = await Promise.all([
    params,
    searchParams,
  ]);
  const gate = await gateOrganization(organizationId, ADS_MARKETING);
  if (!gate.ok) return gate.page;

  const read = await campaignCreative(organizationId, campaignId, variantId);
  if (!read.ok && read.reason === 'not_found') notFound();
  const [t, decision, flags, locations] = await Promise.all([
    getTranslations('organizations.ads.creatives'),
    can('enterprise.ads'),
    myFlagsOf(['ads_creative_engine']),
    locationsOf(organizationId),
  ]);
  const step = organizationWritable(gate.organization.organization.status)
    ? capabilityStepOf(decision, flags.ads_creative_engine)
    : 'closed';
  const owner = organizationAds(organizationId);
  const name = new Map(
    (locations.ok ? locations.data : []).map((location) => [
      location.businessId,
      location.businessName ?? t('partnerGone'),
    ]),
  );
  const csrf = <CsrfField />;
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
  const variant = read.data;
  const moves = variantMovesFor(variant).filter((move) => move !== 'submit' || step === 'open');

  return (
    <div className="flex flex-col gap-6">
      {header}
      <p>
        <Link
          href={adsCampaignConsolePath(owner, campaignId) as Route}
          prefetch={false}
          className="text-sm text-link underline underline-offset-2"
        >
          {t('back')}
        </Link>
      </p>

      <Panel
        title={variant.headline}
        description={t(`kinds.${variant.kind}`)}
        actions={
          <Badge size="sm" data-testid="variant-status" data-status={variant.status}>
            {t(`statuses.${variant.status}`)}
          </Badge>
        }
      >
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <div className="sm:col-span-2">
            <dt className="text-foreground-muted">{t('body')}</dt>
            <dd>{variant.body ?? '—'}</dd>
          </div>
          {variant.partner === null ? null : (
            <div className="sm:col-span-2">
              <dt className="text-foreground-muted">{t('partner')}</dt>
              <dd data-testid="variant-partner-name">
                {variant.partner.name ?? t('partnerGone')}
                {' · '}
                {variant.partnerDecidedAt === null ? t('partnerWaiting') : t('partnerAnswered')}
              </dd>
            </div>
          )}
          {variant.reviewNote === null ? null : (
            <div className="sm:col-span-2">
              <dt className="text-foreground-muted">{t('reviewNote')}</dt>
              <dd>{variant.reviewNote}</dd>
            </div>
          )}
        </dl>
      </Panel>

      {variant.kind !== 'dynamic' ? null : (
        <Panel title={t('previewsTitle')} description={t('previewsHint')}>
          {variant.previews.length === 0 ? (
            <EmptyNotice>{t('noPreviews')}</EmptyNotice>
          ) : (
            <DataTable
              caption={t('previewsTitle')}
              empty={t('noPreviews')}
              columns={[
                { key: 'location', header: t('location') },
                { key: 'headline', header: t('headline') },
                { key: 'body', header: t('body') },
                { key: 'served', header: t('served') },
              ]}
              rows={variant.previews.map((preview) => ({
                key: preview.businessId,
                cells: {
                  location: name.get(preview.businessId) ?? t('partnerGone'),
                  headline: preview.headline ?? '—',
                  body: preview.body ?? '—',
                  served: preview.served ? t('yes') : t('no'),
                },
              }))}
            />
          )}
        </Panel>
      )}

      <Panel title={t('moves')}>
        <div className="flex flex-col gap-3">
          {moves.length === 0 ? (
            <p className="text-sm text-foreground-muted">{t('noMoves')}</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {moves.map((move) => (
                <ActionForm
                  key={move}
                  action={moveVariantAction}
                  csrfField={csrf}
                  hidden={{ organizationId, campaignId, variantId, move }}
                  className="inline"
                >
                  <Submit
                    size="sm"
                    variant={move === 'submit' ? 'primary' : 'secondary'}
                    data-testid={`variant-${move}`}
                  >
                    {t(`moveLabels.${move}`)}
                  </Submit>
                </ActionForm>
              ))}
            </div>
          )}
          {variant.status === 'draft' && step !== 'open' ? (
            <OrganizationAdsStep step={step} />
          ) : null}
        </div>
      </Panel>

      {!variantEditable(variant.status) || step !== 'open' ? null : (
        <Panel title={t('edit')}>
          <VariantForm
            key={variant.updatedAt}
            organizationId={organizationId}
            campaignId={campaignId}
            variant={variant}
            csrfField={csrf}
          />
        </Panel>
      )}
    </div>
  );
}
