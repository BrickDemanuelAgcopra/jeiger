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
 *
 * ## Every field the API replaces is on the form (TASK-092e)
 *
 * A save is a full replace (ADR-125), so the per-group quantity rule and the
 * first-time-free switch TASK-092f added are here even on a plan they do not
 * apply to: a builder without them reset a per-group, first-time-free plan to
 * flat and paid on every save. `lib/plan-form.ts` reads them and its test
 * holds the round trip.
 */

import { useActionState } from 'react';
import { Button, Checkbox, Input, Select } from '@jeiger/ui';
import {
  FEATURE_AUDIENCES,
  PLAN_INTERVALS,
  PLAN_STATUSES,
  type FeatureAudience,
  type Plan,
  type PlanInterval,
} from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  createPlanAction,
  updatePlanAction,
  type PlanWriteResult,
} from '@/actions/subscriptions.actions';
import { FormMessage } from '@/components/form-message';
import { selectError } from '@/components/select-error';
import { DEFAULT_PLAN_INTERVAL, type AddOnChoice, type PlanFormReturn } from '@/lib/plan-form';

export function PlanForm({
  plan,
  csrfField,
  initialInterval = DEFAULT_PLAN_INTERVAL,
  initialAudience,
  returnTo = 'plans',
  addOnChoices,
}: {
  /** The plan being edited, or `undefined` to create one. */
  readonly plan?: Plan;
  readonly csrfField: React.ReactNode;
  /** A new plan's interval — `lifetime` on Lifetime Plans. Ignored when editing. */
  readonly initialInterval?: PlanInterval;
  /** A new plan's audience. Ignored when editing. */
  readonly initialAudience?: FeatureAudience;
  /** The page a create or a save goes back to, with its outcome. */
  readonly returnTo?: PlanFormReturn;
  /**
   * TASK-329 · the plans this one may name as add-ons (`addOnChoicesFor`).
   * Absent, the form keeps its comma-separated id box.
   */
  readonly addOnChoices?: readonly AddOnChoice[];
}): React.JSX.Element {
  const editing = plan !== undefined;

  const [state, action, pending] = useActionState<
    ActionResult<PlanWriteResult> | undefined,
    FormData
  >(editing ? updatePlanAction : createPlanAction, undefined);

  return (
    <form action={action} className="space-y-3">
      {csrfField}
      <input type="hidden" name="returnTo" value={returnTo} />
      {editing ? (
        <>
          <input type="hidden" name="id" value={plan.id} />
          <input type="hidden" name="returnAudience" value={plan.audience} />
        </>
      ) : null}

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
              defaultValue={initialAudience ?? FEATURE_AUDIENCES[0]}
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
          defaultValue={plan?.interval ?? initialInterval}
          options={PLAN_INTERVALS.map((value) => ({ value, label: value }))}
          hint={selectError(
            fieldError(state, 'plan.interval'),
            'lifetime is one payment that never renews. The audience default must be lifetime.',
          )}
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
          defaultValue={jsonDefault(plan?.introOffer)}
          hint='{"price":{"amount":99,"currency":"GBP"},"periods":3}'
          error={fieldError(state, 'plan.introOffer')}
        />
        <Input
          name="tax"
          label="Tax"
          mono
          defaultValue={jsonDefault(plan?.tax)}
          hint='{"category":"…","pricesIncludeTax":false} — a category, never a rate.'
          error={fieldError(state, 'plan.tax')}
        />
        <Input
          name="storeProducts"
          label="Store products"
          mono
          defaultValue={jsonDefault(plan?.storeProducts)}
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
        {addOnChoices === undefined ? (
          <Input
            name="addons"
            label="Add-ons"
            mono
            defaultValue={(plan?.addons ?? []).join(', ')}
            hint="Plan ids that may be bought alongside this one."
          />
        ) : null}
      </div>

      {/*
       * TASK-329 · `PLAN-4`. Add-ons are picked by name. A plan named here can
       * be bought for one listing (business plans), each as its own
       * subscription. None ticked is none; `addonsPicked` tells the reader the
       * boxes were drawn, so an empty set is not mistaken for "left alone".
       */}
      {addOnChoices === undefined ? null : (
        <fieldset className="space-y-2" data-testid="addon-picker">
          <legend className="text-sm font-medium">Add-ons</legend>
          <input type="hidden" name="addonsPicked" value="1" />
          <p className="text-sm text-foreground-muted">
            Plans that may be bought alongside this one. A business add-on is sold per listing.
          </p>
          {addOnChoices.length === 0 ? (
            <p className="text-sm text-foreground-muted">
              No other plan of this audience exists yet. Create the add-on as a plan first.
            </p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {addOnChoices.map((choice) => (
                <Checkbox
                  key={choice.id}
                  name="addon"
                  value={choice.id}
                  defaultChecked={(plan?.addons ?? []).includes(choice.id)}
                  label={
                    choice.status === 'active' ? choice.name : `${choice.name} (${choice.status})`
                  }
                />
              ))}
            </div>
          )}
        </fieldset>
      )}

      <fieldset className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <legend className="mb-2 text-sm font-medium">Organizer pricing</legend>
        <Select
          name="quantityModel"
          label="Price model"
          defaultValue={plan?.quantityRule?.model ?? 'flat'}
          options={[
            { value: 'flat', label: 'flat — the price once' },
            { value: 'per_group', label: 'per_group — the price per approved group' },
          ]}
          hint={selectError(
            fieldError(state, 'plan.quantityRule'),
            'Organizer plans only. Not on a lifetime or store-sold plan.',
          )}
        />
        <Input
          name="minimumQuantity"
          label="Minimum groups billed"
          type="number"
          min={1}
          max={1000}
          mono
          defaultValue={plan?.quantityRule?.minimumQuantity ?? 1}
          hint="Per-group only. A subscriber with fewer groups is billed this many."
          error={fieldError(state, 'plan.quantityRule.minimumQuantity')}
        />
        <Checkbox
          name="firstTimeFree"
          label="Free for first-time organizers"
          description="Granted free, once, to an account that has never held an organizer subscription. Organizer plans only; never the audience default or a lifetime plan."
          defaultChecked={plan?.firstTimeFree ?? false}
          containerClassName="sm:col-span-2"
        />
        {fieldError(state, 'plan.firstTimeFree') === undefined ? null : (
          <p className="text-sm text-danger sm:col-span-4">
            {fieldError(state, 'plan.firstTimeFree')}
          </p>
        )}
      </fieldset>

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

      {/* A success redirects, and the page says so (`PLAN_FORM_OUTCOMES`). */}
      <FormMessage state={state} />
    </form>
  );
}

/**
 * A nullable JSON field's starting text: empty when there is no value.
 *
 * TASK-092e · it was `plan?.tax === null ? '' : JSON.stringify(plan?.tax ?? '')`,
 * which for a **new** plan (`plan` undefined, so not `=== null`) wrote `""` —
 * the JSON of an empty string — into three fields, and `PlanInputSchema`
 * refused every create with "expected object, received string". The
 * Monetization e2e found it; the builder had never created a plan.
 */
function jsonDefault(value: unknown): string {
  return value === null || value === undefined ? '' : JSON.stringify(value);
}

function fieldError(state: ActionResult<unknown> | undefined, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}
