/**
 * Services — `validateServiceTerms` and `formatServiceTerms` (TASK-296 ·
 * `BIZ-12` E, PDD §8.15 E): a duration (or a range), and a price that is
 * fixed, starts at, or a range up to a maximum at or above the price.
 */

import { describe, expect, it } from 'vitest';

import {
  formatServiceDuration,
  formatServiceDurationRange,
  formatServicePrice,
  formatServiceTerms,
  ProductServiceTermsSchema,
  ProductWriteSchema,
  SERVICE_TERMS_INVALID,
  stockVocabularyFor,
  validateServiceTerms,
  type ProductServiceTerms,
} from '../src/index.js';

const terms = (overrides: Partial<ProductServiceTerms> = {}): ProductServiceTerms => ({
  durationMinutes: 45,
  durationMaxMinutes: null,
  priceType: 'fixed',
  priceMaxMinor: null,
  ...overrides,
});

describe('validateServiceTerms', () => {
  it('accepts a fixed-price haircut and a "starts at" one', () => {
    expect(validateServiceTerms(terms(), 50_000)).toEqual([]);
    expect(validateServiceTerms(terms({ priceType: 'starts_at' }), 25_000)).toEqual([]);
  });

  it('accepts a fixed service with no price (on request)', () => {
    expect(validateServiceTerms(terms(), null)).toEqual([]);
  });

  it('accepts a range whose maximum is at or above the price', () => {
    const range = terms({ priceType: 'range', priceMaxMinor: 80_000 });
    expect(validateServiceTerms(range, 30_000)).toEqual([]);
    expect(validateServiceTerms(range, 80_000)).toEqual([]);
  });

  it('refuses a range whose maximum is below the price, at serviceTerms.priceMaxMinor', () => {
    const problems = validateServiceTerms(
      terms({ priceType: 'range', priceMaxMinor: 20_000 }),
      30_000,
    );
    expect(problems).toEqual([
      expect.objectContaining({ path: 'serviceTerms.priceMaxMinor', code: SERVICE_TERMS_INVALID }),
    ]);
  });

  it('refuses a range with no maximum, and a maximum on any other price type', () => {
    expect(validateServiceTerms(terms({ priceType: 'range' }), 30_000)).toEqual([
      expect.objectContaining({ path: 'serviceTerms.priceMaxMinor' }),
    ]);
    expect(validateServiceTerms(terms({ priceMaxMinor: 90_000 }), 30_000)).toEqual([
      expect.objectContaining({ path: 'serviceTerms.priceMaxMinor' }),
    ]);
  });

  it('refuses "starts at" and a range with no price to start from', () => {
    expect(validateServiceTerms(terms({ priceType: 'starts_at' }), null)).toEqual([
      expect.objectContaining({ path: 'priceMinor', code: SERVICE_TERMS_INVALID }),
    ]);
    expect(
      validateServiceTerms(terms({ priceType: 'range', priceMaxMinor: 80_000 }), null),
    ).toEqual([expect.objectContaining({ path: 'priceMinor' })]);
  });

  it('keeps the duration between 5 minutes and a day, the longer end not below the shorter', () => {
    expect(validateServiceTerms(terms({ durationMinutes: 4 }), 100)).toEqual([
      expect.objectContaining({ path: 'serviceTerms.durationMinutes' }),
    ]);
    expect(validateServiceTerms(terms({ durationMinutes: 1441 }), 100)).toEqual([
      expect.objectContaining({ path: 'serviceTerms.durationMinutes' }),
    ]);
    expect(validateServiceTerms(terms({ durationMinutes: 5 }), 100)).toEqual([]);
    expect(validateServiceTerms(terms({ durationMinutes: 1440 }), 100)).toEqual([]);
    expect(
      validateServiceTerms(terms({ durationMinutes: 60, durationMaxMinutes: 30 }), 100),
    ).toEqual([expect.objectContaining({ path: 'serviceTerms.durationMaxMinutes' })]);
    expect(
      validateServiceTerms(terms({ durationMinutes: 30, durationMaxMinutes: 30 }), 100),
    ).toEqual([]);
  });

  it('refuses a fractional duration, an unknown price type and an extra key', () => {
    expect(validateServiceTerms(terms({ durationMinutes: 30.5 }), 100)).not.toEqual([]);
    expect(validateServiceTerms({ ...terms(), priceType: 'hourly' }, 100)).not.toEqual([]);
    expect(validateServiceTerms({ ...terms(), stock: 3 }, 100)).not.toEqual([]);
  });
});

describe('formatServiceDuration', () => {
  it('writes minutes under the hour and hours with their rest above it', () => {
    expect(formatServiceDuration(45)).toBe('45 min');
    expect(formatServiceDuration(60)).toBe('1 h');
    expect(formatServiceDuration(90)).toBe('1 h 30 min');
    expect(formatServiceDuration(1440)).toBe('24 h');
  });

  it('writes a range compactly within the hour and in whole hours', () => {
    expect(formatServiceDurationRange(30, 60)).toBe('30–60 min');
    expect(formatServiceDurationRange(60, 120)).toBe('1–2 h');
    expect(formatServiceDurationRange(45, 90)).toBe('45 min–1 h 30 min');
    expect(formatServiceDurationRange(45, null)).toBe('45 min');
    expect(formatServiceDurationRange(45, 45)).toBe('45 min');
  });

  it('takes the surface’s words', () => {
    expect(formatServiceDuration(90, { from: 'desde', minutes: 'min', hours: 'h' })).toBe(
      '1 h 30 min',
    );
  });
});

describe('formatServiceTerms', () => {
  // `en-US` writes PHP as "₱" (CLDR); the assertion is the shape, not a locale's spacing.
  const locale = 'en-US';

  it('a haircut from ₱250: "45 min · from ₱250"', () => {
    expect(formatServiceTerms(terms({ priceType: 'starts_at' }), 25_000, 'PHP', locale)).toBe(
      '45 min · from ₱250',
    );
  });

  it('a fixed price over an hour: "1 h 30 min · ₱500"', () => {
    expect(formatServiceTerms(terms({ durationMinutes: 90 }), 50_000, 'PHP', locale)).toBe(
      '1 h 30 min · ₱500',
    );
  });

  it('a duration range and a price range: "30–60 min · ₱300–₱800"', () => {
    expect(
      formatServiceTerms(
        terms({
          durationMinutes: 30,
          durationMaxMinutes: 60,
          priceType: 'range',
          priceMaxMinor: 80_000,
        }),
        30_000,
        'PHP',
        locale,
      ),
    ).toBe('30–60 min · ₱300–₱800');
  });

  it('keeps the decimals of an amount that is not whole', () => {
    expect(formatServiceTerms(terms(), 24_950, 'PHP', locale)).toBe('45 min · ₱249.50');
  });

  it('is the duration alone when the service has no price', () => {
    expect(formatServiceTerms(terms(), null, 'PHP', locale)).toBe('45 min');
    expect(formatServicePrice(terms(), null, 'PHP', locale)).toBeNull();
  });

  it('writes "from" in the surface’s words', () => {
    expect(
      formatServicePrice(terms({ priceType: 'starts_at' }), 25_000, 'PHP', locale, {
        from: 'desde',
        minutes: 'min',
        hours: 'h',
      }),
    ).toBe('desde ₱250');
  });
});

describe('the write schema and the stock words', () => {
  it('takes serviceTerms on a product write, and null to remove them', () => {
    expect(ProductWriteSchema.safeParse({ serviceTerms: terms() }).success).toBe(true);
    expect(ProductWriteSchema.safeParse({ serviceTerms: null }).success).toBe(true);
    expect(ProductServiceTermsSchema.safeParse({ durationMinutes: 45 }).success).toBe(false);
  });

  it('gives a service the booking words whatever its root, and goods the root’s (q1491)', () => {
    expect(stockVocabularyFor('beauty-spas', 'service')).toBe('booking');
    expect(stockVocabularyFor(null, 'service')).toBe('booking');
    expect(stockVocabularyFor('beauty-spas', 'goods')).toBe('goods');
    expect(stockVocabularyFor('sports-recreation', 'goods')).toBe('booking');
    expect(stockVocabularyFor('sports-recreation', null)).toBe('booking');
    expect(stockVocabularyFor('food', undefined)).toBe('goods');
  });
});
