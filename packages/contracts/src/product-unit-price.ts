/**
 * Unit price — `BIZ-12` part B (PDD §8.15 B, PRD §12 q1500, TASK-293).
 *
 * Google Merchant Center's `unit_pricing_measure` and
 * `unit_pricing_base_measure` (research note
 * `docs/research/product-details-by-category.md` §4): the **measure** is how
 * much one item holds (155 g, 1 kg, 400 ml, 6 ct) and the **base** the amount a
 * price is quoted per (100 g, 1 kg, 100 ml, 1 ct). Both are in one unit family
 * — mass, volume or count — so "₱24.19 / 100 g" can be computed at all.
 *
 * The unit price is **computed, never stored**: {@link unitPriceMinor} is
 * integer arithmetic on the price's minor units, rounded half up to a whole
 * minor unit. The measure values are quantities, not money, so they may carry
 * decimals (1.5 l, 0.25 kg) — at most {@link PRODUCT_UNIT_DECIMALS} of them,
 * which is what lets the division run on integers.
 *
 * "Sold by the kilo" (fruit) is a measure and a base of 1 kg: the unit price is
 * then the price itself, shown as "₱120.00 / kg".
 */

import { z } from 'zod';

/** Google's units, those JEIGER's markets use (no oz, lb, floz). */
export const PRODUCT_UNITS = ['mg', 'g', 'kg', 'ml', 'cl', 'l', 'ct'] as const;
export const ProductUnitSchema = z.enum(PRODUCT_UNITS);
export type ProductUnit = z.infer<typeof ProductUnitSchema>;

export const PRODUCT_UNIT_FAMILIES = ['mass', 'volume', 'count'] as const;
export type ProductUnitFamily = (typeof PRODUCT_UNIT_FAMILIES)[number];

/** Each unit's family and its size in the family's smallest unit (mg, ml, ct). */
export const PRODUCT_UNIT_TABLE: Readonly<
  Record<ProductUnit, { readonly family: ProductUnitFamily; readonly factor: number }>
> = {
  mg: { family: 'mass', factor: 1 },
  g: { family: 'mass', factor: 1000 },
  kg: { family: 'mass', factor: 1_000_000 },
  ml: { family: 'volume', factor: 1 },
  cl: { family: 'volume', factor: 10 },
  l: { family: 'volume', factor: 1000 },
  ct: { family: 'count', factor: 1 },
};

/** The units of one family, smallest first. */
export function productUnitsOf(family: ProductUnitFamily): ProductUnit[] {
  return PRODUCT_UNITS.filter((unit) => PRODUCT_UNIT_TABLE[unit].family === family);
}

/** Decimals a measure or base value may carry. */
export const PRODUCT_UNIT_DECIMALS = 3;
/** The largest measure or base value (a million kg is not a retail item). */
export const PRODUCT_UNIT_VALUE_MAX = 1_000_000;

const SCALE = 10 ** PRODUCT_UNIT_DECIMALS;

function hasAtMostDecimals(value: number): boolean {
  return Math.abs(Math.round(value * SCALE) - value * SCALE) < 1e-6;
}

export const ProductUnitQuantitySchema = z
  .object({
    value: z
      .number()
      .positive()
      .max(PRODUCT_UNIT_VALUE_MAX)
      .refine(hasAtMostDecimals, `At most ${PRODUCT_UNIT_DECIMALS} decimals.`),
    unit: ProductUnitSchema,
  })
  .strict();
export type ProductUnitQuantity = z.infer<typeof ProductUnitQuantitySchema>;

/** The refusal a write gets when the measure and the base are of two families. */
export const UNIT_FAMILY_MISMATCH = 'unit_family_mismatch';

/** True when the measure and the base are in one family (g with kg, never g with ml). */
export function unitFamiliesMatch(pricing: {
  readonly measure: { readonly unit: ProductUnit };
  readonly base: { readonly unit: ProductUnit };
}): boolean {
  return (
    PRODUCT_UNIT_TABLE[pricing.measure.unit].family === PRODUCT_UNIT_TABLE[pricing.base.unit].family
  );
}

/**
 * How much one item holds and the amount its price is quoted per. The refine
 * names `base.unit`, so a form puts the sentence under the "Price per" unit.
 */
export const ProductUnitPricingSchema = z
  .object({ measure: ProductUnitQuantitySchema, base: ProductUnitQuantitySchema })
  .strict()
  .refine(unitFamiliesMatch, {
    path: ['base', 'unit'],
    message: 'Price per must be in the same kind of unit as Contains (weight, volume or count).',
  });
export type ProductUnitPricing = z.infer<typeof ProductUnitPricingSchema>;

/** A quantity in thousandths of the family's smallest unit, as an exact integer. */
function scaled(quantity: ProductUnitQuantity): bigint {
  return (
    BigInt(Math.round(quantity.value * SCALE)) * BigInt(PRODUCT_UNIT_TABLE[quantity.unit].factor)
  );
}

/**
 * The price per base amount in minor units: `priceMinor × base ÷ measure`,
 * rounded half up to a whole minor unit. Null when there is no price, and
 * null when the two units are of different families (no such price exists).
 *
 * 155 g at ₱37.50 (3750) per 100 g → 3750 × 100 ÷ 155 = 2419.35… → 2419.
 */
export function unitPriceMinor(
  priceMinor: number | null,
  pricing: ProductUnitPricing,
): number | null {
  if (priceMinor === null || !unitFamiliesMatch(pricing)) return null;
  const numerator = BigInt(priceMinor) * scaled(pricing.base);
  const denominator = scaled(pricing.measure);
  // Half up for a non-negative price (a write refuses a negative one); the
  // sign is carried so a negative input rounds symmetrically rather than wrongly.
  const negative = numerator < BigInt(0);
  const magnitude = negative ? -numerator : numerator;
  const rounded = (magnitude * BigInt(2) + denominator) / (denominator * BigInt(2));
  return Number(negative ? -rounded : rounded);
}

/**
 * The base the dashboard proposes for a measure: 1 kg for a measure in kg and
 * 1 l for one in l (sold by the kilo or the litre), otherwise 100 g, 100 ml or
 * 1 ct.
 */
export function defaultUnitBase(measureUnit: ProductUnit): ProductUnitQuantity {
  if (measureUnit === 'kg' || measureUnit === 'l') return { value: 1, unit: measureUnit };
  switch (PRODUCT_UNIT_TABLE[measureUnit].family) {
    case 'mass':
      return { value: 100, unit: 'g' };
    case 'volume':
      return { value: 100, unit: 'ml' };
    case 'count':
      return { value: 1, unit: 'ct' };
  }
}

/** Minor units per major unit for a currency, from `Intl`'s own data. */
function minorUnitScale(currency: string, locale: string | undefined): number {
  const digits =
    new Intl.NumberFormat(locale, { style: 'currency', currency }).resolvedOptions()
      .maximumFractionDigits ?? 2;
  return 10 ** digits;
}

/**
 * "₱24.19 / 100 g", or "₱120.00 / kg" when the base value is 1. Null when
 * there is no unit price (no price, or mismatched families).
 */
export function formatUnitPrice(
  priceMinor: number | null,
  currency: string,
  pricing: ProductUnitPricing,
  locale?: string,
): string | null {
  const minor = unitPriceMinor(priceMinor, pricing);
  if (minor === null) return null;
  const money = new Intl.NumberFormat(locale, { style: 'currency', currency }).format(
    minor / minorUnitScale(currency, locale),
  );
  const { value, unit } = pricing.base;
  const amount =
    value === 1
      ? ''
      : `${new Intl.NumberFormat(locale, { maximumFractionDigits: PRODUCT_UNIT_DECIMALS }).format(value)} `;
  return `${money} / ${amount}${unit}`;
}
