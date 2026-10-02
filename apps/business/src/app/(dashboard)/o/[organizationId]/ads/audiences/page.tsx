/**
 * An organization's audiences (P101l · `ADS-3` over P101g; feature map §26 row
 * 4 "Audiences, retargeting"; ADR-145).
 *
 * `permission.marketing.manage` at the organization. Each audience by its
 * rules — kind and bounds, the organization's own locations by name — and how
 * many unfinished campaigns name it; a campaign picks one on its own form.
 * Saving is `@Requires('enterprise.ads')` and the service asks `ads_audiences`,
 * so the builder is drawn by that step; the list is drawn either way, and
 * deleting is never gated.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { AudienceBuilder } from '@/components/organizations/audience-builder';
import {
  OrganizationAdsHeader,
  OrganizationAdsStep,
} from '@/components/organizations/organization-ads-header';
import { gateOrganization } from '@/components/organizations/organization-gate';
import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { ADS_MARKETING, adsConsolePath, organizationAds } from '@/lib/ads-owner';
import { audienceRuleText } from '@/lib/organization-audiences';
import { capabilityStepOf } from '@/lib/organization-capability';
import { organizationWritable } from '@/lib/organization-nav';
import { can } from '@/lib/server/can';
import { myFlagsOf } from '@/lib/server/flags';
import { organizationAudiences } from '@/lib/server/organization-ads';
import { locationsOf } from '@/lib/server/organizations';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('organizations.ads');
  return { title: t('tabs.audiences') };
}

export default async function OrganizationAudiencesPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ organizationId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ organizationId }, query] = await Promise.all([params, searchParams]);
  const gate = await gateOrganization(organizationId, ADS_MARKETING);
  if (!gate.ok) return gate.page;

  const [t, audiences, locations, decision, flags] = await Promise.all([
    getTranslations('organizations.ads.audiences'),
    organizationAudiences(organizationId),
    locationsOf(organizationId),
    can('enterprise.ads'),
    myFlagsOf(['ads_audiences']),
  ]);
  const step = organizationWritable(gate.organization.organization.status)
    ? capabilityStepOf(decision, flags.ads_audiences)
    : 'closed';
  const all = locations.ok ? locations.data : [];
  const name = new Map(
    all.map((location) => [location.businessId, location.businessName ?? t('gone')]),
  );
  const active = all
    .filter((location) => location.status === 'active')
    .map((location) => ({
      id: location.businessId,
      label: [location.businessName ?? t('gone'), location.storeCode]
        .filter((part): part is string => part !== null)
        .join(' · '),
    }));
  const owner = organizationAds(organizationId);

  return (
    <div className="flex flex-col gap-6">
      <OrganizationAdsHeader
        organizationId={organizationId}
        permissions={gate.organization.permissions}
        active="audiences"
        done={query['done']}
      />
      <Panel title={t('title')} description={t('hint')}>
        {!audiences.ok ? (
          <ReadNotice reason={audiences.reason} />
        ) : audiences.data.length === 0 ? (
          <EmptyNotice>{t('empty')}</EmptyNotice>
        ) : (
          <DataTable
            caption={t('title')}
            empty={t('empty')}
            columns={[
              { key: 'name', header: t('name') },
              { key: 'rules', header: t('rules') },
              { key: 'using', header: t('using'), numeric: true },
            ]}
            rows={audiences.data.map((audience) => ({
              key: audience.id,
              cells: {
                name: (
                  <Link
                    href={
                      `${adsConsolePath(owner, 'audiences')}/${encodeURIComponent(audience.id)}` as Route
                    }
                    prefetch={false}
                    className="text-link underline underline-offset-2"
                    data-testid={`audience-link-${audience.id}`}
                  >
                    {audience.name}
                  </Link>
                ),
                rules: (
                  <ul className="list-disc pl-4" data-testid={`audience-summary-${audience.id}`}>
                    {audience.rules.map((rule) => {
                      const text = audienceRuleText(rule, (id) => name.get(id) ?? t('gone'));
                      return (
                        <li key={rule.kind}>
                          {t(`summaries.${text.kind}`, {
                            days: text.days ?? 0,
                            event: text.event ?? '',
                            where: text.where ?? t('everyLocation'),
                          })}
                        </li>
                      );
                    })}
                  </ul>
                ),
                using: String(audience.campaignsUsing),
              },
            }))}
          />
        )}
      </Panel>
      <Panel title={t('newTitle')} description={t('newHint')}>
        {step === 'open' ? (
          <AudienceBuilder
            organizationId={organizationId}
            locations={active}
            csrfField={<CsrfField />}
          />
        ) : (
          <OrganizationAdsStep step={step} />
        )}
      </Panel>
    </div>
  );
}
