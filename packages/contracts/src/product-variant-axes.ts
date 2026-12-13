/**
 * Variant axes — `BIZ-12` part C (PDD §8.15 C, PRD §12 q1500, TASK-294).
 *
 * A product sold in more than one form says **how** it varies on at most two
 * axes, Shopee's `tier_variation` ("color + size … maximum supported") and
 * Lazada's sale props as read on its PH pages (research note
 * `docs/research/product-details-by-category.md` §3, §6): "Color Family" ×
 * "Size" on a dress, "Color Family" × "Storage Capacity" on a phone, "Tire
 * Size" on a tire. Each axis lists its options, and an option may carry a
 * photo (Shopee's option image) — one of the product's own uploads.
 *
 * This file has no dependency on `./product.js`, because `ProductSchema`
 * embeds these shapes: the variant rules that need the stock vocabulary are
 * in `./product-variants.js`, which imports both.
 */

import { z } from 'zod';

import { IdSchema } from './primitives.js';

/** Shopee's ceiling: two tiers. A third is refused as {@link TOO_MANY_VARIANT_AXES}. */
export const MAX_VARIANT_AXES = 2;
export const VARIANT_AXIS_NAME_MAX = 40;
export const VARIANT_OPTION_VALUE_MAX = 40;
/** Options on one axis (30 × 30 = 900 combinations at most). */
export const VARIANT_OPTIONS_MAX = 30;
export const VARIANT_COMBINATIONS_MAX = VARIANT_OPTIONS_MAX ** MAX_VARIANT_AXES;

/** The refusal a third axis gets (a 422, not a shape error). */
export const TOO_MANY_VARIANT_AXES = 'too_many_variant_axes';

/** Two option values, or two axis names, are the same when they match ignoring case. */
function sameWords(a: string, b: string): boolean {
  return a.localeCompare(b, undefined, { sensitivity: 'accent' }) === 0;
}

function duplicateIndex(values: readonly string[]): number {
  return values.findIndex((value, index) =>
    values.slice(0, index).some((earlier) => sameWords(earlier, value)),
  );
}

/** One choice on an axis: "Navy", "M", "12GB+256GB", "205/55 R16". */
export const ProductVariantOptionSchema = z
  .object({
    value: z.string().trim().min(1).max(VARIANT_OPTION_VALUE_MAX),
    /** One of the product's own uploads, shown on the picker; null for none. */
    imageId: IdSchema.nullable(),
  })
  .strict();
export type ProductVariantOption = z.infer<typeof ProductVariantOptionSchema>;

/** One axis: its name and its options, in the order the picker shows them. */
export const ProductVariantAxisSchema = z
  .object({
    name: z.string().trim().min(1).max(VARIANT_AXIS_NAME_MAX),
    options: z
      .array(ProductVariantOptionSchema)
      .min(1)
      .max(VARIANT_OPTIONS_MAX)
      .superRefine((options, context) => {
        const index = duplicateIndex(options.map((option) => option.value));
        if (index >= 0) {
          context.addIssue({
            code: 'custom',
            path: [index, 'value'],
            message: `"${options[index]?.value ?? ''}" is listed twice.`,
          });
        }
      }),
  })
  .strict();
export type ProductVariantAxis = z.infer<typeof ProductVariantAxisSchema>;

/** A product's axes: none, one or two, with different names. */
export const ProductVariantAxesSchema = z
  .array(ProductVariantAxisSchema)
  .max(MAX_VARIANT_AXES)
  .superRefine((axes, context) => {
    const index = duplicateIndex(axes.map((axis) => axis.name));
    if (index >= 0) {
      context.addIssue({
        code: 'custom',
        path: [index, 'name'],
        message: `Two axes are both called "${axes[index]?.name ?? ''}".`,
      });
    }
  });
export type ProductVariantAxes = z.infer<typeof ProductVariantAxesSchema>;

/**
 * Every combination of the axes' options, one value per axis in axis order,
 * the first axis varying slowest: Red/S, Red/M, Blue/S, Blue/M. No axes, no
 * combinations — a product without variants.
 */
export function variantCombinations(
  axes: readonly { readonly options: readonly { readonly value: string }[] }[],
): string[][] {
  if (axes.length === 0) return [];
  let combinations: string[][] = [[]];
  for (const axis of axes) {
    const next: string[][] = [];
    for (const prefix of combinations) {
      for (const option of axis.options) next.push(prefix.concat(option.value));
    }
    combinations = next;
  }
  return combinations;
}

/** A stable key for one option tuple (a map key, a React key). */
export function variantKeyOf(options: readonly string[]): string {
  return JSON.stringify(options);
}

/** Whether two option tuples name the same combination (exact values, axis order). */
export function sameVariantOptions(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/** "Navy / M": what a gift, a receipt and a grid row call a combination. */
export function variantLabelOf(options: readonly string[]): string {
  return options.join(' / ');
}
