'use client';

/**
 * The add-ons one listing holds (TASK-324 · `PLAN-4`, PRD §12 q867).
 *
 * Each add-on is its own subscription on this listing: it is added on its own,
 * cancelled on its own, and its rights apply here and at no other listing.
 * The page computes what may still be added (`addablePlans`); the API decides
 * again at the press.
 */

import { useActionState, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { ListingSubscription } from '@jeiger/contracts';
import { Badge, Button, Select } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { addListingPlanAction, cancelListingPlanAction } from '@/actions/billing.actions';
import { FormMessage } from '@/components/form-message';
import { SUBSCRIPTION_CANCEL_REASONS, formatMoney, perDayMinor } from '@/lib/billing-form';
import type { PublicPlan } from '@/lib/server/billing';

function priceLine(
  plan: PublicPlan,
  locale: string,
  t: ReturnType<typeof useTranslations<'billing.addOns'>>,
): string {
  if (plan.price === null) return plan.name;
  const price = formatMoney(plan.price.amount, plan.price.currency, locale);
  const perDay = perDayMinor(plan.price.amount, plan.interval);
  const every = t.has(`per.${plan.interval}`) ? t(`per.${plan.interval}`) : plan.interval;
  return perDay === null
    ? t('price', { name: plan.name, price, every })
    : t('priceWithDay', {
        name: plan.name,
        price,
        every,
        day: formatMoney(perDay, plan.price.currency, locale),
      });
}

export function AddOnPicker({
  businessId,
  addable,
  locale,
  csrfField,
}: {
  readonly businessId: string;
  /** `addablePlans(...)`, computed by the page. */
  readonly addable: readonly PublicPlan[];
  readonly locale: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('billing.addOns');
  const [state, action, pending] = useActionState<
    ActionResult<{ added: true }> | undefined,
    FormData
  >(addListingPlanAction, IDLE);

  if (addable.length === 0) {
    return (
      <p className="text-sm text-foreground-muted" data-testid="add-ons-none-to-add">
        {t('noneToAdd')}
      </p>
    );
  }

  return (
    <form action={action} className="space-y-3" data-testid="add-on-picker">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <Select
        name="planId"
        label={t('choose')}
        defaultValue={addable[0]?.id ?? ''}
        options={addable.map((plan) => ({ value: plan.id, label: priceLine(plan, locale, t) }))}
      />
      <p className="text-xs text-foreground-muted">{t('chargeHint')}</p>
      <FormMessage state={state} success={t('added')} />
      <Button type="submit" loading={pending}>
        {t('add')}
      </Button>
    </form>
  );
}

export function HeldAddOn({
  businessId,
  held,
  planName,
  csrfField,
}: {
  readonly businessId: string;
  readonly held: ListingSubscription;
  readonly planName: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('billing.addOns');
  const [state, action, pending] = useActionState<
    ActionResult<{ cancelled: true }> | undefined,
    FormData
  >(cancelListingPlanAction, IDLE);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<string>('not_using');

  return (
    <li className="space-y-2 rounded-md border border-border p-3" data-testid="held-add-on">
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium">{planName}</span>
        <Badge size="sm">{held.status}</Badge>
        {held.currentPeriodEnd === null ? null : (
          <span className="text-foreground-muted">
            {held.cancelAtPeriodEnd ? t('endsOn') : t('renewsOn')}{' '}
            {held.currentPeriodEnd.slice(0, 10)}
          </span>
        )}
        <span className="text-xs text-foreground-muted">
          {held.paidByCaller ? t('paidByYou') : t('paidByAnother')}
        </span>
      </p>

      {held.cancelAtPeriodEnd ? null : open ? (
        <form action={action} className="space-y-3">
          {csrfField}
          <input type="hidden" name="businessId" value={businessId} />
          <input type="hidden" name="subscriptionId" value={held.id} />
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
              required={reason === 'other'}
              className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm"
            />
          </label>
          <FormMessage state={state} success={t('cancelled')} />
          <Button type="submit" variant="ghost" loading={pending}>
            {t('cancelConfirm')}
          </Button>
        </form>
      ) : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            setOpen(true);
          }}
          aria-label={t('cancelNamed', { name: planName })}
        >
          {t('cancel')}
        </Button>
      )}
    </li>
  );
}
