'use client';

/**
 * The plan builder (`PLAN-1`, feature map §29).
 *
 * Add and edit are the same form minus two fields. `slug` and `audience` are
 * creation-time only, because `PlanInputSchema` has neither: a slug is cached
 * in every `upgradePath` a client holds, and an audience change would silently
 * move a plan between two price lists.
 *
 * ## Two refusals are worth reading before you hit save
 *
 * An **active** plan needs a price unless it is its audience's default, and the
 * default must be `lifetime` — it is held by everybody and never renews, so any
 * other interval would put a renewal date on an account that bought nothing.
 * Both are schema refinements, parsed here, so the message names the field.
 *
 * ## The three JSON fields are JSON on purpose
 *
 * `geoPricing` is a map of country to price, `introOffer` is a price and a
 * period count, `tax` is a category and a flag, `storeProducts` is two store
 * identifiers. Four bespoke sub-forms would be four things to keep in step with
 * four schemas; a textarea validated by the schema itself is honest about what
 * the value is, and the error carries the path.
 */

import { useActionState } from 'react';
import { Button, Checkbox, Input, Select } from '@jeiger/ui';
import { FEATURE_AUDIENCES, PLAN_INTERVALS, PLAN_STATUSES, type Plan } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  createPlanAction,
  updatePlanAction,
  type PlanWriteResult,
} from '@/actions/subscriptions.actions';
import { FormMessage } from '@/components/form-message';

export function PlanForm({
  plan,
  csrfField,
}: {
  /** The plan being edited, or `undefined` to create one. */
  readonly plan?: Plan;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const editing = plan !== undefined;

  const [state, action, pending] = useActionState<
    ActionResult<PlanWriteResult> | undefined,
    FormData
  >(editing ? updatePlanAction : createPlanAction, undefined);

  return (
    <form action={action} className="space-y-3">
      {csrfField}
      {editing ? <input type="hidden" name="id" value={plan.id} /> : null}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {editing ? null : (
          <>
            <Input
              name="slug"
              label="Slug"
              required
              mono
              hint="lower_snake_case. Identity — it cannot be changed."
              error={fieldError(state, 'slug')}
            />
            <Select
              name="audience"
              label="Audience"
              options={FEATURE_AUDIENCES.map((value) => ({ value, label: value }))}
              hint="Which builder this plan belongs to. Also fixed."
            />
          </>
        )}

        <Input
          name="name"
          label="Name"
          required
          defaultValue={plan?.name ?? ''}
          error={fieldError(state, 'plan.name')}
        />
        <Select
          name="interval"
          label="Interval"
          defaultValue={plan?.interval ?? 'month'}
          options={PLAN_INTERVALS.map((value) => ({ value, label: value }))}
          hint="The audience default must be lifetime."
        />
        <Select
          name="status"
          label="Status"
          defaultValue={plan?.status ?? 'draft'}
          options={PLAN_STATUSES.map((value) => ({ value, label: value }))}
        />
        <Input
          name="priceAmount"
          label="Price (minor units)"
          type="number"
          min={0}
          mono
          defaultValue={plan?.price?.amount ?? ''}
          hint="Integer. 499 is £4.99."
          error={fieldError(state, 'plan.price')}
        />
        <Input
          name="priceCurrency"
          label="Currency"
          mono
          defaultValue={plan?.price?.currency ?? ''}
          hint="ISO-4217. Both halves or neither."
        />
        <Input
          name="trialDays"
          label="Trial days"
          type="number"
          min={0}
          max={365}
          mono
          defaultValue={plan?.trialDays ?? 0}
          error={fieldError(state, 'plan.trialDays')}
        />
        <Input
          name="graceDays"
          label="Grace days"
          type="number"
          min={0}
          max={90}
          mono
          defaultValue={plan?.graceDays ?? 0}
          hint="How long a failed renewal keeps entitling."
          error={fieldError(state, 'plan.graceDays')}
        />
        <Input
          name="upgradePath"
          label="Upgrade path"
          mono
          defaultValue={plan?.upgradePath ?? ''}
          hint="The plan id a `plan` denial offers."
          error={fieldError(state, 'plan.upgradePath')}
        />
        <Input
          name="description"
          label="Description"
          defaultValue={plan?.description ?? ''}
          containerClassName="sm:col-span-2"
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          name="geoPricing"
          label="Geo pricing"
          mono
          defaultValue={JSON.stringify(plan?.geoPricing ?? {})}
          hint='{"GB":{"amount":499,"currency":"GBP"}} — overrides the price per country.'
          error={fieldError(state, 'plan.geoPricing')}
        />
        <Input
          name="introOffer"
          label="Intro offer"
          mono
          defaultValue={plan?.introOffer === null ? '' : JSON.stringify(plan?.introOffer ?? '')}
          hint='{"price":{"amount":99,"currency":"GBP"},"periods":3}'
          error={fieldError(state, 'plan.introOffer')}
        />
        <Input
          name="tax"
          label="Tax"
          mono
          defaultValue={plan?.tax === null ? '' : JSON.stringify(plan?.tax ?? '')}
          hint='{"category":"…","pricesIncludeTax":false} — a category, never a rate.'
          error={fieldError(state, 'plan.tax')}
        />
        <Input
          name="storeProducts"
          label="Store products"
          mono
          defaultValue={
            plan?.storeProducts === null ? '' : JSON.stringify(plan?.storeProducts ?? '')
          }
          hint='{"apple":"…","google":"…"} — PAY-1 receipt mapping.'
          error={fieldError(state, 'plan.storeProducts')}
        />
        <Input
          name="countryEligibility"
          label="Country eligibility"
          mono
          defaultValue={(plan?.countryEligibility ?? []).join(', ')}
          hint="Comma-separated ISO-3166-1 alpha-2. Empty means everywhere."
          error={fieldError(state, 'plan.countryEligibility')}
        />
        <Input
          name="categoryEligibility"
          label="Category eligibility"
          mono
          defaultValue={(plan?.categoryEligibility ?? []).join(', ')}
          hint="Business builder only: the categories this plan may be sold to."
        />
        <Input
          name="addons"
          label="Add-ons"
          mono
          defaultValue={(plan?.addons ?? []).join(', ')}
          hint="Plan ids that may be bought alongside this one."
        />
      </div>

      <div className="flex flex-wrap items-center gap-6">
        <Checkbox
          name="isDefault"
          label="Audience default"
          description="Held by every account of this audience without subscribing — PLAN-1’s Free tier. At most one per audience, and it must be lifetime."
          defaultChecked={plan?.isDefault ?? false}
        />
        <Button type="submit" loading={pending}>
          {editing ? 'Save plan' : 'Create plan'}
        </Button>
      </div>

      <FormMessage
        state={state}
        success={editing ? 'Saved. The diff is in the audit log.' : 'Created.'}
      />
    </form>
  );
}

function fieldError(state: ActionResult<unknown> | undefined, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}
