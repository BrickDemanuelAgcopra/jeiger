'use client';

/**
 * Consumable packs — create one, price it, put it on or off sale (`PAY-2`;
 * P68 · TASK-068). The three verbs the API has, and no more: a pack's kind and
 * quantity are what somebody bought, so they are set once.
 */

import { useActionState } from 'react';
import { Button, Input, Select } from '@jeiger/ui';
import { CONSUMABLE_KINDS, type ConsumableSku } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  createSkuAction,
  setSkuActiveAction,
  setSkuPricesAction,
  type SkuWriteResult,
} from '@/actions/consumables.actions';
import { FormMessage } from '@/components/form-message';
import { formatPriceLines } from '@/lib/consumables';

type Result = ActionResult<SkuWriteResult> | undefined;

export function CreateSkuForm({
  csrfField,
}: {
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<Result, FormData>(createSkuAction, undefined);

  return (
    <form action={action} className="space-y-3">
      {csrfField}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Input
          name="code"
          label="Code"
          required
          mono
          hint="Lower-case letters, digits, dots, dashes and underscores — superswipe-5."
          error={fieldError(state, 'code')}
        />
        <Select
          name="kind"
          label="Kind"
          options={CONSUMABLE_KINDS.map((value) => ({ value, label: value }))}
        />
        <Input
          name="quantity"
          label="Credits"
          type="number"
          min={1}
          max={10_000}
          required
          mono
          hint="What one purchase adds. Fixed for good."
          error={fieldError(state, 'quantity')}
        />
        <Input
          name="expiryDays"
          label="Expires after (days)"
          type="number"
          min={1}
          max={3650}
          mono
          hint="Empty never expires."
          error={fieldError(state, 'expiryDays')}
        />
        <Input name="apple" label="App Store product" mono hint="Optional; P78 maps receipts." />
        <Input name="google" label="Play Store product" mono hint="Optional; P78 maps receipts." />
      </div>
      <fieldset className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <legend className="type-caption mb-1 text-foreground-muted">
          Boost terms — Spotlight packs only, and fixed for good. Leave both empty for the
          region&rsquo;s terms (<span className="font-mono">dating.spotlight_*</span>).
        </legend>
        <Input
          name="boostMinutes"
          label="Boost minutes"
          type="number"
          min={1}
          max={10_080}
          mono
          hint="How long one credit runs, up to a week."
          error={fieldError(state, 'boostMinutes') ?? fieldError(state, 'boost.minutes')}
        />
        <Input
          name="boostMultiplier"
          label="Boost multiplier"
          type="number"
          step="0.1"
          min={1.1}
          max={100}
          mono
          hint="More than 1 — how much further up the deck."
          error={
            fieldError(state, 'boostMultiplier') ??
            fieldError(state, 'boost.multiplier') ??
            fieldError(state, 'boost')
          }
        />
      </fieldset>
      <Button type="submit" loading={pending}>
        Create pack (off sale)
      </Button>
      <FormMessage state={state} success="Created. Price it, then put it on sale." />
    </form>
  );
}

export function SkuPricesForm({
  sku,
  csrfField,
}: {
  readonly sku: ConsumableSku;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<Result, FormData>(setSkuPricesAction, undefined);
  const fieldId = `prices-${sku.id}`;

  return (
    <form action={action} className="grid gap-1.5">
      {csrfField}
      <input type="hidden" name="id" value={sku.id} />
      <label htmlFor={fieldId} className="type-caption text-foreground-muted">
        {`Prices for ${sku.code} — COUNTRY CURRENCY AMOUNT in minor units, * for everywhere else`}
      </label>
      <textarea
        id={fieldId}
        name="prices"
        rows={3}
        defaultValue={formatPriceLines(sku.prices)}
        aria-describedby={`${fieldId}-error`}
        className="w-full rounded-card border border-border bg-surface p-2 font-mono text-sm text-foreground outline-none"
      />
      <span id={`${fieldId}-error`} className="text-sm text-danger">
        {fieldError(state, 'prices') ?? ''}
      </span>
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" variant="secondary" loading={pending}>
          Save prices
        </Button>
        <FormMessage state={state} success="Saved." />
      </div>
    </form>
  );
}

export function SkuActiveToggle({
  sku,
  csrfField,
}: {
  readonly sku: ConsumableSku;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<Result, FormData>(setSkuActiveAction, undefined);

  return (
    <form action={action} className="flex items-center gap-2">
      {csrfField}
      <input type="hidden" name="id" value={sku.id} />
      <input type="hidden" name="active" value={sku.active ? 'false' : 'true'} />
      <Button type="submit" size="sm" variant="ghost" loading={pending}>
        {sku.active ? 'Take off sale' : 'Put on sale'}
      </Button>
      <FormMessage state={state} success="Changed." />
    </form>
  );
}

function fieldError(state: Result, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}
