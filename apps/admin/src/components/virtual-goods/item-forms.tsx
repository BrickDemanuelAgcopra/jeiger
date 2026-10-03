'use client';

/**
 * The asset and skin manager's two forms (`RPS-8`; P102d · TASK-102d): add an
 * item, and edit one. The boxes for an item's assets are the ones its kind
 * draws (`ASSET_FIELDS`), so the create form redraws them when the kind
 * changes; an edit form's kind is fixed, because an inventory and an equip
 * slot were sold against it.
 *
 * Both are expected to be refused — the compliance guard is the point of the
 * screen — so both dispatch from `onSubmit` (P88e): React resets an
 * uncontrolled form after an `action` submission, and an operator whose name
 * was refused for one word should not have to retype the other six boxes.
 */

import { startTransition, useActionState, useState } from 'react';
import { Button, Checkbox, Input, Select } from '@jeiger/ui';
import {
  VIRTUAL_GOOD_KINDS,
  VIRTUAL_GOOD_RARITIES,
  type VirtualGood,
  type VirtualGoodKind,
} from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import { createVirtualGoodAction, updateVirtualGoodAction } from '@/actions/virtual-goods.actions';
import { FormMessage } from '@/components/form-message';
import {
  ANIMATION_OPTIONS,
  ASSET_FIELDS,
  ASSET_FIELD_PREFIX,
  COMPLIANCE_PATH,
  KIND_EFFECTS,
  KIND_LABELS,
  assetValue,
  percentValue,
} from '@/lib/virtual-goods-consoles';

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

/** Every reason the guard gave, one per line — never only the first. */
export function ComplianceRefusals({
  result,
}: {
  readonly result: Result;
}): React.JSX.Element | null {
  if (result === undefined || result.ok) return null;
  const refusals = result.fieldErrors.filter((error) => error.path === COMPLIANCE_PATH);
  if (refusals.length === 0) return null;
  return (
    <div role="alert" className="rounded-card border border-danger p-3 text-sm">
      <p className="font-medium text-danger">The compliance guard refused this:</p>
      <ul className="mt-1 list-disc space-y-1 pl-5 text-foreground">
        {refusals.map((refusal) => (
          <li key={`${refusal.code}:${refusal.message}`}>{refusal.message}</li>
        ))}
      </ul>
    </div>
  );
}

function AssetBoxes({
  kind,
  item,
  idPrefix,
  result,
}: {
  readonly kind: VirtualGoodKind;
  readonly item?: VirtualGood;
  readonly idPrefix: string;
  readonly result: Result;
}): React.JSX.Element {
  return (
    <fieldset className="grid gap-3 sm:grid-cols-3">
      <legend className="type-caption mb-1 text-foreground-muted">
        {`Assets — ${KIND_EFFECTS[kind]}`}
      </legend>
      {ASSET_FIELDS[kind].map((field) => {
        const name = `${ASSET_FIELD_PREFIX}${field.key}`;
        const value = item === undefined ? undefined : assetValue(item, field.key);
        if (field.input === 'animation') {
          return (
            <Select
              key={`${kind}:${field.key}`}
              id={`${idPrefix}-${field.key}`}
              name={name}
              label={field.label}
              defaultValue={value ?? ANIMATION_OPTIONS[0]}
              options={ANIMATION_OPTIONS.map((option) => ({ value: option, label: option }))}
            />
          );
        }
        return (
          <Input
            key={`${kind}:${field.key}`}
            id={`${idPrefix}-${field.key}`}
            name={name}
            label={field.label}
            mono
            defaultValue={value}
            hint={
              field.input === 'color'
                ? 'A lower-case #rrggbb colour.'
                : 'An emoji or a few characters.'
            }
            error={errorAt(result, `assets.${field.key}`)}
          />
        );
      })}
    </fieldset>
  );
}

/** The fields an item shares with every other kind. */
function CommonBoxes({
  item,
  idPrefix,
  result,
}: {
  readonly item?: VirtualGood;
  readonly idPrefix: string;
  readonly result: Result;
}): React.JSX.Element {
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Input
          id={`${idPrefix}-name`}
          name="name"
          label="Name"
          required
          maxLength={60}
          defaultValue={item?.name}
          error={errorAt(result, 'name')}
        />
        <Select
          id={`${idPrefix}-rarity`}
          name="rarity"
          label="Rarity"
          hint="Presentation only (q1013): it changes nothing a buyer gets."
          defaultValue={item?.rarity ?? 'common'}
          options={VIRTUAL_GOOD_RARITIES.map((value) => ({ value, label: value }))}
        />
        <Input
          id={`${idPrefix}-price`}
          name="priceCoins"
          label="Price in coins"
          type="number"
          min={1}
          max={1_000_000}
          mono
          defaultValue={item?.priceCoins ?? undefined}
          hint="Empty: not sold. Coins only — nothing sells an item for money."
          error={errorAt(result, 'priceCoins')}
        />
        <Input
          id={`${idPrefix}-drop`}
          name="dropRate"
          label="Drop rate (%)"
          type="number"
          min={0}
          max={100}
          step="0.0001"
          mono
          defaultValue={
            item?.dropRate === null || item === undefined ? undefined : percentValue(item.dropRate)
          }
          hint="The chance, per game decided by play, that it drops free. Empty: never drops."
          error={errorAt(result, 'dropRate')}
        />
      </div>
      <div className="grid gap-1.5">
        <label htmlFor={`${idPrefix}-description`} className="type-caption text-foreground-muted">
          Description
        </label>
        <textarea
          id={`${idPrefix}-description`}
          name="description"
          rows={2}
          maxLength={280}
          defaultValue={item?.description}
          className="w-full rounded-card border border-border bg-surface p-2 text-sm text-foreground outline-none"
        />
      </div>
      <div className="flex flex-wrap gap-6">
        <Checkbox
          id={`${idPrefix}-default`}
          name="defaultOwned"
          label="Free default"
          defaultChecked={item?.defaultOwned ?? false}
          description="Everyone owns it without buying it. A default is neither priced nor dropped."
        />
        <Checkbox
          id={`${idPrefix}-active`}
          name="active"
          label="Active"
          defaultChecked={item?.active ?? false}
          description="Shown in the shop, sold at its price and eligible to drop."
        />
      </div>
    </>
  );
}

export function CreateItemForm({
  csrfField,
}: {
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(createVirtualGoodAction);
  const [kind, setKind] = useState<VirtualGoodKind>('arena_theme');

  return (
    <form {...formProps} aria-label="Add an item" className="space-y-3">
      {csrfField}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Input
          id="item-new-sku"
          name="sku"
          label="SKU"
          required
          mono
          hint="Lower-case letters, digits, dashes and underscores. The id the room and the clients use; fixed for good."
          error={errorAt(result, 'sku')}
        />
        <Select
          id="item-new-kind"
          name="kind"
          label="Kind"
          value={kind}
          onChange={(value) => {
            setKind(value as VirtualGoodKind);
          }}
          hint="Fixed for good."
          options={VIRTUAL_GOOD_KINDS.map((value) => ({ value, label: KIND_LABELS[value] }))}
        />
      </div>
      <CommonBoxes idPrefix="item-new" result={result} />
      <AssetBoxes kind={kind} idPrefix="item-new" result={result} />
      <ComplianceRefusals result={result} />
      <Button type="submit" loading={pending}>
        Add item
      </Button>
      <FormMessage state={result} />
    </form>
  );
}

export function EditItemForm({
  item,
  csrfField,
}: {
  readonly item: VirtualGood;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(updateVirtualGoodAction);
  const idPrefix = `item-${item.id}`;

  return (
    <form {...formProps} aria-label={`Edit ${item.sku}`} className="space-y-3">
      {csrfField}
      <input type="hidden" name="id" value={item.id} />
      <input type="hidden" name="kind" value={item.kind} />
      <CommonBoxes item={item} idPrefix={idPrefix} result={result} />
      <AssetBoxes kind={item.kind} item={item} idPrefix={idPrefix} result={result} />
      <ComplianceRefusals result={result} />
      <Button type="submit" size="sm" variant="secondary" loading={pending}>
        {`Save ${item.sku}`}
      </Button>
      <FormMessage state={result} />
    </form>
  );
}
