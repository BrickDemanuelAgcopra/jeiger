/**
 * Plan, card, invoices and payouts (`PAY-1`, `PLAN-1`, `PLAN-3`; feature map
 * §28, §29).
 *
 * ## The only section a Billing Only member can reach
 *
 * `permission.billing.manage` is the one permission that role holds, so this is
 * the whole of their dashboard — which is what §38's ladder means by giving
 * "Billing Only" its own rung. Nothing here names that role; the section is
 * drawn because the permission is held.
 *
 * ## Billing is per account, payouts are per listing
 *
 * The subscription, the card and the invoices are the signed-in person's:
 * somebody who owns two listings has one card. The **payout** account is this
 * venue's, because money owed for an event here goes here. Both are on one
 * screen because that is where somebody looks for either, and the panel titles
 * say which is which.
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';

import { CardForm } from '@/components/billing/card-form';
import {
  CancelForm,
  InvoiceTable,
  PaymentMethodList,
  PayoutPanel,
  PlanPicker,
} from '@/components/billing/plan-controls';
import { CsrfField } from '@/components/csrf-field';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { adsTabPath } from '@/lib/ads-nav';
import { certifiedTabPath } from '@/lib/certified-nav';
import { businessDeveloper, developerTabPath } from '@/lib/developer-nav';
import { can } from '@/lib/membership';
import {
  businessPlans,
  currentSubscription,
  invoices,
  paymentMethods,
  payoutAccount,
  subscriptions,
} from '@/lib/server/billing';
import { stripePublishableKey } from '@/lib/server/env';
import { membership } from '@/lib/server/memberships';

const BILLING = 'permission.billing.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('billing');
  return { title: t('title') };
}

export default async function BillingPage({
  params,
}: {
  readonly params: Promise<{ businessId: string }>;
}): Promise<React.JSX.Element> {
  const { businessId } = await params;
  const [mine, t, tAds, tDeveloper, tCertified, locale] = await Promise.all([
    membership(businessId),
    getTranslations('billing'),
    getTranslations('ads'),
    getTranslations('developer'),
    getTranslations('certified'),
    getLocale(),
  ]);
  if (mine === undefined) notFound();
  if (!can(mine, BILLING)) return <PermissionRequired permission={BILLING} />;

  const [plans, subs, cards, bills, payouts] = await Promise.all([
    businessPlans(),
    subscriptions(),
    paymentMethods(),
    invoices(),
    payoutAccount(businessId),
  ]);

  const current = subs.ok ? currentSubscription(subs.data.items) : undefined;

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />

      <Panel title={t('plan')}>
        <div className="space-y-4">
          {current === undefined ? (
            <p className="text-sm text-foreground-muted">{t('noPlan')}</p>
          ) : (
            <p className="flex flex-wrap items-center gap-2 text-sm">
              <Badge size="sm">{current.status}</Badge>
              {current.currentPeriodEnd === null ? null : (
                <span className="text-foreground-muted">
                  {current.cancelAtPeriodEnd ? t('endsOn') : t('renewsOn')}{' '}
                  {current.currentPeriodEnd.slice(0, 10)}
                </span>
              )}
            </p>
          )}

          {plans.ok ? (
            <PlanPicker
              businessId={businessId}
              plans={plans.data}
              subscription={current}
              locale={locale}
              csrfField={<CsrfField />}
            />
          ) : (
            <ReadNotice reason={plans.reason} />
          )}

          {current === undefined || current.cancelAtPeriodEnd ? null : (
            <CancelForm businessId={businessId} subscription={current} csrfField={<CsrfField />} />
          )}
        </div>
      </Panel>

      <Panel title={t('card')}>
        <div className="space-y-4">
          {cards.ok ? (
            <PaymentMethodList
              businessId={businessId}
              methods={cards.data.items}
              csrfField={<CsrfField />}
            />
          ) : (
            <ReadNotice reason={cards.reason} />
          )}
          <CardForm
            businessId={businessId}
            publishableKey={stripePublishableKey()}
            csrfField={<CsrfField />}
          />
        </div>
      </Panel>

      <Panel title={t('invoices')}>
        <div className="space-y-3">
          {bills.ok ? (
            <InvoiceTable invoices={bills.data.items} locale={locale} />
          ) : (
            <ReadNotice reason={bills.reason} />
          )}
          {/*
           * P93a: advertising is billed separately — daily, to whichever member
           * pays for this listing's ads — under the same permission, so a
           * Billing Only member reaches it from here without the Ads node.
           */}
          <p className="text-sm text-foreground-muted">
            {tAds('billing.fromBilling')}{' '}
            <Link
              href={adsTabPath(businessId, 'billing') as Route}
              className="text-link underline underline-offset-2"
              data-testid="billing-ads-link"
            >
              {tAds('tabs.billing')}
            </Link>
          </p>
          {/*
           * P93c: so is API use — monthly, to whichever member pays for it —
           * and a Billing Only member reaches that tab from here too, since
           * the Developer node is drawn on `permission.developer.manage`.
           */}
          <p className="text-sm text-foreground-muted">
            {tDeveloper('billing.fromBilling')}{' '}
            <Link
              href={developerTabPath(businessDeveloper(businessId), 'billing') as Route}
              className="text-link underline underline-offset-2"
              data-testid="billing-developer-link"
            >
              {tDeveloper('tabs.billing')}
            </Link>
          </p>
          {/*
           * TASK-106g: a Certified Partner Program membership and its referral
           * commission are billed on their own monthly statements, under the
           * same permission.
           */}
          <p className="text-sm text-foreground-muted">
            {tCertified('fromBilling')}{' '}
            <Link
              href={certifiedTabPath(businessId, 'statements') as Route}
              className="text-link underline underline-offset-2"
              data-testid="billing-certified-link"
            >
              {tCertified('tabs.statements')}
            </Link>
          </p>
        </div>
      </Panel>

      <Panel title={t('payouts')}>
        {/*
         * `not_found` is the ordinary first state — nothing is connected yet —
         * rather than a failure, so it becomes `undefined` and the panel offers
         * onboarding. Any other reason is a genuine read failure.
         */}
        {payouts.ok || payouts.reason === 'not_found' ? (
          <PayoutPanel
            businessId={businessId}
            account={payouts.ok ? payouts.data : undefined}
            csrfField={<CsrfField />}
          />
        ) : (
          <ReadNotice reason={payouts.reason} />
        )}
      </Panel>
    </>
  );
}
