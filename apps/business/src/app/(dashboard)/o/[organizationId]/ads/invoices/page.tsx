/**
 * An organization's advertising invoices (P101i · `ADS-3` over P101c; feature
 * map §39 "invoicing terms").
 *
 * `permission.billing.manage` at the organization, the key both invoice
 * routes ask. Each is a contract period's spend and flat fees, charged to the
 * billing member's saved card when it falls due (the period's end plus the
 * contract's net days). A **failed** one is paid here on-session — the way
 * out of past due — through the listing's own pay control over an owner;
 * paying is never behind the plan.
 */

import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, formatMoney } from '@jeiger/ui';

import { InvoicePay } from '@/components/ads/invoice-pay';
import { CsrfField } from '@/components/csrf-field';
import { OrganizationAdsHeader } from '@/components/organizations/organization-ads-header';
import { gateOrganization } from '@/components/organizations/organization-gate';
import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import { Dash, DataTable } from '@/components/table';
import { ADS_BILLING, adsInvoicesPath, organizationAds } from '@/lib/ads-owner';
import { formatInstant } from '@/lib/developer-view';
import { stripePublishableKey } from '@/lib/server/env';
import { organizationAdInvoices } from '@/lib/server/organization-ads';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('organizations.ads');
  return { title: t('tabs.invoices') };
}

export default async function OrganizationAdInvoicesPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ organizationId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ organizationId }, query] = await Promise.all([params, searchParams]);
  const gate = await gateOrganization(organizationId, ADS_BILLING);
  if (!gate.ok) return gate.page;

  const [t, tAds, locale, invoices] = await Promise.all([
    getTranslations('organizations.ads'),
    getTranslations('ads'),
    getLocale(),
    organizationAdInvoices(organizationId),
  ]);
  const owner = organizationAds(organizationId);
  const publishableKey = stripePublishableKey();
  const csrf = <CsrfField />;

  return (
    <div className="flex flex-col gap-6">
      <OrganizationAdsHeader
        organizationId={organizationId}
        permissions={gate.organization.permissions}
        active="invoices"
        done={query['done']}
      />
      <Panel title={t('invoices.title')} description={t('invoices.hint')}>
        {!invoices.ok ? (
          <ReadNotice reason={invoices.reason} />
        ) : invoices.data.length === 0 ? (
          <EmptyNotice>{t('invoices.empty')}</EmptyNotice>
        ) : (
          <div className="flex flex-col gap-3">
            {publishableKey === undefined ? (
              <p className="text-sm text-foreground-muted">{t('invoices.noStripe')}</p>
            ) : null}
            <DataTable
              caption={t('invoices.title')}
              empty={t('invoices.empty')}
              columns={[
                { key: 'period', header: tAds('billing.period') },
                { key: 'amount', header: tAds('billing.amount'), numeric: true },
                { key: 'status', header: tAds('billing.invoiceStatus') },
                { key: 'due', header: t('invoices.due') },
                { key: 'attempts', header: tAds('billing.attempts'), numeric: true },
                { key: 'pay', header: '' },
              ]}
              rows={invoices.data.map((invoice) => ({
                key: invoice.id,
                cells: {
                  period: `${invoice.periodStart} – ${invoice.periodEnd}`,
                  amount: formatMoney(invoice.amountMinor, invoice.currency, locale),
                  status: (
                    <Badge
                      size="sm"
                      data-testid={`invoice-status-${invoice.id}`}
                      data-status={invoice.status}
                    >
                      {tAds(`invoiceStatuses.${invoice.status}`)}
                    </Badge>
                  ),
                  due: invoice.dueAt === null ? <Dash /> : formatInstant(invoice.dueAt, locale),
                  attempts: String(invoice.attempts),
                  pay:
                    invoice.status === 'failed' ? (
                      <InvoicePay
                        owner={owner}
                        invoice={invoice}
                        csrfField={csrf}
                        publishableKey={publishableKey}
                        donePath={`${adsInvoicesPath(owner)}?done=paid`}
                        locale={locale}
                      />
                    ) : (
                      <Dash />
                    ),
                },
              }))}
            />
          </div>
        )}
      </Panel>
    </div>
  );
}
