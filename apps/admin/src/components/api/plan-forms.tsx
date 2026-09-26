'use client';

/**
 * The API plan builder — create a tier, save one, move it on or off sale
 * (feature map §39 "API plan builder (included calls, rate limits, fields per
 * tier)"; P91a's `/admin/api/plans`; P91d · TASK-091d; ADR-118).
 *
 * `PUT` replaces every term, so create and edit are the same fields and
 * `readApiPlanForm` (in `lib/api-plans.ts`) reads the whole body both times.
 * Both keep what was typed on a refusal — a 422 naming `fields.places.2` or a
 * `slug_taken` is expected, and a tier is a lot of ticking to redo.
 *
 * The field checkboxes are the catalogue (`PUBLIC_API_FIELDS`), never a list
 * typed here: a field the API cannot expose cannot be offered. The tier's own
 * inputs are named "Tier …" and "Price currency" because the catalogue has
 * fields called `slug`, `name`, `description` and `currency`, and a label that
 * contains another is one control too many for a screen reader (P83d).
 */

import { useActionState } from 'react';
import { Button, Checkbox, Input } from '@jeiger/ui';
import {
  PUBLIC_API_FIELDS,
  PUBLIC_API_RESOURCES,
  PUBLIC_API_SCOPES,
  type ApiPlan,
  type ApiPlanStatus,
} from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  createApiPlanAction,
  saveApiPlanAction,
  setApiPlanStatusAction,
} from '@/actions/api-plans.actions';
import { FormMessage } from '@/components/form-message';
import { fieldErrorOf, useKeptForm } from '@/components/use-kept-form';
import { planStatusControls } from '@/lib/api-plans';

export function CreatePlanForm({
  csrfField,
}: {
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(createApiPlanAction);
  return (
    <form {...formProps} className="space-y-4" data-testid="api-plan-create">
      {csrfField}
      <PlanFields result={result} />
      <Button type="submit" loading={pending}>
        Create tier
      </Button>
      <FormMessage state={result} />
    </form>
  );
}

export function EditPlanForm({
  csrfField,
  plan,
}: {
  readonly csrfField: React.ReactNode;
  readonly plan: ApiPlan;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(saveApiPlanAction);
  return (
    <form {...formProps} className="space-y-4" data-testid={`api-plan-edit-${plan.slug}`}>
      {csrfField}
      <input type="hidden" name="planId" value={plan.id} />
      <PlanFields result={result} plan={plan} />
      <Button type="submit" size="sm" loading={pending}>
        Save {plan.name}
      </Button>
      <FormMessage
        state={result}
        success="Saved. Every application on this tier is served by the new terms from its next call."
      />
    </form>
  );
}

export function PlanStatusForms({
  csrfField,
  plan,
}: {
  readonly csrfField: React.ReactNode;
  readonly plan: Pick<ApiPlan, 'id' | 'status' | 'name'>;
}): React.JSX.Element {
  const [result, action, pending] = useActionState<ActionResult<never> | undefined, FormData>(
    setApiPlanStatusAction,
    undefined,
  );
  return (
    <div className="flex flex-wrap items-center gap-2">
      {planStatusControls(plan.status).map((control) => (
        <form key={control.to} action={action}>
          {csrfField}
          <input type="hidden" name="planId" value={plan.id} />
          <input type="hidden" name="status" value={control.to satisfies ApiPlanStatus} />
          <Button
            type="submit"
            size="sm"
            variant={control.to === 'retired' ? 'secondary' : 'primary'}
            loading={pending}
            aria-label={`${control.label}: ${plan.name}`}
          >
            {control.label}
          </Button>
        </form>
      ))}
      <FormMessage state={result} />
    </div>
  );
}

function PlanFields({
  result,
  plan,
}: {
  readonly result: ActionResult<unknown> | undefined;
  readonly plan?: ApiPlan;
}): React.JSX.Element {
  const underPath = (prefix: string): string | undefined =>
    result === undefined || result.ok
      ? undefined
      : result.fieldErrors.find(
          (error) => error.path === prefix || error.path.startsWith(`${prefix}.`),
        )?.message;

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Input
          name="slug"
          label="Tier slug"
          required
          mono
          defaultValue={plan?.slug}
          hint="Lower-case letters, digits and underscores, starting with a letter — its URL in the public docs."
          error={fieldErrorOf(result, 'slug')}
        />
        <Input
          name="name"
          label="Tier name"
          required
          maxLength={80}
          defaultValue={plan?.name}
          hint="What a developer chooses."
          error={fieldErrorOf(result, 'name')}
        />
        <Input
          name="description"
          label="Tier description"
          maxLength={500}
          defaultValue={plan?.description ?? ''}
          error={fieldErrorOf(result, 'description')}
        />
        <Input
          name="includedCallsPerMonth"
          label="Calls included a month"
          required
          inputMode="numeric"
          mono
          defaultValue={plan === undefined ? undefined : String(plan.includedCallsPerMonth)}
          hint="Past it, each call is overage, priced by the api_overage fee row."
          error={fieldErrorOf(result, 'includedCallsPerMonth')}
        />
        <Input
          name="rateLimitPerMinute"
          label="Calls a minute"
          required
          inputMode="numeric"
          mono
          defaultValue={plan === undefined ? undefined : String(plan.rateLimitPerMinute)}
          hint="Per application. Over it, a call answers 429 with Retry-After."
          error={fieldErrorOf(result, 'rateLimitPerMinute')}
        />
        <Input
          name="priceMinor"
          label="Monthly price (minor units)"
          required
          inputMode="numeric"
          mono
          defaultValue={plan === undefined ? undefined : String(plan.priceMinor)}
          hint="2500 is 25.00. 0 is a free tier."
          error={fieldErrorOf(result, 'priceMinor')}
        />
        <Input
          name="currency"
          label="Price currency"
          required
          mono
          maxLength={3}
          defaultValue={plan?.currency}
          hint="ISO 4217 — GBP, USD, EUR."
          error={fieldErrorOf(result, 'currency')}
        />
      </div>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Scopes sold</legend>
        <p className="text-xs text-foreground-muted">
          A ticked scope sells its resource even with no field ticked below — its records answer
          their id alone.
        </p>
        <div className="flex flex-wrap gap-4">
          {PUBLIC_API_SCOPES.map((scope) => (
            <Checkbox
              key={scope}
              name="scopes"
              value={scope}
              label={scope}
              defaultChecked={plan?.scopes.includes(scope) ?? false}
            />
          ))}
        </div>
        {underPath('scopes') === undefined ? null : (
          <p role="alert" className="text-sm text-danger">
            {underPath('scopes')}
          </p>
        )}
      </fieldset>

      {PUBLIC_API_RESOURCES.map((resource) => (
        <fieldset key={resource} className="space-y-2">
          <legend className="text-sm font-medium">Fields — {resource}</legend>
          {resource === 'places' ? (
            <p className="text-xs text-foreground-muted">
              A place field is served only if business.api_fields also lists it — the platform’s
              ceiling on what any tier can see of a listing.
            </p>
          ) : null}
          <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-4">
            {PUBLIC_API_FIELDS[resource].map((field) => (
              <Checkbox
                key={field}
                name={`fields.${resource}`}
                value={field}
                label={field}
                defaultChecked={plan?.fields[resource]?.includes(field) ?? false}
              />
            ))}
          </div>
          {underPath(`fields.${resource}`) === undefined ? null : (
            <p role="alert" className="text-sm text-danger">
              {underPath(`fields.${resource}`)}
            </p>
          )}
        </fieldset>
      ))}
    </>
  );
}
