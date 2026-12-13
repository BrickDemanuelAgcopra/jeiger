/**
 * The product page's variant pickers (TASK-294 · `BIZ-12` C, PDD §8.15 C), as
 * data: which combination is chosen, and for each option of each axis whether
 * it leads to one that can be bought and where its link goes.
 *
 * The choice is the address (`?variant=<id>`), so the pickers are links, the
 * price, stock badge, unit price and photo the server draws are the chosen
 * combination's, and the page works with no script. An address naming no
 * active combination of this product opens on the first one that can be
 * bought (`initialVariantSelection`). An option no selectable combination goes
 * through is drawn disabled (`variantOptionSelectable`). Gift is passed the
 * chosen id, and the server reads its price.
 */

import {
  initialVariantSelection,
  variantFor,
  variantOptionSelectable,
  variantSelectable,
  type ProductVariant,
  type ProductVariantAxes,
} from '@jeiger/contracts';

/** The query parameter the pickers write. */
export const VARIANT_PARAM = 'variant';

export interface VariantOptionView {
  readonly value: string;
  readonly imageId: string | null;
  readonly selected: boolean;
  /** The combination choosing this option leads to; null when none can be bought. */
  readonly variantId: string | null;
}

export interface VariantPickerView {
  readonly axis: string;
  readonly options: readonly VariantOptionView[];
}

export interface ProductVariantView {
  /** The chosen combination, or undefined when none can be bought. */
  readonly selected: ProductVariant | undefined;
  readonly pickers: readonly VariantPickerView[];
}

/** The variant id an address names: one value, a string. */
export function variantParamOf(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  return first === undefined || first === '' ? undefined : first;
}

/** Null for a product sold in no variants. */
export function productVariantView(
  axes: ProductVariantAxes | undefined,
  variants: readonly ProductVariant[] | undefined,
  requested: string | undefined,
): ProductVariantView | null {
  if (axes === undefined || variants === undefined || axes.length === 0 || variants.length === 0) {
    return null;
  }
  const asked = variants.find((variant) => variant.id === requested);
  const selection: (string | null)[] =
    asked === undefined ? initialVariantSelection(axes.length, variants) : [...asked.options];
  const selected = asked ?? variantFor(variants, selection);

  const pickers = axes.map((axis, axisIndex) => ({
    axis: axis.name,
    options: axis.options.map((option) => {
      const target = selection.map((chosen, index) =>
        index === axisIndex ? option.value : chosen,
      );
      const exact = variantFor(variants, target);
      const leads =
        exact !== undefined && variantSelectable(exact)
          ? exact
          : variantOptionSelectable(variants, [], axisIndex, option.value)
            ? variants.find(
                (variant) =>
                  variantSelectable(variant) && variant.options[axisIndex] === option.value,
              )
            : undefined;
      return {
        value: option.value,
        imageId: option.imageId,
        selected: selection[axisIndex] === option.value,
        variantId: leads?.id ?? null,
      };
    }),
  }));
  return { selected, pickers };
}

/**
 * The photo the chosen combination shows: its own, else the photo of the first
 * of its options that has one, else none (the product's cover then).
 */
export function variantPhotoOf(
  axes: ProductVariantAxes,
  variant: ProductVariant | undefined,
): string | null {
  if (variant === undefined) return null;
  if (variant.imageId !== null) return variant.imageId;
  for (const [index, axis] of axes.entries()) {
    const option = axis.options.find((entry) => entry.value === variant.options[index]);
    if (option?.imageId != null) return option.imageId;
  }
  return null;
}
