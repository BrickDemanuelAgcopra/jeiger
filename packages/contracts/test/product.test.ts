/**
 * The product vocabulary, the money rule and the URL-moderation engine
 * (`BIZ-3`, `HOME-3`, feature map §6, §7).
 *
 * What each block pins, and why it is here rather than in `apps/api`:
 *
 * - **Price** — TASK-020's first acceptance criterion, "minor-unit price
 *   validation (no floats)". It is a *schema* property, so it is asserted where
 *   the schema is: `19.99` has to be a refusal rather than a row quietly
 *   rounded to 20, and that must hold for every surface that validates before
 *   sending, not only for the API.
 * - **Actions** — that `rate` and its number are inseparable in both
 *   directions. A rating attached to a `like` is a client bug that would put an
 *   uninterpretable number in an append-only log.
 * - **URL moderation** — feature map §6's Super Admin column. The rule is pure
 *   so the admin console previewing a block-list and the API refusing a write
 *   apply the identical one; these are the cases where a regular expression
 *   over the string would disagree with a browser.
 * - **Stat columns** — that the closed action vocabulary and the counter row
 *   cannot drift, because the column list is interpolated into SQL.
 */

import { describe, expect, it } from 'vitest';

import {
  isProductActionType,
  isProductUrlAllowed,
  PRODUCT_ACTION_TYPES,
  PRODUCT_REVERSAL_LOG_TYPES,
  PRODUCT_STAT_FIELDS,
  PRODUCT_STATUSES,
  PRODUCT_VIEWER_STATE_MAX_IDS,
  ProductActionSchema,
  ProductRatingWriteSchema,
  ProductSearchQuerySchema,
  ProductViewerStatePageSchema,
  ProductStatsSchema,
  ProductUrlPolicySchema,
  ProductWriteSchema,
  productActionRequiresRating,
  PUBLIC_PRODUCT_STATUSES,
  type ProductUrlPolicy,
} from '../src/product.js';
import { RATING_CEILING, RATING_FLOOR } from '../src/reviews.js';

describe('price is integer minor units', () => {
  it('refuses a float, rather than rounding it', () => {
    const result = ProductWriteSchema.safeParse({ priceMinor: 19.99, currency: 'USD' });

    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['priceMinor']);
  });

  it('refuses a negative price', () => {
    expect(ProductWriteSchema.safeParse({ priceMinor: -1 }).success).toBe(false);
  });

  it('accepts an integer, including free', () => {
    expect(ProductWriteSchema.parse({ priceMinor: 1999 }).priceMinor).toBe(1999);
    expect(ProductWriteSchema.parse({ priceMinor: 0 }).priceMinor).toBe(0);
  });

  it('accepts a whole yen price, which has no minor unit at all', () => {
    expect(ProductWriteSchema.parse({ priceMinor: 3_500, currency: 'JPY' }).priceMinor).toBe(3_500);
  });

  it('refuses a currency that is not three upper-case letters', () => {
    expect(ProductWriteSchema.safeParse({ currency: 'dollars' }).success).toBe(false);
  });

  it('refuses an unknown field, so a client cannot set `featured` in a PATCH', () => {
    expect(ProductWriteSchema.safeParse({ name: 'Mug', featured: true }).success).toBe(false);
    expect(ProductWriteSchema.safeParse({ name: 'Mug', status: 'active' }).success).toBe(false);
  });
});

describe('card actions', () => {
  it('requires a rating on `rate` and forbids one everywhere else', () => {
    expect(ProductActionSchema.safeParse({ type: 'rate' }).success).toBe(false);
    expect(ProductActionSchema.safeParse({ type: 'rate', rating: 4 }).success).toBe(true);
    expect(ProductActionSchema.safeParse({ type: 'like', rating: 4 }).success).toBe(false);
    expect(ProductActionSchema.safeParse({ type: 'like' }).success).toBe(true);
  });

  it('bounds a rating only by what no configured scale can leave (q1292)', () => {
    // The scale is `review.rating_scale_max`, checked by the API; the schema
    // keeps whole stars from `RATING_FLOOR` to `RATING_CEILING`.
    for (const rating of [RATING_FLOOR - 1, RATING_CEILING + 1, 4.5]) {
      expect(ProductActionSchema.safeParse({ type: 'rate', rating }).success).toBe(false);
    }
    for (const rating of [RATING_FLOOR, 6, RATING_CEILING]) {
      expect(ProductActionSchema.safeParse({ type: 'rate', rating }).success).toBe(true);
    }
  });

  it('takes a rating write and refuses anything else in it', () => {
    expect(ProductRatingWriteSchema.safeParse({ rating: 4 }).success).toBe(true);
    expect(ProductRatingWriteSchema.safeParse({ rating: 4, type: 'rate' }).success).toBe(false);
    expect(ProductRatingWriteSchema.safeParse({ rating: 0 }).success).toBe(false);
  });

  it('caps a viewer-state page at one feed page', () => {
    const row = {
      productId: '6ec0bd7f-11c0-43da-975e-2a8ad9ebae0b',
      liked: true,
      wished: false,
      myRating: null,
    };
    const page = (n: number) => ({
      items: Array.from({ length: n }, () => row),
      ratingScaleMax: 5,
    });
    expect(ProductViewerStatePageSchema.safeParse(page(PRODUCT_VIEWER_STATE_MAX_IDS)).success).toBe(
      true,
    );
    expect(
      ProductViewerStatePageSchema.safeParse(page(PRODUCT_VIEWER_STATE_MAX_IDS + 1)).success,
    ).toBe(false);
  });

  it('keeps the reversal log types out of the action vocabulary', () => {
    for (const type of Object.values(PRODUCT_REVERSAL_LOG_TYPES)) {
      expect(isProductActionType(type)).toBe(false);
    }
  });

  it('names `rate` as the only action carrying a number', () => {
    expect(PRODUCT_ACTION_TYPES.filter(productActionRequiresRating)).toEqual(['rate']);
  });

  it('gives every action type a counter, and no counter two actions', () => {
    const columns = PRODUCT_ACTION_TYPES.map((type) => PRODUCT_STAT_FIELDS[type]);

    expect(columns).toHaveLength(PRODUCT_ACTION_TYPES.length);
    expect(new Set(columns).size).toBe(columns.length);
    // Every one is a real field of the row the aggregate job writes.
    const stats = ProductStatsSchema.keyof().options;
    for (const column of columns) expect(stats).toContain(column);
  });
});

describe('URL moderation', () => {
  const policy: ProductUrlPolicy = ProductUrlPolicySchema.parse({
    allowedSchemes: ['https'],
    blockedHosts: ['example.test'],
  });

  it('ships https-only with an empty block-list', () => {
    const shipped = ProductUrlPolicySchema.parse({ allowedSchemes: ['https'], blockedHosts: [] });

    expect(shipped.allowedSchemes).toEqual(['https']);
    expect(shipped.blockedHosts).toEqual([]);
    expect(isProductUrlAllowed('https://anything.test/mug', shipped)).toBe(true);
  });

  it('refuses a scheme outside the allow-list', () => {
    expect(isProductUrlAllowed('http://good.test/mug', policy)).toBe(false);
    expect(isProductUrlAllowed('javascript:alert(1)', policy)).toBe(false);
    expect(isProductUrlAllowed('data:text/html,<b>', policy)).toBe(false);
    expect(isProductUrlAllowed('https://good.test/mug', policy)).toBe(true);
  });

  it('blocks a host and every subdomain of it, and nothing that merely ends the same way', () => {
    expect(isProductUrlAllowed('https://example.test/mug', policy)).toBe(false);
    expect(isProductUrlAllowed('https://shop.example.test/mug', policy)).toBe(false);
    // A label boundary, not a suffix match: this is a different registrable name.
    expect(isProductUrlAllowed('https://notexample.test/mug', policy)).toBe(true);
  });

  it('compares the host a browser would visit, not the string before the @', () => {
    // The userinfo trick: a suffix match over the raw string reads `good.test`
    // as the host, while every browser navigates to `example.test`.
    expect(isProductUrlAllowed('https://good.test@example.test/mug', policy)).toBe(false);
  });

  it('is case- and trailing-dot-insensitive on the host', () => {
    expect(isProductUrlAllowed('https://EXAMPLE.test./mug', policy)).toBe(false);
  });

  it('refuses anything it cannot parse, because "I could not tell" has to mean no', () => {
    for (const url of ['', 'not a url', 'https://', '//example.test/mug']) {
      expect(isProductUrlAllowed(url, policy)).toBe(false);
    }
  });
});

describe('vocabularies', () => {
  it('reaches the public at `active` and nowhere else', () => {
    expect(PUBLIC_PRODUCT_STATUSES).toEqual(['active']);
    for (const status of PRODUCT_STATUSES) {
      if (status !== 'active') expect(PUBLIC_PRODUCT_STATUSES).not.toContain(status);
    }
  });

  it('bounds a Theme search, so a caller cannot ask for the whole catalogue', () => {
    expect(ProductSearchQuerySchema.safeParse({ limit: 1_000 }).success).toBe(false);
    expect(ProductSearchQuerySchema.parse({ q: 'mug', limit: 24 }).limit).toBe(24);
  });
});
