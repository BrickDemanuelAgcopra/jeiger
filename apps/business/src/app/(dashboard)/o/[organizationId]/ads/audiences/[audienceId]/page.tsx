/**
 * One of an organization's audiences (P101l · `ADS-3` over P101g): its rules
 * in the builder, saved again under `@Requires('enterprise.ads')` and
 * `ads_audiences` (a running campaign naming it is targeted by the new rules
 * within one cache lifetime), and deleting it — never gated, refused
 * `audience_in_use` while an unfinished campaign names it, which the page says
 * before offering the button.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { deleteAudienceAction } from '@/actions/organization-ads.actions';
import { ActionForm, Submit } from '@/components/action-form';
import { CsrfField } from '@/components/csrf-field';
import { AudienceBuilder } from '@/components/organizations/audience-builder';
import {
  OrganizationAdsHeader,
  OrganizationAdsStep,
} from '@/components/organizations/organization-ads-header';
import { gateOrganization } from '@/components/organizations/organization-gate';
import { Panel, ReadNotice } from '@/components/panel';
import { ADS_MARKETING, adsConsolePath, organizationAds } from '@/lib/ads-owner';
import { capabilityStepOf } from '@/lib/organization-capability';
import { organizationWritable } from '@/lib/organization-nav';
import { can } from '@/lib/server/can';
import { myFlagsOf } from '@/lib/server/flags';
import { organizationAudience } from '@/lib/server/organization-ads';
import { locationsOf } from '@/lib/server/organizations';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('organizations.ads');
  return { title: t('tabs.audiences') };
}

export default async function OrganizationAudiencePage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ organizationId: string; audienceId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ organizationId, audienceId }, query] = await Promise.all([params, searchParams]);
  const gate = await gateOrganization(organizationId, ADS_MARKETING);
  if (!gate.ok) return gate.page;

  const read = await organizationAudience(organizationId, audienceId);
  if (!read.ok && read.reason === 'not_found') notFound();
  const [t, locations, decision, flags] = await Promise.all([
    getTranslations('organizations.ads.audiences'),
    locationsOf(organizationId),
    can('enterprise.ads'),
    myFlagsOf(['ads_audiences']),
  ]);
  const step = organizationWritable(gate.organization.organization.status)
    ? capabilityStepOf(decision, flags.ads_audiences)
    : 'closed';
  const owner = organizationAds(organizationId);
  const active = (locations.ok ? locations.data : [])
    .filter((location) => location.status === 'active')
    .map((location) => ({
      id: location.businessId,
      label: [location.businessName ?? t('gone'), location.storeCode]
        .filter((part): part is string => part !== null)
        .join(' · '),
    }));

  return (
    <div className="flex flex-col gap-6">
      <OrganizationAdsHeader
        organizationId={organizationId}
        permissions={gate.organization.permissions}
        active="audiences"
        done={query['done']}
      />
      <p>
        <Link
          href={adsConsolePath(owner, 'audiences') as Route}
          prefetch={false}
          className="text-sm text-link underline underline-offset-2"
        >
          {t('back')}
        </Link>
      </p>
      {!read.ok ? (
        <ReadNotice reason={read.reason} />
      ) : (
        <>
          <Panel
            title={read.data.name}
            description={t('usedBy', { count: read.data.campaignsUsing })}
          >
            {step === 'open' ? (
              <AudienceBuilder
                key={read.data.updatedAt}
                organizationId={organizationId}
                locations={active}
                audience={read.data}
                csrfField={<CsrfField />}
              />
            ) : (
              <OrganizationAdsStep step={step} />
            )}
          </Panel>
          <Panel title={t('deleteTitle')}>
            {read.data.campaignsUsing > 0 ? (
              <p className="text-sm text-foreground-muted" data-testid="audience-in-use">
                {t('inUse', { count: read.data.campaignsUsing })}
              </p>
            ) : (
              <ActionForm
                action={deleteAudienceAction}
                csrfField={<CsrfField />}
                hidden={{ organizationId, audienceId }}
                className="flex flex-col gap-2"
              >
                <p className="text-sm text-foreground-muted">{t('deleteHint')}</p>
                <div>
                  <Submit size="sm" variant="danger" data-testid="audience-delete">
                    {t('delete')}
                  </Submit>
                </div>
              </ActionForm>
            )}
          </Panel>
        </>
      )}
    </div>
  );
}
