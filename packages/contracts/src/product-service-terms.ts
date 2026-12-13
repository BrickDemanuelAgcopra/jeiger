/**
 * Services — `BIZ-12` part E (PDD §8.15 E, PRD §12 q1500, TASK-296).
 *
 * A product whose type is `kind = service` (a haircut, a massage, an oil
 * change) is not stocked and not priced per unit: it takes a **duration** and a
 * **price type**, the two things Google keeps for services outside Merchant
 * Center (research note `docs/research/product-details-by-category.md` §4):
 *
 * - Reserve with Google's services feed gives a duration that is EXACT,
 *   STARTS_AT or RANGE, and a price with an interpretation;
 * - Google Business Profile Services gives a name, a description and a price.
 *
 * JEIGER's shape: `durationMinutes` (and an optional `durationMaxMinutes` for
 * "30–60 min"), and a `priceType` of `fixed` (₱500), `starts_at` (from ₱250) or
 * `range` (₱300–₱800, the upper bound in `priceMaxMinor`). The lower price is
 * the product's own `priceMinor`, so masonry, search, gifts and events keep
 * reading the one column they already read.
 *
 * {@link validateServiceTerms} is the one rule the API's write and the
 * dashboard's form both apply; {@link formatServiceTerms} is the one line the
 * web and phone product pages and the grids draw.
 */

import { z } from 'zod';

import type { FieldError } from './errors.js';
import { MinorUnitsSchema } from './primitives.js';

/** Google's price interpretations, in JEIGER's words. */
export const PRODUCT_PRICE_TYPES = ['fixed', 'starts_at', 'range'] as const;
export const ProductPriceTypeSchema = z.enum(PRODUCT_PRICE_TYPES);
export type ProductPriceType = z.infer<typeof ProductPriceTypeSchema>;

/** The shortest service a business lists (a beard trim) and the longest (a day's spa package). */
export const SERVICE_DURATION_MIN_MINUTES = 5;
export const SERVICE_DURATION_MAX_MINUTES = 1440;

const DurationSchema = z
  .int()
  .min(SERVICE_DURATION_MIN_MINUTES, `At least ${SERVICE_DURATION_MIN_MINUTES} minutes.`)
  .max(SERVICE_DURATION_MAX_MINUTES, `At most ${SERVICE_DURATION_MAX_MINUTES} minutes (a day).`);

/** The refusals a service write gets (422, `details.fieldErrors`). */
export const SERVICE_TERMS_INVALID = 'service_terms_invalid';
export const SERVICE_TERMS_REQUIRED = 'service_terms_required';
/** A unit price on a service: a haircut is not sold per 100 g. */
export const NOT_FOR_SERVICES = 'not_for_services';

/**
 * A service's duration and price type. The cross-field rules that need no
 * price (the longer duration, `priceMaxMinor` only for a range) are refinements
 * here, so a form and the API name the same box; the rule against the price is
 * {@link validateServiceTerms}.
 */
export const ProductServiceTermsSchema = z
  .object({
    durationMinutes: DurationSchema,
    /** "Up to": 30–60 min. Null (or left out) for one length. */
    durationMaxMinutes: DurationSchema.nullable().default(null),
    priceType: ProductPriceTypeSchema,
    /** The top of a `range`, integer minor units; null (or left out) for any other type. */
    priceMaxMinor: MinorUnitsSchema.nonnegative().nullable().default(null),
  })
  .strict()
  .superRefine((terms, context) => {
    if (terms.durationMaxMinutes !== null && terms.durationMaxMinutes < terms.durationMinutes) {
      context.addIssue({
        code: 'custom',
        path: ['durationMaxMinutes'],
        message: 'The longest time must be at least the shortest.',
      });
    }
    if (terms.priceType === 'range' && terms.priceMaxMinor === null) {
      context.addIssue({
        code: 'custom',
        path: ['priceMaxMinor'],
        message: 'A price range needs a maximum price.',
      });
    }
    if (terms.priceType !== 'range' && terms.priceMaxMinor !== null) {
      context.addIssue({
        code: 'custom',
        path: ['priceMaxMinor'],
        message: 'Only a price range has a maximum price.',
      });
    }
  });
export type ProductServiceTerms = z.infer<typeof ProductServiceTermsSchema>;

/**
 * Every problem with these terms for a product priced at `priceMinor`, each at
 * `serviceTerms.<field>` (or `priceMinor`), code {@link SERVICE_TERMS_INVALID}.
 * Empty when they are fine.
 *
 * Beyond the schema: a range's maximum is at or above the price, and a
 * "starts at" or a range needs a price to start from.
 */
export function validateServiceTerms(terms: unknown, priceMinor: number | null): FieldError[] {
  const parsed = ProductServiceTermsSchema.safeParse(terms);
  if (!parsed.success) {
    return parsed.error.issues.map((issue) => ({
      path: ['serviceTerms', ...issue.path.map(String)].join('.'),
      code: SERVICE_TERMS_INVALID,
      message: issue.message,
    }));
  }
  const problems: FieldError[] = [];
  const { priceType, priceMaxMinor } = parsed.data;
  if (priceType !== 'fixed' && priceMinor === null) {
    problems.push({
      path: 'priceMinor',
      code: SERVICE_TERMS_INVALID,
      message:
        priceType === 'range'
          ? 'A price range needs a lowest price.'
          : 'A "starts at" price needs a price.',
    });
  }
  if (
    priceType === 'range' &&
    priceMaxMinor !== null &&
    priceMinor !== null &&
    priceMaxMinor < priceMinor
  ) {
    problems.push({
      path: 'serviceTerms.priceMaxMinor',
      code: SERVICE_TERMS_INVALID,
      message: 'The maximum price must be at or above the price.',
    });
  }
  return problems;
}

/** The words the line is built from; English by default, a surface passes its own. */
export interface ServiceTermsWords {
  /** Before a "starts at" price: "from ₱250". */
  readonly from: string;
  readonly minutes: string;
  readonly hours: string;
}

export const SERVICE_TERMS_WORDS_EN: ServiceTermsWords = {
  from: 'from',
  minutes: 'min',
  hours: 'h',
};

/** "45 min", "1 h", "1 h 30 min". */
export function formatServiceDuration(
  minutes: number,
  words: ServiceTermsWords = SERVICE_TERMS_WORDS_EN,
): string {
  if (minutes < 60) return `${minutes} ${words.minutes}`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0
    ? `${hours} ${words.hours}`
    : `${hours} ${words.hours} ${rest} ${words.minutes}`;
}

/**
 * "30–60 min" (both within the hour), "1–2 h" (both whole hours), otherwise
 * each end in full: "45 min–1 h 30 min". One length is
 * {@link formatServiceDuration}.
 */
export function formatServiceDurationRange(
  min: number,
  max: number | null,
  words: ServiceTermsWords = SERVICE_TERMS_WORDS_EN,
): string {
  if (max === null || max === min) return formatServiceDuration(min, words);
  if (max <= 60) return `${min}–${max} ${words.minutes}`;
  if (min % 60 === 0 && max % 60 === 0) return `${min / 60}–${max / 60} ${words.hours}`;
  return `${formatServiceDuration(min, words)}–${formatServiceDuration(max, words)}`;
}

/** Money without `.00` on a whole amount ("₱250", "₱249.50"). */
function money(minor: number, currency: string, locale: string | undefined): string {
  const format = new Intl.NumberFormat(locale, { style: 'currency', currency });
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
  const scale = 10 ** digits;
  const whole = minor % scale === 0;
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    ...(whole ? { minimumFractionDigits: 0, maximumFractionDigits: 0 } : {}),
  }).format(minor / scale);
}

/**
 * The price half of the line: "₱500", "from ₱250", "₱300–₱800"; null when the
 * service has no price (on request). Also what a card shows for a service.
 */
export function formatServicePrice(
  terms: Pick<ProductServiceTerms, 'priceType' | 'priceMaxMinor'>,
  priceMinor: number | null,
  currency: string,
  locale?: string,
  words: ServiceTermsWords = SERVICE_TERMS_WORDS_EN,
): string | null {
  if (priceMinor === null) return null;
  const low = money(priceMinor, currency, locale);
  switch (terms.priceType) {
    case 'fixed':
      return low;
    case 'starts_at':
      return `${words.from} ${low}`;
    case 'range':
      return terms.priceMaxMinor === null || terms.priceMaxMinor === priceMinor
        ? low
        : `${low}–${money(terms.priceMaxMinor, currency, locale)}`;
  }
}

/**
 * The line under a service's title: "45 min · from ₱250", "1 h 30 min · ₱500",
 * "30–60 min · ₱300–₱800"; the duration alone when there is no price.
 */
export function formatServiceTerms(
  terms: ProductServiceTerms,
  priceMinor: number | null,
  currency: string,
  locale?: string,
  words: ServiceTermsWords = SERVICE_TERMS_WORDS_EN,
): string {
  const duration = formatServiceDurationRange(
    terms.durationMinutes,
    terms.durationMaxMinutes,
    words,
  );
  const price = formatServicePrice(terms, priceMinor, currency, locale, words);
  return price === null ? duration : `${duration} · ${price}`;
}
