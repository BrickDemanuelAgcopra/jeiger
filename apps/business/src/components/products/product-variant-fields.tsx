'use client';

/**
 * Variants — the axes editor and the grid of combinations (TASK-294 · `BIZ-12`
 * C, PDD §8.15 C).
 *
 * At most two axes (`MAX_VARIANT_AXES`, Shopee's `tier_variation`), each a
 * name and its options as chips; the product type's `suggestedAxes` (Lazada's
 * pickers: "Color Family", "Size", "Storage Capacity", "Tire Size") are offered
 * as one-tap axes. An option may carry one of the product's photos. Below,
 * `variantCombinations` lists every combination — a dress in 3 colours × 4
 * sizes is 12 rows — each with its price, stock, SKU and photo.
 *
 * The state is written to one hidden field (`VARIANTS_FIELD`) as JSON, which
 * `parseVariantsField` turns into the API's `variantAxes` and `variants`, the
 * price converted to minor units there, once. A row keeps what was typed for
 * it while the axes change, keyed by its option tuple, so renaming nothing and
 * adding a size does not clear the prices already entered.
 */

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  MAX_VARIANT_AXES,
  VARIANT_AXIS_NAME_MAX,
  VARIANT_OPTION_VALUE_MAX,
  VARIANT_OPTIONS_MAX,
  variantCombinations,
  variantKeyOf,
  variantLabelOf,
  type ProductVariant,
  type ProductVariantAxes,
  type StockStatus,
} from '@jeiger/contracts';
import { Button, Input, Select } from '@jeiger/ui';

import {
  VARIANTS_FIELD,
  fromMinorUnits,
  type VariantRowState,
  type VariantsFieldState,
} from '@/lib/product-form';

type AxisState = VariantsFieldState['axes'][number];

/** A photo the product holds, offered for an option or a combination. */
export interface VariantPhotoChoice {
  readonly id: string;
  readonly thumbnail?: string;
}

/** Whether `value` is already an option of the axis, ignoring case. */
export function hasOption(axis: AxisState, value: string): boolean {
  return axis.options.some(
    (option) => option.value.localeCompare(value, undefined, { sensitivity: 'accent' }) === 0,
  );
}

/** The grid's rows for the axes: each combination with what was typed for it, or a fresh row. */
export function rowsFor(
  axes: readonly AxisState[],
  held: ReadonlyMap<string, VariantRowState>,
  stockDefault: StockStatus,
): VariantRowState[] {
  return variantCombinations(axes).map(
    (options) =>
      held.get(variantKeyOf(options)) ?? {
        options,
        price: '',
        stockStatus: stockDefault,
        sku: '',
        imageId: null,
      },
  );
}

/** The saved combinations as rows, keyed by option tuple. */
export function savedRows(
  variants: readonly ProductVariant[],
): ReadonlyMap<string, VariantRowState> {
  return new Map(
    variants.map((variant) => [
      variantKeyOf(variant.options),
      {
        options: variant.options,
        price: fromMinorUnits(variant.priceMinor),
        stockStatus: variant.stockStatus,
        sku: variant.sku ?? '',
        imageId: variant.imageId,
      },
    ]),
  );
}

export function ProductVariantFields({
  savedAxes,
  savedVariants,
  suggestedAxes,
  photos,
  stockOptions,
  stockDefault,
  error,
}: {
  readonly savedAxes: ProductVariantAxes;
  readonly savedVariants: readonly ProductVariant[];
  /** The product type's suggested axes, offered while there is room. */
  readonly suggestedAxes: readonly string[];
  /** The product's photos; none before it is created. */
  readonly photos: readonly VariantPhotoChoice[];
  /** The stock words of the product's vocabulary (goods or booking). */
  readonly stockOptions: readonly StockStatus[];
  readonly stockDefault: StockStatus;
  readonly error?: string | undefined;
}): React.JSX.Element {
  const t = useTranslations('products.variants');
  const tProducts = useTranslations('products');
  const [axes, setAxes] = useState<readonly AxisState[]>(savedAxes);
  const [held, setHeld] = useState<ReadonlyMap<string, VariantRowState>>(() =>
    savedRows(savedVariants),
  );
  const [drafts, setDrafts] = useState<readonly string[]>(() => savedAxes.map(() => ''));
  // A stable key per axis box, so removing the first does not hand its typing to the second.
  const [axisKeys, setAxisKeys] = useState<readonly number[]>(() => savedAxes.map((_, at) => at));

  const rows = rowsFor(axes, held, stockDefault);
  const field: VariantsFieldState = { axes, rows };

  const setAxis = (index: number, next: AxisState): void =>
    setAxes(axes.map((axis, at) => (at === index ? next : axis)));
  const addAxis = (name: string): void => {
    if (axes.length >= MAX_VARIANT_AXES) return;
    setAxes([...axes, { name, options: [] }]);
    setDrafts([...drafts, '']);
    setAxisKeys([...axisKeys, Math.max(-1, ...axisKeys) + 1]);
  };
  const removeAxis = (index: number): void => {
    setAxes(axes.filter((_, at) => at !== index));
    setDrafts(drafts.filter((_, at) => at !== index));
    setAxisKeys(axisKeys.filter((_, at) => at !== index));
  };
  const addOption = (index: number): void => {
    const axis = axes[index];
    const value = (drafts[index] ?? '').trim();
    if (axis === undefined || value === '' || hasOption(axis, value)) return;
    if (axis.options.length >= VARIANT_OPTIONS_MAX) return;
    setAxis(index, { ...axis, options: [...axis.options, { value, imageId: null }] });
    setDrafts(drafts.map((draft, at) => (at === index ? '' : draft)));
  };
  const setRow = (row: VariantRowState, patch: Partial<VariantRowState>): void => {
    const next = new Map(held);
    next.set(variantKeyOf(row.options), { ...row, ...patch });
    setHeld(next);
  };

  const photoOptions = [
    { value: '', label: t('noPhoto') },
    ...photos.map((photo, index) => ({ value: photo.id, label: t('photo', { n: index + 1 }) })),
  ];
  const suggestions = suggestedAxes.filter(
    (name) =>
      !axes.some(
        (axis) => axis.name.localeCompare(name, undefined, { sensitivity: 'accent' }) === 0,
      ),
  );
  const describedBy = error === undefined ? undefined : 'product-variants-error';

  return (
    <fieldset className="space-y-4" aria-describedby={describedBy} data-testid="product-variants">
      <legend className="type-label">{t('title')}</legend>
      <p className="type-caption text-foreground-muted">{t('hint')}</p>
      <input type="hidden" name={VARIANTS_FIELD} value={JSON.stringify(field)} />

      {axes.map((axis, index) => (
        <div
          key={axisKeys[index] ?? `axis-${axis.name}`}
          className="space-y-2 rounded-md border border-border p-3"
          data-testid={`variant-axis-${index}`}
        >
          <div className="grid grid-cols-[1fr_auto] items-end gap-2">
            <Input
              label={t('axisName', { n: index + 1 })}
              value={axis.name}
              maxLength={VARIANT_AXIS_NAME_MAX}
              onChange={(event) => setAxis(index, { ...axis, name: event.target.value })}
            />
            <Button type="button" size="sm" variant="ghost" onClick={() => removeAxis(index)}>
              {t('removeAxis')}
            </Button>
          </div>

          <ul className="flex flex-wrap gap-2" aria-label={t('optionsOf', { name: axis.name })}>
            {axis.options.map((option, optionIndex) => (
              <li
                key={option.value}
                className="flex items-center gap-1 rounded-full border border-border px-2 py-1 text-sm"
              >
                <span>{option.value}</span>
                {photos.length === 0 ? null : (
                  <Select
                    aria-label={t('optionPhoto', { option: option.value })}
                    value={option.imageId ?? ''}
                    onChange={(value) =>
                      setAxis(index, {
                        ...axis,
                        options: axis.options.map((entry, at) =>
                          at === optionIndex
                            ? { ...entry, imageId: value === '' ? null : value }
                            : entry,
                        ),
                      })
                    }
                    options={photoOptions}
                  />
                )}
                <button
                  type="button"
                  className="px-1 text-foreground-muted hover:text-danger"
                  aria-label={t('removeOption', { option: option.value })}
                  onClick={() =>
                    setAxis(index, {
                      ...axis,
                      options: axis.options.filter((_, at) => at !== optionIndex),
                    })
                  }
                >
                  ×
                </button>
              </li>
            ))}
          </ul>

          <div className="grid grid-cols-[1fr_auto] items-end gap-2">
            <Input
              label={t('newOption')}
              value={drafts[index] ?? ''}
              maxLength={VARIANT_OPTION_VALUE_MAX}
              onChange={(event) =>
                setDrafts(drafts.map((draft, at) => (at === index ? event.target.value : draft)))
              }
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  addOption(index);
                }
              }}
            />
            <Button type="button" size="sm" variant="secondary" onClick={() => addOption(index)}>
              {t('addOption')}
            </Button>
          </div>
        </div>
      ))}

      {axes.length >= MAX_VARIANT_AXES ? (
        <p className="type-caption text-foreground-muted">{t('maxAxes')}</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {suggestions.map((name) => (
            <Button
              key={name}
              type="button"
              size="sm"
              variant="outline"
              onClick={() => addAxis(name)}
            >
              {t('addSuggested', { name })}
            </Button>
          ))}
          <Button type="button" size="sm" variant="outline" onClick={() => addAxis('')}>
            {t('addAxis')}
          </Button>
        </div>
      )}

      {rows.length === 0 ? null : (
        <div className="overflow-x-auto">
          <p className="type-caption mb-2 text-foreground-muted">
            {t('combinations', { count: rows.length })}
          </p>
          <table className="w-full text-sm" data-testid="variant-grid">
            <thead>
              <tr className="text-left text-foreground-muted">
                <th scope="col" className="py-1 pr-2">
                  {t('combination')}
                </th>
                <th scope="col" className="py-1 pr-2">
                  {tProducts('price')}
                </th>
                <th scope="col" className="py-1 pr-2">
                  {tProducts('stock')}
                </th>
                <th scope="col" className="py-1 pr-2">
                  {t('sku')}
                </th>
                {photos.length === 0 ? null : (
                  <th scope="col" className="py-1">
                    {t('photoColumn')}
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const label = variantLabelOf(row.options);
                return (
                  <tr key={variantKeyOf(row.options)} className="align-top">
                    <th scope="row" className="py-1 pr-2 font-normal">
                      {label}
                    </th>
                    <td className="py-1 pr-2">
                      <Input
                        aria-label={t('priceOf', { variant: label })}
                        mono
                        inputMode="decimal"
                        value={row.price}
                        onChange={(event) => setRow(row, { price: event.target.value })}
                      />
                    </td>
                    <td className="py-1 pr-2">
                      <Select
                        aria-label={t('stockOf', { variant: label })}
                        value={row.stockStatus}
                        onChange={(value) => setRow(row, { stockStatus: value as StockStatus })}
                        options={stockOptions.map((value) => ({
                          value,
                          label: tProducts(`stockStatuses.${value}`),
                        }))}
                      />
                    </td>
                    <td className="py-1 pr-2">
                      <Input
                        aria-label={t('skuOf', { variant: label })}
                        mono
                        value={row.sku}
                        onChange={(event) => setRow(row, { sku: event.target.value })}
                      />
                    </td>
                    {photos.length === 0 ? null : (
                      <td className="py-1">
                        <Select
                          aria-label={t('photoOf', { variant: label })}
                          value={row.imageId ?? ''}
                          onChange={(value) =>
                            setRow(row, { imageId: value === '' ? null : value })
                          }
                          options={photoOptions}
                        />
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="type-caption mt-2 text-foreground-muted">{t('fromHint')}</p>
        </div>
      )}

      {error === undefined ? null : (
        <span id="product-variants-error" role="alert" className="type-caption text-danger">
          {error}
        </span>
      )}
    </fieldset>
  );
}
