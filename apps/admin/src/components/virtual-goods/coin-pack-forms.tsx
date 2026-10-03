'use client';

/**
 * Coin packs — create one, price it, map its store products, put it on or
 * off sale (`RPS-8`, `MON-1`; P102d · TASK-102d over P102b's
 * `/admin/coin-packs`). The consumables console's four verbs, because a coin
 * pack is the same decision a consumable pack is: a pack's code and coins are
 * what somebody bought, so they are set once.
 *
 * The create form is expected to be refused (a code that names money or
 * chance, a store product another catalogue maps), so it dispatches from
 * `onSubmit` and keeps what was typed (P88e).
 */

import { startTransition, useActionState } from 'react';
import { Button, Input } from '@jeiger/ui';
import type { CoinPack } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  createCoinPackAction,
  setCoinPackPricesAction,
  updateCoinPackAction,
} from '@/actions/virtual-goods.actions';
import { FormMessage } from '@/components/form-message';
import { ComplianceRefusals } from '@/components/virtual-goods/item-forms';
import { formatPriceLines } from '@/lib/consumables';

type Result = ActionResult<never> | undefined;
type ServerAction = (previous: Result, form: FormData) => Promise<Result>;

function useKeptForm(action: ServerAction) {
  const [result, dispatch, pending] = useActionState<Result, FormData>(action, undefined);
  const onSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => {
      dispatch(data);
    });
  };
  return { result, pending, formProps: { action: dispatch, onSubmit } } as const;
}

function errorAt(result: Result, path: string): string | undefined {
  if (result === undefined || result.ok) return undefined;
  return result.fieldErrors.find((error) => error.path === path)?.message;
}

export function CreateCoinPackForm({
  csrfField,
}: {
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(createCoinPackAction);

  return (
    <form {...formProps} aria-label="Create a coin pack" className="space-y-3">
      {csrfField}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Input
          id="pack-new-code"
          name="code"
          label="Code"
          required
          mono
          hint="Lower-case letters, digits, dots, dashes and underscores — coins-500."
          error={errorAt(result, 'code')}
        />
        <Input
          id="pack-new-coins"
          name="coins"
          label="Coins"
          type="number"
          min={1}
          max={1_000_000}
          required
          mono
          hint="A fixed number — no bonus roll. Never changes."
          error={errorAt(result, 'coins')}
        />
        <Input
          id="pack-new-apple"
          name="apple"
          label="App Store product"
          mono
          hint="Optional: a consumable product id."
          error={errorAt(result, 'storeProducts.apple')}
        />
        <Input
          id="pack-new-google"
          name="google"
          label="Play Store product"
          mono
          hint="Optional: a one-time product id."
          error={errorAt(result, 'storeProducts.google')}
        />
      </div>
      <ComplianceRefusals result={result} />
      <Button type="submit" loading={pending}>
        Create pack (off sale)
      </Button>
      <FormMessage state={result} />
    </form>
  );
}

export function CoinPackPricesForm({
  pack,
  csrfField,
}: {
  readonly pack: CoinPack;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(setCoinPackPricesAction);
  const fieldId = `pack-prices-${pack.id}`;

  return (
    <form {...formProps} className="grid gap-1.5">
      {csrfField}
      <input type="hidden" name="id" value={pack.id} />
      <label htmlFor={fieldId} className="type-caption text-foreground-muted">
        {`Prices for ${pack.code} — COUNTRY CURRENCY AMOUNT in minor units, * for everywhere else`}
      </label>
      <textarea
        id={fieldId}
        name="prices"
        rows={3}
        defaultValue={formatPriceLines(pack.prices)}
        aria-describedby={`${fieldId}-error`}
        className="w-full rounded-card border border-border bg-surface p-2 font-mono text-sm text-foreground outline-none"
      />
      <span id={`${fieldId}-error`} className="text-sm text-danger">
        {errorAt(result, 'prices') ?? ''}
      </span>
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" variant="secondary" loading={pending}>
          {`Save prices for ${pack.code}`}
        </Button>
        <FormMessage state={result} />
      </div>
    </form>
  );
}

export function CoinPackStoreProductsForm({
  pack,
  csrfField,
}: {
  readonly pack: CoinPack;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(updateCoinPackAction);

  return (
    <form {...formProps} aria-label={`Store products for ${pack.code}`} className="grid gap-2">
      {csrfField}
      <input type="hidden" name="id" value={pack.id} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          id={`pack-${pack.id}-apple`}
          name="apple"
          label="App Store product"
          mono
          defaultValue={pack.storeProducts.apple}
          error={errorAt(result, 'storeProducts.apple')}
        />
        <Input
          id={`pack-${pack.id}-google`}
          name="google"
          label="Play Store product"
          mono
          defaultValue={pack.storeProducts.google}
          error={errorAt(result, 'storeProducts.google')}
        />
      </div>
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" variant="secondary" loading={pending}>
          {`Save store products for ${pack.code}`}
        </Button>
        <FormMessage state={result} />
      </div>
    </form>
  );
}

export function CoinPackToggle({
  pack,
  csrfField,
}: {
  readonly pack: CoinPack;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [result, action, pending] = useActionState<Result, FormData>(
    updateCoinPackAction,
    undefined,
  );

  return (
    <form action={action} className="flex items-center gap-2">
      {csrfField}
      <input type="hidden" name="id" value={pack.id} />
      <input type="hidden" name="active" value={pack.active ? 'false' : 'true'} />
      <Button
        type="submit"
        size="sm"
        variant="ghost"
        loading={pending}
        aria-label={`${pack.active ? 'Take off sale' : 'Put on sale'}: ${pack.code}`}
      >
        {pack.active ? 'Take off sale' : 'Put on sale'}
      </Button>
      <FormMessage state={result} />
    </form>
  );
}
