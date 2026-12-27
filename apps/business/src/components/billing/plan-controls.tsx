'use client';

/**
 * The plan picker, the cancellation form, the card list and Connect onboarding
 * (`PLAN-1`, `PLAN-3`, `PAY-1`; feature map §28, §29).
 *
 * ## Subscribe and upgrade are one control
 *
 * The API has one verb for each direction and the difference is only which
 * route — `POST` when there is nothing to move, `PATCH` when there is. Upgrade
 * and downgrade are the same call; the plan decides which it was, not the
 * button. So this renders one picker and one button whatever the current state.
 *
 * ## Cancelling asks why, and `other` has to say what
 *
 * `PLAN-3` names "cancellation reasons" and the catalogue is a closed set. A
 * year of "other" with no comment is a year of unusable churn data, which is
 * the whole argument for the list — so the comment box is required when the
 * reason is `other`, here and at the API.
 *
 * ## The payout link is followed by the browser, not the server
 *
 * Stripe's onboarding URL is short-lived, so the action returns it and the page
 * offers it as a link the person clicks while they are still here. A redirect
 * issued from the server would burn the link on a page load.
 */

import { useActionState, useState } from 'react';
import { useTranslations, useFormatter } from 'next-intl';
import type { BillingSubscription, PaymentMethod } from '@jeiger/contracts';
import { Badge, Button, Input, Select } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import {
  cancelSubscriptionAction,
  removePaymentMethodAction,
  setDefaultPaymentMethodAction,
  startPayoutOnboardingAction,
  subscribeAction,
} from '@/actions/billing.actions';
import { FormMessage } from '@/components/form-message';
import { EmptyNotice } from '@/components/panel';
import { SUBSCRIPTION_CANCEL_REASONS, formatMoney } from '@/lib/billing-form';
import type { PayoutAccount, PublicPlan } from '@/lib/server/billing';

export function PlanPicker({
  businessId,
  plans,
  subscription,
  locale,
  csrfField,
}: {
  readonly businessId: string;
  readonly plans: readonly PublicPlan[];
  readonly subscription: BillingSubscription | undefined;
  readonly locale: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('billing');
  const [state, action, pending] = useActionState<
    ActionResult<{ subscriptionId: string }> | undefined,
    FormData
  >(subscribeAction, IDLE);

  if (plans.length === 0) return <EmptyNotice>{t('noPlan')}</EmptyNotice>;

  return (
    <form action={action} className="space-y-3">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      {subscription === undefined ? null : (
        <input type="hidden" name="subscriptionId" value={subscription.id} />
      )}

      <Select
        name="planId"
        label={t('plan')}
        defaultValue={subscription?.planId ?? plans[0]?.id ?? ''}
        options={plans.map((plan) => ({
          value: plan.id,
          label:
            plan.price === null
              ? plan.name
              : `${plan.name} — ${formatMoney(plan.price.amount, plan.price.currency, locale)}`,
        }))}
      />

      <FormMessage state={state} success={t('plan')} />
      <Button type="submit" loading={pending}>
        {subscription === undefined ? t('subscribe') : t('change')}
      </Button>
    </form>
  );
}

export function CancelForm({
  businessId,
  subscription,
  csrfField,
}: {
  readonly businessId: string;
  readonly subscription: BillingSubscription;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('billing');
  const [state, action, pending] = useActionState<
    ActionResult<{ cancelled: true }> | undefined,
    FormData
  >(cancelSubscriptionAction, IDLE);
  const [reason, setReason] = useState<string>('too_expensive');

  return (
    <form action={action} className="space-y-3">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="subscriptionId" value={subscription.id} />

      <Select
        name="reason"
        label={t('cancelReason')}
        value={reason}
        onChange={setReason}
        options={SUBSCRIPTION_CANCEL_REASONS.map((value) => ({ value, label: value }))}
      />

      <label className="block space-y-1.5">
        <span className="type-label block">{t('cancelComment')}</span>
        <textarea
          name="comment"
          rows={2}
          // Required for `other` — the API enforces it and the browser asks
          // first, because "other" with no comment records nothing.
          required={reason === 'other'}
          className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm"
        />
      </label>

      <FormMessage state={state} success={t('endsOn')} />
      <Button type="submit" variant="ghost" loading={pending}>
        {t('cancelConfirm')}
      </Button>
    </form>
  );
}

export function PaymentMethodList({
  businessId,
  methods,
  csrfField,
}: {
  readonly businessId: string;
  readonly methods: readonly PaymentMethod[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('billing');

  if (methods.length === 0) return <EmptyNotice>{t('addCard')}</EmptyNotice>;

  return (
    <ul className="divide-y divide-border">
      {methods.map((method) => (
        <li key={method.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
          <span className="text-sm">
            <span className="font-mono">
              {method.brand ?? method.kind} ···· {method.last4 ?? '????'}
            </span>
            {method.expMonth === null || method.expYear === null
              ? null
              : ` · ${String(method.expMonth).padStart(2, '0')}/${String(method.expYear)}`}
            {method.isDefault ? (
              <Badge size="sm" className="ml-2">
                {t('makeDefault')}
              </Badge>
            ) : null}
          </span>
          <span className="flex flex-wrap gap-2">
            {method.isDefault ? null : (
              <MethodButton
                businessId={businessId}
                methodId={method.id}
                csrfField={csrfField}
                label={t('makeDefault')}
              />
            )}
            <form action={removePaymentMethodAction}>
              {csrfField}
              <input type="hidden" name="businessId" value={businessId} />
              <input type="hidden" name="methodId" value={method.id} />
              <Button type="submit" size="sm" variant="ghost">
                {t('removeCard')}
              </Button>
            </form>
          </span>
        </li>
      ))}
    </ul>
  );
}

function MethodButton({
  businessId,
  methodId,
  csrfField,
  label,
}: {
  readonly businessId: string;
  readonly methodId: string;
  readonly csrfField: React.ReactNode;
  readonly label: string;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<
    ActionResult<{ saved: true }> | undefined,
    FormData
  >(setDefaultPaymentMethodAction, IDLE);

  return (
    <form action={action} className="flex items-center gap-2">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="methodId" value={methodId} />
      <Button type="submit" size="sm" variant="secondary" loading={pending}>
        {label}
      </Button>
      <FormMessage state={state} />
    </form>
  );
}

export function PayoutPanel({
  businessId,
  account,
  csrfField,
}: {
  readonly businessId: string;
  /** `undefined` before anything is connected — the ordinary first state. */
  readonly account: PayoutAccount | undefined;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('billing');
  const [state, action, pending] = useActionState<
    ActionResult<{ onboardingUrl: string }> | undefined,
    FormData
  >(startPayoutOnboardingAction, IDLE);

  const ready = account?.payoutsEnabled === true && account.detailsSubmitted;

  return (
    <div className="space-y-3">
      <p className="text-sm text-foreground-muted">{t('payoutsHint')}</p>

      {ready ? (
        <p className="text-sm">{t('payoutsReady')}</p>
      ) : (
        <>
          {/*
           * What Stripe is still waiting for, verbatim. "Restricted" tells an
           * owner nothing; "individual.verification.document" at least tells
           * them to go and find one.
           */}
          {account === undefined || account.currentlyDue.length === 0 ? null : (
            <ul className="text-sm text-foreground-muted">
              {account.currentlyDue.map((item) => (
                <li key={item} className="font-mono text-xs">
                  {item}
                </li>
              ))}
            </ul>
          )}

          <form action={action} className="space-y-2">
            {csrfField}
            <input type="hidden" name="businessId" value={businessId} />
            {/*
             * The country is asked once: Stripe fixes it when the account is
             * created, so a resume sends the account's own (PRD §12 q1051).
             */}
            {account === undefined ? (
              <Input
                name="country"
                label={t('payoutsCountry')}
                required
                maxLength={2}
                pattern="[A-Za-z]{2}"
              />
            ) : (
              <input type="hidden" name="country" value={account.country} />
            )}
            <FormMessage state={state} />
            <Button type="submit" loading={pending} variant="secondary">
              {account === undefined ? t('payoutsStart') : t('payoutsContinue')}
            </Button>
          </form>

          {/*
           * A link rather than a server redirect: the URL is short-lived, and
           * a redirect issued on a page load would burn it before anybody
           * clicked.
           */}
          {state?.ok === true ? (
            <a
              className="text-link underline underline-offset-2"
              href={state.data.onboardingUrl}
              rel="noreferrer"
            >
              {t('payoutsContinue')}
            </a>
          ) : null}
        </>
      )}
    </div>
  );
}

export function InvoiceTable({
  invoices,
  locale,
}: {
  readonly invoices: readonly {
    id: string;
    number: string | null;
    status: string;
    amountDue: number;
    currency: string;
    pdfUrl: string | null;
    createdAt: string;
  }[];
  readonly locale: string;
}): React.JSX.Element {
  const t = useTranslations('billing');
  const format = useFormatter();

  if (invoices.length === 0) return <EmptyNotice>{t('invoicesEmpty')}</EmptyNotice>;

  return (
    <div className="-mx-2 overflow-x-auto px-2">
      <table className="w-full min-w-[36rem] border-collapse text-sm">
        <caption className="sr-only">{t('invoices')}</caption>
        <thead>
          <tr className="border-b border-border text-left">
            <th scope="col" className="py-2 pr-4 font-medium">
              {t('invoiceNumber')}
            </th>
            <th scope="col" className="py-2 pr-4 font-medium">
              {t('invoiceAmount')}
            </th>
            <th scope="col" className="py-2 pr-4 font-medium">
              {t('invoiceStatus')}
            </th>
            <th scope="col" className="py-2 font-medium">
              {t('invoiceDownload')}
            </th>
          </tr>
        </thead>
        <tbody>
          {invoices.map((invoice) => (
            <tr key={invoice.id} className="border-b border-border last:border-0">
              <td className="py-2 pr-4 font-mono">
                {invoice.number ?? invoice.id.slice(0, 8)}
                <span className="ml-2 text-xs text-foreground-subtle">
                  {format.dateTime(new Date(invoice.createdAt), 'short')}
                </span>
              </td>
              <td className="py-2 pr-4 font-mono">
                {formatMoney(invoice.amountDue, invoice.currency, locale)}
              </td>
              <td className="py-2 pr-4">{invoice.status}</td>
              <td className="py-2">
                {invoice.pdfUrl === null ? (
                  // A state rather than an error: the archiver has not fetched
                  // the document yet, and a dead link would look broken.
                  <span className="text-xs text-foreground-muted">{t('invoiceNoPdf')}</span>
                ) : (
                  <a
                    className="text-link underline underline-offset-2"
                    href={invoice.pdfUrl}
                    rel="noreferrer"
                  >
                    {t('invoiceDownload')}
                  </a>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
