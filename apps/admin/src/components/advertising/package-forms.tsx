'use client';

/**
 * Promotion packages — create one, and save one (`ADS-2`, `EVT-10`; P87e ·
 * TASK-087e).
 *
 * Two verbs, because that is what the API has. A package is not deleted: a
 * boost bought from it keeps the price and duration it was sold at, and
 * `active: false` is how it stops being sold.
 *
 * Both forms are drawn only for `permission.ad.manage`; the page around them
 * reads with `permission.ad.read` and shows the catalogue without them.
 */

import { useActionState } from 'react';
import { Button, Checkbox, Input, Select } from '@jeiger/ui';
import { AD_PROMOTION_KINDS, type AdPackage } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  createAdPackageAction,
  saveAdPackageAction,
  type PackageWriteResult,
} from '@/actions/advertising.actions';
import { FormMessage } from '@/components/form-message';
import { formatAdPriceLines } from '@/lib/ad-packages';

type Result = ActionResult<PackageWriteResult> | undefined;

const PRICE_HINT =
  'One per line, in minor units: “GB GBP 2500”, or “* USD 2999” for the price everywhere else. A package with no price for a country and no global price is not sold there.';

export function CreatePackageForm({
  csrfField,
}: {
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<Result, FormData>(
    createAdPackageAction,
    undefined,
  );

  return (
    <form action={action} className="space-y-3" data-testid="create-package">
      {csrfField}
      <Fields state={state} />
      <Button type="submit" loading={pending}>
        Create package
      </Button>
      <FormMessage
        state={state}
        success="Created. It is sold where it is priced, and only while it is on sale."
      />
    </form>
  );
}

export function EditPackageForm({
  csrfField,
  item,
}: {
  readonly csrfField: React.ReactNode;
  readonly item: AdPackage;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<Result, FormData>(saveAdPackageAction, undefined);

  return (
    <form action={action} className="space-y-3" data-testid={`edit-package-${item.code}`}>
      {csrfField}
      <input type="hidden" name="id" value={item.id} />
      <Fields state={state} item={item} />
      <Button type="submit" loading={pending} size="sm">
        Save
      </Button>
      <FormMessage state={state} success="Saved." />
    </form>
  );
}

/**
 * The whole body, both times.
 *
 * `PUT` replaces every term and the entire price list, so an edit form that
 * omitted a field would silently clear it — the two forms are the same fields
 * for that reason rather than for tidiness.
 */
function Fields({
  state,
  item,
}: {
  readonly state: Result;
  readonly item?: AdPackage;
}): React.JSX.Element {
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Input
          name="code"
          label="Code"
          required
          mono
          defaultValue={item?.code}
          hint="Lower-case letters, digits, dashes and underscores — event-boost-7."
          error={fieldError(state, 'code')}
        />
        <Select
          name="kind"
          label="Kind"
          defaultValue={item?.kind}
          options={AD_PROMOTION_KINDS.map((value) => ({ value, label: value }))}
          hint="event_boost promotes an event; featured_masonry promotes a product."
        />
        <Input
          name="name"
          label="Name"
          required
          defaultValue={item?.name}
          hint="What a buyer sees."
          error={fieldError(state, 'name')}
        />
        <Input
          name="durationDays"
          label="Runs for (days)"
          type="number"
          min={1}
          max={365}
          required
          mono
          defaultValue={item === undefined ? undefined : String(item.durationDays)}
          hint="Counted from approval, not from purchase."
          error={fieldError(state, 'durationDays')}
        />
        <Input
          name="description"
          label="Description"
          defaultValue={item?.description ?? ''}
          containerClassName="sm:col-span-2"
          error={fieldError(state, 'description')}
        />
      </div>
      <label className="block space-y-1 text-sm">
        <span className="font-medium">Prices</span>
        <textarea
          name="prices"
          rows={4}
          required
          defaultValue={item === undefined ? '' : formatAdPriceLines(item.prices)}
          className="w-full rounded-md border border-border bg-surface px-3 py-2 font-mono text-xs"
          aria-describedby="package-prices-hint"
        />
        <span id="package-prices-hint" className="block text-xs text-foreground-muted">
          {PRICE_HINT}
        </span>
      </label>
      {fieldError(state, 'prices') === undefined ? null : (
        <p role="alert" className="text-sm text-danger">
          {fieldError(state, 'prices')}
        </p>
      )}
      <Checkbox
        name="active"
        label="On sale"
        defaultChecked={item?.active ?? false}
        description="A new package is created off sale unless this is ticked, so a price typed wrongly sells nothing."
      />
    </>
  );
}

function fieldError(state: Result, path: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((error) => error.path === path)?.message;
}
