'use client';

/**
 * The dues console's forms (TASK-103d · `RSVP-5`; feature map §14 row 7).
 *
 * Each is drawn by the page only where the API would take it — the plan form
 * from `GET …/dues/manage/rules` (the intervals and trial length the write
 * accepts, and only once payouts are set up), waive from `duesWaiveKind`,
 * refund from `duesChargeRefundable` — so these components decide nothing
 * about *whether*; they carry the boxes and say what the press will do.
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input, Select } from '@jeiger/ui';
import {
  giftAmountText,
  type DuesPlanRules,
  type DuesWaiveKind,
  type GroupDuesPlan,
} from '@jeiger/contracts';

import {
  refundDuesChargeAction,
  retireDuesPlanAction,
  saveDuesPlanAction,
  startMyPayoutsAction,
  waiveDuesAction,
} from '@/actions/dues.actions';
import { IDLE } from '@/actions/action-result';
import { ActionForm, Submit } from '@/components/action-form';
import { FormMessage } from '@/components/form-message';

export function DuesPlanForm({
  groupId,
  csrfField,
  plan,
  rules,
  currencyLocked,
  defaultCurrency,
}: {
  readonly groupId: string;
  readonly csrfField: React.ReactNode;
  readonly plan: GroupDuesPlan | null;
  readonly rules: DuesPlanRules;
  /** Somebody is paying in the plan's currency, so it cannot change (q1026). */
  readonly currencyLocked: boolean;
  readonly defaultCurrency: string;
}): React.JSX.Element {
  const t = useTranslations('groups.dues');
  const live = plan?.status === 'active' ? plan : null;
  const currency = live?.currency ?? defaultCurrency;
  return (
    <ActionForm
      action={saveDuesPlanAction}
      csrfField={csrfField}
      hidden={{ groupId, ...(currencyLocked ? { currency } : {}) }}
      success={t('plan.saved')}
      label={live === null ? t('plan.start') : t('plan.change')}
      className="grid max-w-xl gap-3 sm:grid-cols-2"
    >
      <Input
        name="amount"
        label={t('plan.amount')}
        inputMode="decimal"
        required
        defaultValue={live === null ? '' : giftAmountText(live.amountMinor, live.currency)}
      />
      {currencyLocked ? (
        <p className="self-end text-sm text-foreground-muted" data-testid="dues-currency-locked">
          {t('plan.currencyLocked', { currency })}
        </p>
      ) : (
        <Input
          name="currency"
          label={t('plan.currency')}
          required
          maxLength={3}
          pattern="[A-Za-z]{3}"
          defaultValue={currency}
        />
      )}
      <Select
        name="interval"
        label={t('plan.interval')}
        defaultValue={
          live !== null && rules.intervals.includes(live.interval)
            ? live.interval
            : (rules.intervals[0] ?? '')
        }
        options={rules.intervals.map((value) => ({ value, label: t(`interval.${value}`) }))}
      />
      <Input
        name="trialDays"
        type="number"
        min={0}
        max={rules.trialMaxDays}
        label={t('plan.trialDays', { max: rules.trialMaxDays })}
        defaultValue={String(Math.min(live?.trialDays ?? 0, rules.trialMaxDays))}
      />
      <p className="text-sm text-foreground-muted sm:col-span-2">
        {live === null ? t('plan.startHint') : t('plan.changeHint')}
      </p>
      <div className="sm:col-span-2">
        <Submit>{live === null ? t('plan.start') : t('plan.change')}</Submit>
      </div>
    </ActionForm>
  );
}

export function RetireDuesPlanForm({
  groupId,
  csrfField,
}: {
  readonly groupId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('groups.dues');
  return (
    <ActionForm
      action={retireDuesPlanAction}
      csrfField={csrfField}
      hidden={{ groupId }}
      label={t('plan.retire')}
    >
      <p className="text-sm text-foreground-muted">{t('plan.retireHint')}</p>
      <Submit variant="secondary">{t('plan.retire')}</Submit>
    </ActionForm>
  );
}

export function WaiveDuesForm({
  groupId,
  csrfField,
  duesId,
  kind,
  memberName,
}: {
  readonly groupId: string;
  readonly csrfField: React.ReactNode;
  readonly duesId: string;
  readonly kind: DuesWaiveKind;
  readonly memberName: string;
}): React.JSX.Element {
  const t = useTranslations('groups.dues');
  return (
    <ActionForm
      action={waiveDuesAction}
      csrfField={csrfField}
      hidden={{ groupId, duesId }}
      label={t(`waive.${kind}Label`, { name: memberName })}
      className="flex flex-wrap items-end gap-2"
    >
      <Input name="note" label={t('waive.note')} required maxLength={500} />
      <Submit size="sm" variant="secondary">
        {t(`waive.${kind}`)}
      </Submit>
    </ActionForm>
  );
}

export function RefundDuesForm({
  groupId,
  csrfField,
  chargeId,
  memberName,
}: {
  readonly groupId: string;
  readonly csrfField: React.ReactNode;
  readonly chargeId: string;
  readonly memberName: string;
}): React.JSX.Element {
  const t = useTranslations('groups.dues');
  return (
    <ActionForm
      action={refundDuesChargeAction}
      csrfField={csrfField}
      hidden={{ groupId, chargeId }}
      label={t('refund.label', { name: memberName })}
      className="flex flex-wrap items-end gap-2"
    >
      <Input name="reason" label={t('refund.reason')} required maxLength={200} />
      <Submit size="sm" variant="secondary">
        {t('refund.submit')}
      </Submit>
    </ActionForm>
  );
}

/**
 * The organizer's own payout account, opened from here because nothing else
 * in either console opens one (PRD §12 q1050) and the plan write refuses
 * without it. The Stripe link is short-lived, so it is a link the person
 * follows, not a redirect issued on their behalf.
 */
export function MyPayoutsForm({
  groupId,
  csrfField,
  started,
}: {
  readonly groupId: string;
  readonly csrfField: React.ReactNode;
  /** An account exists and Stripe is still waiting for something. */
  readonly started: boolean;
}): React.JSX.Element {
  const t = useTranslations('groups.dues.payouts');
  const [state, action, pending] = useActionState(startMyPayoutsAction, IDLE);
  return (
    <form action={action} aria-label={t('heading')} className="flex flex-wrap items-end gap-2">
      {csrfField}
      <input type="hidden" name="groupId" value={groupId} />
      <Input name="country" label={t('country')} required maxLength={2} pattern="[A-Za-z]{2}" />
      <Button type="submit" variant="secondary" loading={pending}>
        {started ? t('continue') : t('start')}
      </Button>
      <div className="basis-full">
        <FormMessage state={state} />
        {state?.ok === true ? (
          <a
            className="text-link underline underline-offset-2"
            href={state.data.onboardingUrl}
            rel="noreferrer"
          >
            {t('follow')}
          </a>
        ) : null}
      </div>
    </form>
  );
}
