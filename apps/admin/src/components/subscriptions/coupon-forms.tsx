'use client';

/**
 * Coupons — create one, and withdraw one (`PLAN-3`, feature map §29).
 *
 * ## A coupon has exactly two operations, and that is the API's decision
 *
 * Create, and toggle `active`. There is no edit, because a redeemed coupon is
 * part of somebody's billing history: changing its value would rewrite what
 * they were charged. Withdrawing it and issuing another is the operation, and
 * `redeemedCount` on the row is why.
 *
 * ## Three refusals the schema states and this form surfaces
 *
 * A `fixed` coupon needs a currency and a `pct` one must not have it — a
 * percentage has no currency. `durationInPeriods` belongs to `repeating` and to
 * nothing else. And a percentage cannot exceed 100%, which is 10 000 basis
 * points — the `fees.ts` convention, and the one field where a wrong unit is a
 * hundred-fold error.
 */

import { useActionState } from 'react';
import { Button, Checkbox, Input, Select } from '@jeiger/ui';
import { COUPON_DURATIONS, COUPON_KINDS, type Coupon } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  createCouponAction,
  setCouponActiveAction,
  type CouponWriteResult,
} from '@/actions/subscriptions.actions';
import { FormMessage } from '@/components/form-message';

export function CreateCouponForm({
  csrfField,
}: {
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<
    ActionResult<CouponWriteResult> | undefined,
    FormData
  >(createCouponAction, undefined);

  return (
    <form action={action} className="space-y-3">
      {csrfField}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Input
          name="code"
          label="Code"
          required
          mono
          hint="Letters, digits, - and _. Case-folded on write."
          error={fieldError(state, 'code')}
        />
        <Input name="name" label="Name" required error={fieldError(state, 'name')} />
        <Select
          name="kind"
          label="Kind"
          options={COUPON_KINDS.map((value) => ({ value, label: value }))}
          hint="pct is basis points; fixed is minor units."
        />
        <Input
          name="value"
          label="Value"
          type="number"
          min={1}
          required
          mono
          hint="2500 = 25% for pct, or 2500 = £25.00 for fixed."
          error={fieldError(state, 'value')}
        />
        <Input
          name="currency"
          label="Currency"
          mono
          hint="Required for fixed; must be empty for pct."
          error={fieldError(state, 'currency')}
        />
        <Select
          name="duration"
          label="Duration"
          options={COUPON_DURATIONS.map((value) => ({ value, label: value }))}
        />
        <Input
          name="durationInPeriods"
          label="Periods"
          type="number"
          min={1}
          max={60}
          mono
          hint="Only for repeating."
          error={fieldError(state, 'durationInPeriods')}
        />
        <Input
          name="maxRedemptions"
          label="Max redemptions"
          type="number"
          min={1}
          mono
          hint="Empty is unlimited. Always once per account."
          error={fieldError(state, 'maxRedemptions')}
        />
        <Input
          name="expiresAt"
          label="Expires at"
          mono
          hint="ISO instant. Empty never expires."
          error={fieldError(state, 'expiresAt')}
        />
        <Input
          name="planIds"
          label="Plans"
          mono
          hint="Comma-separated plan ids. Empty means every plan."
          error={fieldError(state, 'planIds')}
        />
        <Input
          name="countries"
          label="Countries"
          mono
          hint="Comma-separated alpha-2. Empty means everywhere."
          error={fieldError(state, 'countries')}
        />
      </div>

      <div className="flex flex-wrap items-center gap-6">
        <Checkbox name="active" label="Active" defaultChecked />
        <Button type="submit" loading={pending}>
          Create coupon
        </Button>
      </div>

      <FormMessage state={state} success="Created." />
    </form>
  );
}

export function CouponToggle({
  coupon,
  csrfField,
}: {
  readonly coupon: Coupon;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<
    ActionResult<{ id: string; active: boolean }> | undefined,
    FormData
  >(setCouponActiveAction, undefined);

  return (
    <form action={action} className="flex items-center gap-2">
      {csrfField}
      <input type="hidden" name="id" value={coupon.id} />
      <input type="hidden" name="active" value={coupon.active ? 'false' : 'true'} />
      <Button type="submit" size="sm" variant="ghost" loading={pending}>
        {coupon.active ? 'Withdraw' : 'Reinstate'}
      </Button>
      <FormMessage state={state} success="Changed." />
    </form>
  );
}

function fieldError(state: ActionResult<unknown> | undefined, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}
