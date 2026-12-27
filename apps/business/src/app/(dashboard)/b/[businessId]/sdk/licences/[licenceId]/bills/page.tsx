/**
 * One SDK licence's bills: the monthly licence invoices and the rev-share
 * statements, who pays them, paying a failed one and declaring a month's
 * gross (TASK-107k · `MON-4`; TASK-107d's `…/invoices`, `…/invoices/:id/pay`,
 * `…/payer` and `…/rev-share`; ADR-173).
 *
 * Reached from the licence, so it is drawn on the licence read's key
 * (`permission.developer.manage`) — and every read and write of money here
 * asks `permission.billing.manage`, so a member without it is told, never
 * shown a refused read (the TASK-106t rule).
 *
 * The standing is said first: `past_due` while a bill has failed, which is
 * what the engine gateway answers 402 for. Pay is drawn on a failed bill
 * (Stripe Elements, the P106b shape); a pending one is the hourly run's.
 * Become the payer is offered to a member who is not already it and has a
 * saved card, or sends them to Billing. The declaration offers the ended
 * months of the term with no statement yet (`declarableMonths`); the service
 * prices it by the `sdk_rev_share` row in the declared currency, capped at
 * the gross, and charges it within the hour.
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getFormatter, getLocale, getTranslations } from 'next-intl/server';
import { Badge, formatMoney } from '@jeiger/ui';
import { sdkInvoicePayable } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { DeclarationForm, SdkInvoicePay, TakeOverForm } from '@/components/sdk/sdk-forms';
import { SdkHeader } from '@/components/sdk/sdk-header';
import { DataTable } from '@/components/table';
import { cursorOf } from '@/lib/certified-view';
import { can } from '@/lib/membership';
import {
  BILLING_TONES,
  INVOICE_TONES,
  SDK_BILLING_PERMISSION,
  SDK_PERMISSION,
  declarableMonths,
  invoiceErrorKey,
  isId,
  payerOf,
  sdkBillsPath,
  sdkCardPath,
  sdkLicencePath,
  sdkPath,
  takeOverOf,
} from '@/lib/sdk-view';
import { paymentMethods } from '@/lib/server/billing';
import { stripePublishableKey } from '@/lib/server/env';
import { membership, viewerId } from '@/lib/server/memberships';
import { sdkInvoices, sdkLicence } from '@/lib/server/sdk';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('sdk');
  return { title: t('bills.title') };
}

export default async function SdkBillsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string; licenceId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId, licenceId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, SDK_PERMISSION)) return <PermissionRequired permission={SDK_PERMISSION} />;
  const billing = can(mine, SDK_BILLING_PERMISSION);
  const after = cursorOf(query['after']);

  const [t, tAll, format, locale, licence, invoices, cards, me] = await Promise.all([
    getTranslations('sdk'),
    getTranslations(),
    getFormatter(),
    getLocale(),
    isId(licenceId) ? sdkLicence(businessId, licenceId) : undefined,
    // Money reads on billing alone: a member without it is told, not refused (ADR-173).
    billing && isId(licenceId) ? sdkInvoices(businessId, licenceId, after) : undefined,
    billing ? paymentMethods() : undefined,
    viewerId(),
  ]);

  const missing = (
    <div className="flex flex-col gap-6">
      <SdkHeader title={t('bills.title')} back={{ href: sdkPath(businessId), label: t('back') }} />
      <EmptyNotice>
        <span data-testid="sdk-licence-missing">{t('licence.missing')}</span>
      </EmptyNotice>
    </div>
  );
  if (licence === undefined) return missing;
  if (!licence.ok && licence.reason === 'not_found') return missing;

  const back = { href: sdkLicencePath(businessId, licenceId), label: t('bills.back') };
  if (!licence.ok) {
    return (
      <div className="flex flex-col gap-6">
        <SdkHeader title={t('bills.title')} back={back} done={query['done']} />
        <ReadNotice reason={licence.reason} />
      </div>
    );
  }

  const l = licence.data;
  const instant = (value: string): string =>
    format.dateTime(new Date(value), { dateStyle: 'medium' });
  const monthLabel = (value: string): string =>
    format.dateTime(new Date(`${value}-01T00:00:00Z`), {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
  const listPath = sdkBillsPath(businessId, l.id);
  const payer = payerOf(l.payerUserId, me);
  const takeOver = takeOverOf(payer, cards?.ok === true && cards.data.items.length > 0);
  const publishableKey = stripePublishableKey();
  const months =
    invoices?.ok === true && after === undefined
      ? declarableMonths(l, invoices.data.items, new Date())
      : [];

  return (
    <div className="flex flex-col gap-6">
      <SdkHeader title={l.name} description={t('bills.title')} back={back} done={query['done']} />

      <Panel title={t('bills.how')}>
        <div className="flex flex-col gap-2 text-sm text-foreground-muted">
          <p>{t('bills.howLicence')}</p>
          <p>{t('bills.howRevShare')}</p>
          <p>{t('bills.howPastDue')}</p>
        </div>
      </Panel>

      {!billing || invoices === undefined ? (
        <Panel title={t('bills.heading')}>
          <p className="text-sm text-foreground-muted" data-testid="sdk-bills-need-billing">
            {t('bills.needsBilling', { permission: SDK_BILLING_PERMISSION })}
          </p>
        </Panel>
      ) : (
        <>
          <Panel title={t('bills.standing')}>
            <div className="flex flex-col gap-4">
              <dl className="grid gap-3 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-foreground-muted">{t('licence.fields.billing')}</dt>
                  <dd>
                    <Badge
                      size="sm"
                      tone={BILLING_TONES[l.billingStatus]}
                      data-testid="sdk-bills-standing"
                      data-status={l.billingStatus}
                    >
                      {t(`billing.${l.billingStatus}`)}
                    </Badge>
                  </dd>
                </div>
                <div>
                  <dt className="text-foreground-muted">{t('bills.payer')}</dt>
                  <dd data-testid="sdk-bills-payer" data-payer={payer}>
                    {t(`bills.payers.${payer}`)}
                  </dd>
                </div>
              </dl>
              {l.billingStatus === 'past_due' ? (
                <p className="text-sm text-danger" data-testid="sdk-bills-past-due">
                  {t('bills.pastDue')}
                </p>
              ) : null}
              {takeOver === 'offer' ? (
                <TakeOverForm businessId={businessId} licenceId={l.id} csrfField={<CsrfField />} />
              ) : takeOver === 'needs_card' ? (
                <p className="text-sm text-foreground-muted" data-testid="sdk-take-over-card">
                  {t('bills.needsCard')}{' '}
                  <Link
                    href={sdkCardPath(businessId) as Route}
                    prefetch={false}
                    className="text-link underline underline-offset-2"
                  >
                    {t('bills.cardLink')}
                  </Link>
                </p>
              ) : null}
            </div>
          </Panel>

          <Panel title={t('bills.heading')} description={t('bills.hint')}>
            {!invoices.ok ? (
              <ReadNotice reason={invoices.reason} />
            ) : (
              <div className="flex flex-col gap-4">
                <DataTable
                  caption={t('bills.heading')}
                  empty={t('bills.empty')}
                  columns={[
                    { key: 'month', header: t('bills.columns.month') },
                    { key: 'kind', header: t('bills.columns.kind') },
                    { key: 'base', header: t('bills.columns.base'), numeric: true },
                    { key: 'amount', header: t('bills.columns.amount'), numeric: true },
                    { key: 'status', header: t('bills.columns.status') },
                    { key: 'raised', header: t('bills.columns.raised') },
                    { key: 'pay', header: t('bills.columns.pay') },
                  ]}
                  rows={invoices.data.items.map((invoice) => {
                    const errorKey =
                      invoice.status === 'failed' ? invoiceErrorKey(invoice.lastError) : undefined;
                    const currency = invoice.currency;
                    return {
                      key: invoice.id,
                      cells: {
                        month: monthLabel(invoice.month),
                        kind: (
                          <span
                            data-testid={`sdk-invoice-kind-${invoice.id}`}
                            data-kind={invoice.kind}
                          >
                            {t(`bills.kinds.${invoice.kind}`)}
                          </span>
                        ),
                        base:
                          invoice.kind === 'licence'
                            ? t('bills.calls', { count: invoice.calls ?? 0 })
                            : currency === null || invoice.grossMinor === null
                              ? '—'
                              : t('bills.gross', {
                                  amount: formatMoney(invoice.grossMinor, currency, locale),
                                }),
                        amount: (
                          <span data-testid={`sdk-invoice-amount-${invoice.id}`}>
                            {currency === null
                              ? '—'
                              : formatMoney(invoice.amountMinor, currency, locale)}
                          </span>
                        ),
                        status: (
                          <span className="flex flex-col gap-1">
                            <Badge
                              size="sm"
                              tone={INVOICE_TONES[invoice.status]}
                              data-testid={`sdk-invoice-status-${invoice.id}`}
                              data-status={invoice.status}
                            >
                              {t(`bills.statuses.${invoice.status}`)}
                            </Badge>
                            {errorKey === undefined ? null : (
                              <span
                                className="text-xs text-danger"
                                data-testid={`sdk-invoice-error-${invoice.id}`}
                              >
                                {tAll(errorKey, { code: invoice.lastError ?? '' })}
                              </span>
                            )}
                          </span>
                        ),
                        raised: instant(invoice.createdAt),
                        pay:
                          sdkInvoicePayable(invoice.status) && currency !== null ? (
                            <SdkInvoicePay
                              businessId={businessId}
                              licenceId={l.id}
                              invoice={invoice}
                              csrfField={<CsrfField />}
                              publishableKey={publishableKey}
                              donePath={`${listPath}?done=paid`}
                              locale={locale}
                            />
                          ) : invoice.paidAt === null ? (
                            '—'
                          ) : (
                            t('bills.paidOn', { date: instant(invoice.paidAt) })
                          ),
                      },
                    };
                  })}
                />
                {after === undefined && invoices.data.nextAfter === null ? null : (
                  <nav aria-label={t('bills.pages')} className="flex flex-wrap gap-4 text-sm">
                    {after === undefined ? null : (
                      <Link
                        href={listPath as Route}
                        prefetch={false}
                        className="text-link underline"
                      >
                        {t('firstPage')}
                      </Link>
                    )}
                    {invoices.data.nextAfter === null ? null : (
                      <Link
                        href={`${listPath}?after=${invoices.data.nextAfter}` as Route}
                        prefetch={false}
                        className="text-link underline"
                      >
                        {t('nextPage')}
                      </Link>
                    )}
                  </nav>
                )}
              </div>
            )}
          </Panel>

          <Panel title={t('declare.heading')} description={t('declare.hint')}>
            {!invoices.ok ? (
              <ReadNotice reason={invoices.reason} />
            ) : after !== undefined ? (
              <p className="text-sm text-foreground-muted">{t('declare.firstPage')}</p>
            ) : months.length === 0 ? (
              <p className="text-sm text-foreground-muted" data-testid="sdk-declare-none">
                {l.state === 'draft' ? t('declare.draft') : t('declare.none')}
              </p>
            ) : (
              <DeclarationForm
                businessId={businessId}
                licenceId={l.id}
                months={months.map((value) => ({ value, label: monthLabel(value) }))}
                csrfField={<CsrfField />}
              />
            )}
          </Panel>
        </>
      )}
    </div>
  );
}
