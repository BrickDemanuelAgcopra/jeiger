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
 *
 * ## A Pro Network's (P100i over P100h)
 *
 * Every network route asks `permission.network.manage`, so both halves are
 * drawn for a Network Admin, and the payer is whichever admin chooses to pay
 * with their own saved card (q924). This console has no card form outside a
 * listing's Billing section, so a network's tab says where the card comes from
 * rather than linking a page the admin may not have (q940); a failed invoice
 * is still paid here by hand, with a card entered on the spot.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, formatMoney } from '@jeiger/ui';

import { becomeApiBillingMember } from '@/actions/developer.actions';
import { ActionForm, Submit } from '@/components/action-form';
import { CsrfField } from '@/components/csrf-field';
import { DeveloperHeader } from '@/components/developer/developer-header';
import { ApiInvoicePay } from '@/components/developer/invoice-pay';
import { Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { developerOwnerHidden } from '@/lib/developer-form';
import {
  DEVELOPER_PAYER_PERMISSION,
  DEVELOPER_STANDING_PERMISSION,
  developerApplicationPath,
  developerTabPath,
  type DeveloperOwner,
} from '@/lib/developer-nav';
import { apiBilling, apiInvoices, applications } from '@/lib/server/developer';
import { stripePublishableKey } from '@/lib/server/env';
import { viewerId } from '@/lib/server/memberships';

export async function DeveloperBillingView({
  owner,
  permissions,
  done,
  cardHref,
}: {
  readonly owner: DeveloperOwner;
  /** What the viewer holds at the owner; each half is drawn on its own key. */
  readonly permissions: readonly string[];
  readonly done: unknown;
  /** Where the payer's card is saved, when this console has that page for the owner. */
  readonly cardHref?: string | undefined;
}): Promise<React.JSX.Element> {
  const standingKey = DEVELOPER_STANDING_PERMISSION[owner.type];
  const payerKey = DEVELOPER_PAYER_PERMISSION[owner.type];
  const developer = permissions.includes(standingKey);
  const billing = permissions.includes(payerKey);

  const [t, locale, account, apps, invoices, me] = await Promise.all([
    getTranslations('developer'),
    getLocale(),
    developer ? apiBilling(owner) : Promise.resolve(undefined),
    developer ? applications(owner) : Promise.resolve(undefined),
    billing ? apiInvoices(owner) : Promise.resolve(undefined),
    viewerId(),
  ]);
  const publishableKey = stripePublishableKey();
  const csrf = <CsrfField />;
  const appName = new Map(
    apps?.ok === true ? apps.data.map((app) => [app.id, app.name] as const) : [],
  );

  return (
    <div className="flex flex-col gap-6">
      <DeveloperHeader owner={owner} permissions={permissions} active="billing" done={done} />

      <Panel title={t('billing.heading')} description={t('billing.hint')}>
        <div className="flex flex-col gap-4">
          {account === undefined ? (
            <p className="text-sm text-foreground-muted" data-testid="api-payer-needs-developer">
              {t('billing.payerNeedsDeveloper', { permission: standingKey })}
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
                      cardHref === undefined ? (
                        <span className="text-foreground-muted" data-testid="api-card-elsewhere">
                          {t('billing.cardElsewhere')}
                        </span>
                      ) : (
                        <Link
                          href={cardHref as Route}
                          className="text-link underline underline-offset-2"
                        >
                          {t('billing.cardLink')}
                        </Link>
                      )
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
                          href={developerApplicationPath(owner, id) as Route}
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
                hidden={developerOwnerHidden(owner)}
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
              {t('billing.needsBilling', { permission: payerKey })}
            </p>
          )}
        </div>
      </Panel>

      <Panel title={t('billing.invoices')}>
        {invoices === undefined ? (
          <p className="text-sm text-foreground-muted" data-testid="api-invoices-need-billing">
            {t('billing.invoicesNeedBilling', { permission: payerKey })}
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
                      owner={owner}
                      invoice={invoice}
                      csrfField={csrf}
                      publishableKey={publishableKey}
                      donePath={`${developerTabPath(owner, 'billing')}?done=paid`}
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
