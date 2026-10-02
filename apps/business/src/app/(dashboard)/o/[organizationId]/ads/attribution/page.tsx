/**
 * An organization's offline attribution — its Conversion API keys (P101k ·
 * `ADS-3` over P101d; feature map §26 row 4 "Conversion API, Store Visits,
 * call tracking"; ADR-144).
 *
 * `permission.marketing.manage` at the organization. A key signs the
 * conversions the organization's own server reports for a unit it was served
 * (`x-jeiger-signature: t=…,v1=HMAC-SHA256(secret, "<t>.<body>")` beside the
 * key's id in `x-jeiger-conversion-key`). Creating one is
 * `@Requires('enterprise.ads')` and the service asks `ads_offline_attribution`,
 * so the button is drawn only where both would let it through; revoking is
 * never gated. A campaign's tracking numbers and offline figures are on the
 * campaign's own page.
 */

import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';
import {
  AD_UNIT_PARAM,
  AD_CONVERSION_KEY_HEADER,
  AD_CONVERSION_SIGNATURE_HEADER,
  AD_CONVERSION_SIGNATURE_TOLERANCE_SECONDS,
} from '@jeiger/contracts';

import { revokeConversionKeyAction } from '@/actions/organization-ads.actions';
import { ActionForm, Submit } from '@/components/action-form';
import { CsrfField } from '@/components/csrf-field';
import { ConversionKeyCreate } from '@/components/organizations/conversion-key-create';
import {
  OrganizationAdsHeader,
  OrganizationAdsStep,
} from '@/components/organizations/organization-ads-header';
import { gateOrganization } from '@/components/organizations/organization-gate';
import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import { Dash, DataTable } from '@/components/table';
import { ADS_MARKETING } from '@/lib/ads-owner';
import { formatInstant } from '@/lib/developer-view';
import { capabilityStepOf } from '@/lib/organization-capability';
import { organizationWritable } from '@/lib/organization-nav';
import { can } from '@/lib/server/can';
import { myFlagsOf } from '@/lib/server/flags';
import { conversionKeys } from '@/lib/server/organization-ads';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('organizations.ads');
  return { title: t('tabs.attribution') };
}

export default async function OrganizationAttributionPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ organizationId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ organizationId }, query] = await Promise.all([params, searchParams]);
  const gate = await gateOrganization(organizationId, ADS_MARKETING);
  if (!gate.ok) return gate.page;

  const [t, locale, keys, decision, flags] = await Promise.all([
    getTranslations('organizations.ads.attribution'),
    getLocale(),
    conversionKeys(organizationId),
    can('enterprise.ads'),
    myFlagsOf(['ads_offline_attribution']),
  ]);
  const step = organizationWritable(gate.organization.organization.status)
    ? capabilityStepOf(decision, flags.ads_offline_attribution)
    : 'closed';
  const csrf = <CsrfField />;

  return (
    <div className="flex flex-col gap-6">
      <OrganizationAdsHeader
        organizationId={organizationId}
        permissions={gate.organization.permissions}
        active="attribution"
        done={query['done']}
      />

      <Panel title={t('keysTitle')} description={t('keysHint')}>
        <div className="flex flex-col gap-4">
          {!keys.ok ? (
            <ReadNotice reason={keys.reason} />
          ) : keys.data.length === 0 ? (
            <EmptyNotice>{t('noKeys')}</EmptyNotice>
          ) : (
            <DataTable
              caption={t('keysTitle')}
              empty={t('noKeys')}
              columns={[
                { key: 'hint', header: t('hint'), mono: true },
                { key: 'created', header: t('created') },
                { key: 'used', header: t('lastUsed') },
                { key: 'state', header: t('state') },
              ]}
              rows={keys.data.map((key) => ({
                key: key.id,
                cells: {
                  hint: `${key.hint}…`,
                  created: formatInstant(key.createdAt, locale),
                  used: key.lastUsedAt === null ? <Dash /> : formatInstant(key.lastUsedAt, locale),
                  state:
                    key.revokedAt === null ? (
                      <ActionForm
                        action={revokeConversionKeyAction}
                        csrfField={csrf}
                        hidden={{ organizationId, keyId: key.id }}
                        className="inline"
                      >
                        <Submit
                          size="sm"
                          variant="ghost"
                          data-testid={`conversion-key-revoke-${key.id}`}
                        >
                          {t('revoke', { hint: key.hint })}
                        </Submit>
                      </ActionForm>
                    ) : (
                      <Badge size="sm" data-testid={`conversion-key-revoked-${key.id}`}>
                        {t('revoked')}
                      </Badge>
                    ),
                },
              }))}
            />
          )}
          {step === 'open' ? (
            <ConversionKeyCreate organizationId={organizationId} csrfField={csrf} />
          ) : (
            <OrganizationAdsStep step={step} />
          )}
        </div>
      </Panel>

      <Panel title={t('signTitle')} description={t('signHint')}>
        <ul className="list-disc space-y-1 pl-5 text-sm">
          <li>
            {t('signHeader', { header: AD_CONVERSION_SIGNATURE_HEADER })}{' '}
            <code className="font-mono text-xs">t=…,v1=…</code>
          </li>
          <li>{t('signKey', { header: AD_CONVERSION_KEY_HEADER })}</li>
          <li>{t('signTolerance', { seconds: AD_CONVERSION_SIGNATURE_TOLERANCE_SECONDS })}</li>
          {/* q987 · where the unit id a report names comes from. */}
          <li data-testid="sign-unit">
            {t('signUnit', { param: `?${AD_UNIT_PARAM}=…`, field: 'unitId' })}
          </li>
        </ul>
      </Panel>
    </div>
  );
}
