/**
 * Who pays for a listing's advertising, and its invoices (P93a · `ADS-1`;
 * P79's billing member, PRD §12 q501, q516).
 *
 * ## Two permissions over one screen, each half named after its route
 *
 * `GET …/ads/advertiser` asks `permission.marketing.manage`; `PUT` the same
 * path, the invoices and paying one ask `permission.billing.manage`. So this
 * page is reached on either, draws each half its viewer may read, and in place
 * of the half it may not says which permission that needs (P54) — a Billing
 * Only member pays invoices without seeing who pays; a Marketing member sees
 * who pays without being offered a card form that would 403.
 *
 * ## `past_due` is the way campaigns stop
 *
 * A failed daily invoice marks the advertiser `past_due`, which stops every
 * auction campaign from serving (`AdServerService`) until the invoice is paid
 * by hand here. The card the daily invoice uses is the billing member's saved
 * one, managed on the account's Billing section — linked, not duplicated.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, formatMoney } from '@jeiger/ui';

import { becomeAdBillingMember } from '@/actions/ads.actions';
import { ActionForm, Submit } from '@/components/action-form';
import { AdsHeader } from '@/components/ads/ads-header';
import { InvoicePay } from '@/components/ads/invoice-pay';
import { CsrfField } from '@/components/csrf-field';
import { Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { DataTable } from '@/components/table';
import { adsTabPath } from '@/lib/ads-nav';
import { can } from '@/lib/membership';
import { businessPath } from '@/lib/routes';
import { adCredits, adInvoices, advertiser } from '@/lib/server/ads';
import { stripePublishableKey } from '@/lib/server/env';

import { membership, viewerId } from '@/lib/server/memberships';
import { businessAds } from '@/lib/ads-owner';

const MARKETING = 'permission.marketing.manage';
const BILLING = 'permission.billing.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('ads');
  return { title: t('tabs.billing') };
}

export default async function AdsBillingPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  const marketing = can(mine, MARKETING);
  const billing = can(mine, BILLING);
  if (!marketing && !billing) return <PermissionRequired permission={BILLING} />;

  const [t, locale, payer, invoices, credits, me] = await Promise.all([
    getTranslations('ads'),
    getLocale(),
    marketing ? advertiser(businessId) : Promise.resolve(undefined),
    billing ? adInvoices(businessId) : Promise.resolve(undefined),
    // TASK-318 · the same permission as the invoices a credit is spent on.
    billing ? adCredits(businessId) : Promise.resolve(undefined),
    viewerId(),
  ]);
  const publishableKey = stripePublishableKey();
  const csrf = <CsrfField />;

  return (
    <div className="flex flex-col gap-6">
      <AdsHeader
        businessId={businessId}
        permissions={mine.permissions}
        active="billing"
        done={query['done']}
      />

      <Panel title={t('billing.heading')} description={t('billing.hint')}>
        <div className="flex flex-col gap-4">
          {payer === undefined ? (
            <p className="text-sm text-foreground-muted" data-testid="ads-payer-needs-marketing">
              {t('billing.payerNeedsMarketing', { permission: MARKETING })}
            </p>
          ) : !payer.ok ? (
            <ReadNotice reason={payer.reason} />
          ) : (
            <dl className="grid gap-3 text-sm sm:grid-cols-3" data-testid="ads-payer">
              <div>
                <dt className="text-foreground-muted">{t('billing.heading')}</dt>
                <dd data-testid="ads-payer-who">
                  {payer.data.billingUserId === null
                    ? t('billing.nobody')
                    : t('billing.payer', {
                        who:
                          payer.data.billingUserId === me ? t('billing.you') : t('billing.someone'),
                      })}
                </dd>
              </div>
              <div>
                <dt className="text-foreground-muted">{t('billing.card')}</dt>
                <dd>
                  {payer.data.hasPaymentMethod ? t('billing.hasCard') : t('billing.noCard')}{' '}
                  {billing && !payer.data.hasPaymentMethod ? (
                    <Link
                      href={businessPath(businessId, 'billing') as Route}
                      className="text-link underline underline-offset-2"
                    >
                      {t('billing.cardLink')}
                    </Link>
                  ) : null}
                </dd>
              </div>
              <div>
                <dt className="text-foreground-muted">{t('billing.status')}</dt>
                <dd>
                  <Badge
                    size="sm"
                    data-testid="ads-advertiser-status"
                    data-status={payer.data.status}
                  >
                    {t(`advertiserStatuses.${payer.data.status}`)}
                  </Badge>
                </dd>
              </div>
            </dl>
          )}

          {billing ? (
            payer?.ok === true && payer.data.billingUserId === me ? null : (
              <ActionForm
                action={becomeAdBillingMember}
                csrfField={csrf}
                hidden={{ businessId }}
                label={t('billing.become')}
              >
                <p className="text-sm text-foreground-muted">{t('billing.becomeHint')}</p>
                <Submit size="sm" data-testid="ads-become-payer">
                  {t('billing.become')}
                </Submit>
              </ActionForm>
            )
          ) : (
            <p className="text-sm text-foreground-muted" data-testid="ads-needs-billing">
              {t('billing.needsBilling', { permission: BILLING })}
            </p>
          )}
        </div>
      </Panel>

      {/*
       * TASK-318 · `ADS-4`. Drawn only once there is something to show: an
       * advertiser nobody ever credited sees no empty ledger. A credit is
       * spent on the next invoice's auction spend and is never paid out.
       */}
      {credits?.ok === true && credits.data.entries.length > 0 ? (
        <Panel title={t('billing.credits')} description={t('billing.creditsHint')}>
          <div className="flex flex-col gap-4" data-testid="ads-credits">
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {credits.data.balances.map((balance) => (
                <div key={balance.currency} className="rounded-md border border-border px-3 py-2">
                  <dt className="text-xs text-foreground-muted">{t('billing.creditLeft')}</dt>
                  <dd
                    className="text-lg font-medium tabular-nums"
                    data-testid={`ads-credit-balance-${balance.currency}`}
                  >
                    {formatMoney(balance.balanceMinor, balance.currency, locale)}
                  </dd>
                </div>
              ))}
            </dl>
            <DataTable
              caption={t('billing.credits')}
              empty={t('billing.invoicesEmpty')}
              columns={[
                { key: 'day', header: t('billing.creditDay'), mono: true },
                { key: 'what', header: t('billing.creditWhat') },
                { key: 'amount', header: t('billing.amount'), numeric: true },
                { key: 'reason', header: t('billing.creditReason') },
              ]}
              rows={credits.data.entries.map((entry) => ({
                key: entry.id,
                cells: {
                  day: entry.createdAt.slice(0, 10),
                  what: t(`billing.creditKinds.${entry.kind}`),
                  amount: formatMoney(
                    entry.kind === 'grant' ? entry.amountMinor : -entry.amountMinor,
                    entry.currency,
                    locale,
                  ),
                  reason: entry.reason ?? '—',
                },
              }))}
            />
          </div>
        </Panel>
      ) : null}

      <Panel title={t('billing.invoices')}>
        {invoices === undefined ? (
          <p className="text-sm text-foreground-muted" data-testid="ads-invoices-need-billing">
            {t('billing.invoicesNeedBilling', { permission: BILLING })}
          </p>
        ) : !invoices.ok ? (
          <ReadNotice reason={invoices.reason} />
        ) : (
          <DataTable
            caption={t('billing.invoices')}
            empty={t('billing.invoicesEmpty')}
            columns={[
              { key: 'period', header: t('billing.period'), mono: true },
              { key: 'amount', header: t('billing.amount'), numeric: true },
              { key: 'status', header: t('billing.invoiceStatus') },
              { key: 'attempts', header: t('billing.attempts'), numeric: true },
              { key: 'pay', header: '' },
            ]}
            rows={invoices.data.map((invoice) => ({
              key: invoice.id,
              cells: {
                period:
                  invoice.periodStart === invoice.periodEnd
                    ? invoice.periodStart
                    : `${invoice.periodStart} – ${invoice.periodEnd}`,
                amount:
                  invoice.emailMinor + invoice.syndicatedMinor === 0 ? (
                    formatMoney(invoice.amountMinor, invoice.currency, locale)
                  ) : (
                    <span>
                      {formatMoney(invoice.amountMinor, invoice.currency, locale)}
                      <span
                        className="block text-xs text-foreground-muted"
                        data-testid={`ads-invoice-parts-${invoice.id}`}
                      >
                        {t('billing.amountParts', {
                          email: formatMoney(invoice.emailMinor, invoice.currency, locale),
                          networks: formatMoney(invoice.syndicatedMinor, invoice.currency, locale),
                        })}
                      </span>
                    </span>
                  ),
                status: (
                  <Badge size="sm" data-status={invoice.status}>
                    {t(`invoiceStatuses.${invoice.status}`)}
                  </Badge>
                ),
                attempts: String(invoice.attempts),
                pay:
                  invoice.status === 'failed' ? (
                    <InvoicePay
                      owner={businessAds(businessId)}
                      invoice={invoice}
                      csrfField={csrf}
                      publishableKey={publishableKey}
                      donePath={`${adsTabPath(businessId, 'billing')}?done=paid`}
                      locale={locale}
                    />
                  ) : null,
              },
            }))}
          />
        )}
      </Panel>
    </div>
  );
}
