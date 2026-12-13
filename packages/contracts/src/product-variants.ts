/**
 * Variants — `BIZ-12` part C (PDD §8.15 C, PRD §12 q1500, TASK-294).
 *
 * Each combination of a product's axes (`./product-variant-axes.js`) is a
 * `product_variants` row with its own price, stock status, SKU and photo —
 * Shopee's `model`, Lazada's SKU. The rules here are pure, so the API, the
 * dashboard's grid and the web and phone pickers apply the same ones:
 *
 * - {@link reconcileVariants}: what an edit of the axes does to the stored
 *   rows — a combination that still exists keeps its row (and its id, which a
 *   gift may name), one whose option left an axis is archived, a new one is
 *   added.
 * - {@link fromPriceMinor}: the product's own price becomes the lowest active
 *   priced combination's ("from ₱X"), written in the same transaction, so every
 *   reader of `products.price_minor` (masonry, search, events, quotes) keeps a
 *   sensible price.
 * - {@link stockStatusOfVariants}: the product is available while any active
 *   combination is.
 * - {@link variantOptionSelectable}: a picker greys out an option no available
 *   combination goes through.
 */

import type { FieldError } from './errors.js';
import {
  stockAvailabilityOf,
  stockGiftable,
  stockVocabularyOf,
  type StockAvailability,
  type StockStatus,
  type StockVocabulary,
} from './product.js';
import { sameVariantOptions, variantCombinations, variantKeyOf } from './product-variant-axes.js';

/** `active` is on sale; `archived` is a combination an edit removed, kept for what names it. */
export const PRODUCT_VARIANT_STATUSES = ['active', 'archived'] as const;
export type ProductVariantStatus = (typeof PRODUCT_VARIANT_STATUSES)[number];

/** A product with active variants is gifted as one of them: no `variantId`, no gift. */
export const VARIANT_REQUIRED = 'variant_required';
/** The variant is not this product's, is archived, or cannot be bought now. */
export const VARIANT_UNAVAILABLE = 'variant_unavailable';
/** A combination that is not one of the axes' (or a stock word of the other vocabulary). */
export const VARIANT_INVALID = 'variant_invalid';

/** What the pure rules read of a stored or written combination. */
export interface VariantLike {
  readonly options: readonly string[];
}

interface PricedVariant {
  readonly priceMinor: number | null;
  readonly status?: ProductVariantStatus;
}

interface StockedVariant {
  readonly stockStatus: StockStatus;
  readonly status?: ProductVariantStatus;
}

const isActive = (variant: { readonly status?: ProductVariantStatus }): boolean =>
  variant.status === undefined || variant.status === 'active';

/**
 * What an edit of the axes does to the stored combinations, in the axes'
 * order: `keep` the rows whose option tuple is still a combination (an
 * archived one comes back), `archive` the active rows whose tuple is not, and
 * `add` the combinations no row holds yet.
 */
export function reconcileVariants<
  T extends VariantLike & { readonly status?: ProductVariantStatus },
>(
  axes: readonly { readonly options: readonly { readonly value: string }[] }[],
  existing: readonly T[],
): { keep: T[]; archive: T[]; add: string[][] } {
  const byKey = new Map(existing.map((row) => [variantKeyOf(row.options), row]));
  const keep: T[] = [];
  const add: string[][] = [];
  const wanted = new Set<string>();
  for (const options of variantCombinations(axes)) {
    const key = variantKeyOf(options);
    wanted.add(key);
    const row = byKey.get(key);
    if (row === undefined) add.push(options);
    else keep.push(row);
  }
  const archive = existing.filter((row) => isActive(row) && !wanted.has(variantKeyOf(row.options)));
  return { keep, archive, add };
}

/**
 * The product's "from" price: the lowest priced active combination, or null
 * when none is priced (the product then keeps its own price).
 */
export function fromPriceMinor(variants: readonly PricedVariant[]): number | null {
  let lowest: number | null = null;
  for (const variant of variants) {
    if (!isActive(variant) || variant.priceMinor === null) continue;
    if (lowest === null || variant.priceMinor < lowest) lowest = variant.priceMinor;
  }
  return lowest;
}

const AVAILABILITY_RANK: Readonly<Record<StockAvailability, number>> = {
  available: 0,
  upcoming: 1,
  paused: 2,
  gone: 3,
};

/**
 * The product's stock status from its combinations: the first active one of
 * the best availability (available, then upcoming, then paused, then gone) —
 * so one size in stock makes the dress in stock. Null with no active
 * combination, when the product keeps its own.
 */
export function stockStatusOfVariants(variants: readonly StockedVariant[]): StockStatus | null {
  let best: StockStatus | null = null;
  for (const variant of variants) {
    if (!isActive(variant)) continue;
    if (
      best === null ||
      AVAILABILITY_RANK[stockAvailabilityOf(variant.stockStatus)] <
        AVAILABILITY_RANK[stockAvailabilityOf(best)]
    ) {
      best = variant.stockStatus;
    }
  }
  return best;
}

/** A combination a shopper may pick and a gift may be bought for. */
export function variantSelectable(variant: StockedVariant): boolean {
  return isActive(variant) && stockGiftable(variant.stockStatus);
}

/**
 * The problems with a write's combinations against the axes it leaves: each
 * names one combination of the axes (one value per axis, in order), none
 * twice, and — given the product's stock vocabulary — each stock word is of
 * that vocabulary. Paths are `variants.<index>.<field>`.
 */
export function validateVariantWrites(
  axes: readonly { readonly options: readonly { readonly value: string }[] }[],
  writes: readonly (VariantLike & { readonly stockStatus?: StockStatus | undefined })[],
  vocabulary?: StockVocabulary,
): FieldError[] {
  const problems: FieldError[] = [];
  const combinations = new Set(variantCombinations(axes).map(variantKeyOf));
  const seen = new Set<string>();
  writes.forEach((write, index) => {
    const key = variantKeyOf(write.options);
    if (!combinations.has(key)) {
      problems.push({
        path: `variants.${index}.options`,
        code: VARIANT_INVALID,
        message:
          axes.length === 0
            ? 'Add a variant axis before pricing combinations.'
            : `${write.options.join(' / ')} is not one of this product's combinations.`,
      });
    } else if (seen.has(key)) {
      problems.push({
        path: `variants.${index}.options`,
        code: VARIANT_INVALID,
        message: `${write.options.join(' / ')} is listed twice.`,
      });
    }
    seen.add(key);
    if (
      vocabulary !== undefined &&
      write.stockStatus !== undefined &&
      stockVocabularyOf(write.stockStatus) !== vocabulary
    ) {
      problems.push({
        path: `variants.${index}.stockStatus`,
        code: VARIANT_INVALID,
        message: 'Use the same kind of availability as the product.',
      });
    }
  });
  return problems;
}

/** The combination a full selection names (one value per axis), if any. */
export function variantFor<T extends VariantLike>(
  variants: readonly T[],
  selected: readonly (string | null)[],
): T | undefined {
  if (selected.some((value) => value === null)) return undefined;
  return variants.find((variant) => sameVariantOptions(variant.options, selected as string[]));
}

/**
 * Whether a picker's option leads anywhere: some selectable combination has
 * `value` on `axisIndex` and agrees with what is chosen on the other axes.
 */
export function variantOptionSelectable(
  variants: readonly (VariantLike & StockedVariant)[],
  selected: readonly (string | null)[],
  axisIndex: number,
  value: string,
): boolean {
  return variants.some(
    (variant) =>
      variantSelectable(variant) &&
      variant.options[axisIndex] === value &&
      selected.every(
        (chosen, index) =>
          index === axisIndex || chosen === null || variant.options[index] === chosen,
      ),
  );
}

/** The first selectable combination's values: what a product page opens on. */
export function initialVariantSelection(
  axisCount: number,
  variants: readonly (VariantLike & StockedVariant)[],
): (string | null)[] {
  const first = variants.find(variantSelectable);
  return Array.from({ length: axisCount }, (_, index) => first?.options[index] ?? null);
}

/**
 * A picker press: the selection with `value` on `axisIndex`, or — when that
 * combination cannot be bought — the first selectable one with `value` there,
 * so choosing Navy while M is chosen and Navy / M is sold out lands on Navy / L.
 * Unchanged when no selectable combination has `value` (the option is disabled).
 */
export function variantSelectionAfter(
  variants: readonly (VariantLike & StockedVariant)[],
  selection: readonly (string | null)[],
  axisIndex: number,
  value: string,
): (string | null)[] {
  const next = selection.map((chosen, index) => (index === axisIndex ? value : chosen));
  const exact = variantFor(variants, next);
  if (exact !== undefined && variantSelectable(exact)) return next;
  const fallback = variants.find(
    (variant) => variantSelectable(variant) && variant.options[axisIndex] === value,
  );
  return fallback === undefined ? [...selection] : [...fallback.options];
}
