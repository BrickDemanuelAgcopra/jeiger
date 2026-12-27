/**
 * An organization's advertising contracts (P101i · `ADS-3` over P101c;
 * feature map §26 row 4, §39 "invoicing terms"; ADR-143).
 *
 * `permission.marketing.manage` at the organization reads them — the key
 * `GET …/ads/contracts` asks. An administrator offers a contract (TASK-101j's
 * console); the organization's **billing member** accepts it: `POST …/accept`
 * asks `permission.billing.manage` here and `@Requires('enterprise.ads')`, and
 * makes the caller the one whose saved card every invoice under it is charged
 * to when it falls due — so the page says whether the viewer has a card, and
 * without one the API refuses `no_billing`. Whether a contract may be accepted
 * at all is the contracts' own transition table (`contractAcceptable`).
 */

import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, formatMoney } from '@jeiger/ui';

import { acceptAdContractAction } from '@/actions/organization-ads.actions';
import { ActionForm, Submit } from '@/components/action-form';
import { CsrfField } from '@/components/csrf-field';
import {
  OrganizationAdsHeader,
  OrganizationAdsStep,
} from '@/components/organizations/organization-ads-header';
import { gateOrganization } from '@/components/organizations/organization-gate';
import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { ADS_BILLING, ADS_MARKETING } from '@/lib/ads-owner';
import { contractAcceptable, contractsInOrder } from '@/lib/organization-ads';
import { capabilityStepOf } from '@/lib/organization-capability';
import { organizationWritable } from '@/lib/organization-nav';
import { paymentMethods } from '@/lib/server/billing';
import { can } from '@/lib/server/can';
import { organizationContracts } from '@/lib/server/organization-ads';
import { canAtOrganization, locationsOf } from '@/lib/server/organizations';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('organizations.ads');
  return { title: t('tabs.contracts') };
}

export default async function OrganizationContractsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ organizationId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ organizationId }, query] = await Promise.all([params, searchParams]);
  const gate = await gateOrganization(organizationId, ADS_MARKETING);
  if (!gate.ok) return gate.page;

  const billing = canAtOrganization(gate.organization, ADS_BILLING);
  const [t, locale, contracts, decision, cards, locations] = await Promise.all([
    getTranslations('organizations.ads'),
    getLocale(),
    organizationContracts(organizationId),
    can('enterprise.ads'),
    billing ? paymentMethods() : Promise.resolve(undefined),
    locationsOf(organizationId),
  ]);
  const step = organizationWritable(gate.organization.organization.status)
    ? capabilityStepOf(decision)
    : 'closed';
  const hasCard = cards?.ok === true && cards.data.items.length > 0;
  const locationName = new Map(
    (locations.ok ? locations.data : []).map((location) => [
      location.businessId,
      location.businessName ?? t('goneListing'),
    ]),
  );
  const csrf = <CsrfField />;

  return (
    <div className="flex flex-col gap-6">
      <OrganizationAdsHeader
        organizationId={organizationId}
        permissions={gate.organization.permissions}
        active="contracts"
        done={query['done']}
      />
      {!contracts.ok ? (
        <ReadNotice reason={contracts.reason} />
      ) : contracts.data.length === 0 ? (
        <Panel title={t('contracts.title')}>
          <EmptyNotice>{t('contracts.empty')}</EmptyNotice>
        </Panel>
      ) : (
        contractsInOrder(contracts.data).map((contract) => {
          const money = (minor: number | null): string =>
            minor === null ? '—' : formatMoney(minor, contract.currency, locale);
          return (
            <Panel
              key={contract.id}
              title={t('contracts.heading', { from: contract.startsOn })}
              description={contract.note ?? undefined}
              actions={
                <span className="flex flex-wrap gap-2">
                  <Badge
                    size="sm"
                    data-testid={`contract-status-${contract.id}`}
                    data-status={contract.status}
                  >
                    {t(`contracts.statuses.${contract.status}`)}
                  </Badge>
                  {contract.billingStatus === 'past_due' ? (
                    <Badge size="sm" tone="warning">
                      {t('contracts.pastDue')}
                    </Badge>
                  ) : null}
                </span>
              }
            >
              <div className="flex flex-col gap-4" data-testid={`contract-${contract.id}`}>
                <dl className="grid gap-3 text-sm sm:grid-cols-3">
                  <div>
                    <dt className="text-foreground-muted">{t('contracts.term')}</dt>
                    <dd>
                      {contract.endsOn === null
                        ? t('contracts.openEnded', { from: contract.startsOn })
                        : t('contracts.between', { from: contract.startsOn, to: contract.endsOn })}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-foreground-muted">{t('contracts.invoicing')}</dt>
                    <dd>
                      {t(`contracts.periods.${contract.invoicePeriod}`)} ·{' '}
                      {t('contracts.net', { days: contract.netDays })}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-foreground-muted">{t('contracts.clock')}</dt>
                    <dd>
                      {contract.currency} · {contract.timezone}
                    </dd>
                  </div>
                </dl>
                <DataTable
                  caption={t('contracts.lines')}
                  empty={t('contracts.noLines')}
                  columns={[
                    { key: 'product', header: t('contracts.product') },
                    { key: 'pricing', header: t('contracts.pricing') },
                    { key: 'price', header: t('contracts.price'), numeric: true },
                    { key: 'cap', header: t('contracts.cap'), numeric: true },
                    { key: 'covers', header: t('contracts.covers') },
                  ]}
                  rows={contract.lines.map((line) => ({
                    key: line.id,
                    cells: {
                      product: t(`form.products.${line.product}`),
                      pricing: t(`contracts.pricings.${line.pricing}`),
                      price: money(line.priceMinor),
                      cap: money(line.dailyCapMinor),
                      covers:
                        line.locationIds.length === 0
                          ? t('contracts.everyLocation')
                          : line.locationIds
                              .map((id) => locationName.get(id) ?? t('goneListing'))
                              .join(', '),
                    },
                  }))}
                />
                {contract.endNote === null ? null : (
                  <p className="text-sm text-foreground-muted">
                    {t('contracts.endNote', { note: contract.endNote })}
                  </p>
                )}
                {!contractAcceptable(contract) ? null : !billing ? (
                  <p className="text-sm text-foreground-muted" data-testid="contract-needs-billing">
                    {t('contracts.needsBilling')}
                  </p>
                ) : step !== 'open' ? (
                  <OrganizationAdsStep step={step} />
                ) : (
                  <ActionForm
                    action={acceptAdContractAction}
                    csrfField={csrf}
                    hidden={{ organizationId, contractId: contract.id }}
                    className="flex flex-col gap-2"
                  >
                    <p className="text-sm text-foreground-muted" data-testid="contract-card">
                      {hasCard ? t('contracts.cardSaved') : t('contracts.cardMissing')}
                    </p>
                    <div>
                      <Submit size="sm" data-testid={`contract-accept-${contract.id}`}>
                        {t('contracts.accept')}
                      </Submit>
                    </div>
                  </ActionForm>
                )}
              </div>
            </Panel>
          );
        })
      )}
    </div>
  );
}
