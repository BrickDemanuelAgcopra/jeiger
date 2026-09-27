/**
 * Who pays for a listing's API use, which applications are past due, and the
 * API invoices (P93c · `MON-3`, `MON-1`; P91b's routes, PRD §12 q760).
 *
 * ## Two permissions over one screen, each half named after its route
 *
 * `GET …/developer/billing` — the payer, the card, the past-due applications —
 * asks `permission.developer.manage`, because a developer whose calls answer
 * 402 must be able to see why. `PUT` the same path, the invoices and paying
 * one ask `permission.billing.manage`. So this tab opens on either and draws
 * each half its viewer may read, with a sentence naming the permission in
 * place of the half it may not (P54, P93a's Ads billing): a Billing Only
 * member pays an invoice without seeing the applications; a developer sees
 * who pays without being offered a card form that would 403.
 *
 * The card itself is the payer's saved one, managed on the account's Billing
 * section — linked, not duplicated.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, formatMoney } from '@jeiger/ui';

import { becomeApiBillingMember } from '@/actions/developer.actions';
import { ActionForm, Submit } from '@/components/action-form';
import { CsrfField } from '@/components/csrf-field';
import { DeveloperHeader } from '@/components/developer/developer-header';
import { ApiInvoicePay } from '@/components/developer/invoice-pay';
import { Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { DataTable } from '@/components/table';
import {
  DEVELOPER_BILLING_PERMISSION,
  DEVELOPER_PERMISSION,
  developerApplicationPath,
  developerTabPath,
} from '@/lib/developer-nav';
import { can } from '@/lib/membership';
import { businessPath } from '@/lib/routes';
import { apiBilling, apiInvoices, applications } from '@/lib/server/developer';
import { stripePublishableKey } from '@/lib/server/env';
import { membership, viewerId } from '@/lib/server/memberships';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('developer');
  return { title: t('tabs.billing') };
}

export default async function DeveloperBillingPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  const developer = can(mine, DEVELOPER_PERMISSION);
  const billing = can(mine, DEVELOPER_BILLING_PERMISSION);
  if (!developer && !billing) return <PermissionRequired permission={DEVELOPER_PERMISSION} />;

  const [t, locale, account, apps, invoices, me] = await Promise.all([
    getTranslations('developer'),
    getLocale(),
    developer ? apiBilling(businessId) : Promise.resolve(undefined),
    developer ? applications(businessId) : Promise.resolve(undefined),
    billing ? apiInvoices(businessId) : Promise.resolve(undefined),
    viewerId(),
  ]);
  const publishableKey = stripePublishableKey();
  const csrf = <CsrfField />;
  const appName = new Map(
    apps?.ok === true ? apps.data.map((app) => [app.id, app.name] as const) : [],
  );

  return (
    <div className="flex flex-col gap-6">
      <DeveloperHeader
        businessId={businessId}
        permissions={mine.permissions}
        active="billing"
        done={query['done']}
      />

      <Panel title={t('billing.heading')} description={t('billing.hint')}>
        <div className="flex flex-col gap-4">
          {account === undefined ? (
            <p className="text-sm text-foreground-muted" data-testid="api-payer-needs-developer">
              {t('billing.payerNeedsDeveloper', { permission: DEVELOPER_PERMISSION })}
            </p>
          ) : !account.ok ? (
            <ReadNotice reason={account.reason} />
          ) : (
            <>
              <dl className="grid gap-3 text-sm sm:grid-cols-2" data-testid="api-payer">
                <div>
                  <dt className="text-foreground-muted">{t('billing.payerLabel')}</dt>
                  <dd data-testid="api-payer-who">
                    {account.data.billingUserId === null
                      ? t('billing.nobody')
                      : account.data.billingUserId === me
                        ? t('billing.you')
                        : t('billing.someone')}
                  </dd>
                </div>
                <div>
                  <dt className="text-foreground-muted">{t('billing.card')}</dt>
                  <dd>
                    {account.data.hasPaymentMethod ? t('billing.hasCard') : t('billing.noCard')}{' '}
                    {billing && !account.data.hasPaymentMethod ? (
                      <Link
                        href={businessPath(businessId, 'billing') as Route}
                        className="text-link underline underline-offset-2"
                      >
                        {t('billing.cardLink')}
                      </Link>
                    ) : null}
                  </dd>
                </div>
              </dl>
              {account.data.pastDueApplicationIds.length === 0 ? (
                <p className="text-sm text-foreground-muted" data-testid="api-nothing-past-due">
                  {t('billing.nothingPastDue')}
                </p>
              ) : (
                <div className="flex flex-col gap-1" data-testid="api-past-due">
                  <p className="text-sm text-danger">{t('billing.pastDue')}</p>
                  <ul className="list-disc pl-5 text-sm">
                    {account.data.pastDueApplicationIds.map((id) => (
                      <li key={id}>
                        <Link
                          href={developerApplicationPath(businessId, id) as Route}
                          className="text-link underline underline-offset-2"
                        >
                          {appName.get(id) ?? id}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}

          {billing ? (
            account?.ok === true && account.data.billingUserId === me ? null : (
              <ActionForm
                action={becomeApiBillingMember}
                csrfField={csrf}
                hidden={{ businessId }}
                label={t('billing.become')}
              >
                <p className="text-sm text-foreground-muted">{t('billing.becomeHint')}</p>
                <Submit size="sm" data-testid="api-become-payer">
                  {t('billing.become')}
                </Submit>
              </ActionForm>
            )
          ) : (
            <p className="text-sm text-foreground-muted" data-testid="api-needs-billing">
              {t('billing.needsBilling', { permission: DEVELOPER_BILLING_PERMISSION })}
            </p>
          )}
        </div>
      </Panel>

      <Panel title={t('billing.invoices')}>
        {invoices === undefined ? (
          <p className="text-sm text-foreground-muted" data-testid="api-invoices-need-billing">
            {t('billing.invoicesNeedBilling', { permission: DEVELOPER_BILLING_PERMISSION })}
          </p>
        ) : !invoices.ok ? (
          <ReadNotice reason={invoices.reason} />
        ) : (
          <DataTable
            caption={t('billing.invoices')}
            empty={t('billing.invoicesEmpty')}
            columns={[
              { key: 'month', header: t('billing.month'), mono: true },
              { key: 'plan', header: t('billing.planPrice'), numeric: true },
              { key: 'overage', header: t('billing.overage'), numeric: true },
              { key: 'amount', header: t('billing.amount'), numeric: true },
              { key: 'status', header: t('billing.invoiceStatus') },
              { key: 'pay', header: '' },
            ]}
            rows={invoices.data.map((invoice) => ({
              key: invoice.id,
              cells: {
                month: invoice.month,
                plan: formatMoney(invoice.planPriceMinor, invoice.currency, locale),
                overage: `${invoice.overageCalls.toLocaleString(locale)} · ${formatMoney(
                  invoice.overageAmountMinor,
                  invoice.currency,
                  locale,
                )}`,
                amount: formatMoney(invoice.amountMinor, invoice.currency, locale),
                status: (
                  <Badge size="sm" data-status={invoice.status}>
                    {t(`invoiceStatuses.${invoice.status}`)}
                  </Badge>
                ),
                pay:
                  invoice.status === 'failed' ? (
                    <ApiInvoicePay
                      businessId={businessId}
                      invoice={invoice}
                      csrfField={csrf}
                      publishableKey={publishableKey}
                      donePath={`${developerTabPath(businessId, 'billing')}?done=paid`}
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
