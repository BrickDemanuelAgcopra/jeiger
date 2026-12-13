/**
 * TASK-181 · the event page reads its Theme from `GET /products/:id`, which now
 * carries the people counts and, signed in, the viewer's own state (q1292).
 *
 * `ThemeProductSchema` is strict, and a strict parse of a read that gained
 * fields is the drift this repository keeps finding: PR #151's first run lost
 * the Theme on every event page (`date-journey`, `events` — "Cedar hand plane"
 * not found) because the extra fields failed the parse and `themeProduct()`
 * answered `null`. The view's fields are named; anything else is still refused.
 */

import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const { ThemeProductSchema } = await import('@/lib/server/events');

const PRODUCT = {
  id: '6ec0bd7f-11c0-43da-975e-2a8ad9ebae0b',
  businessId: '1b4e28ba-2fa1-41d2-883f-0016d3cca427',
  slug: 'cedar-hand-plane',
  name: 'Cedar hand plane',
  description: null,
  priceMinor: 4500,
  currency: 'USD',
  categoryId: null,
  tags: [],
  images: [],
  stockStatus: 'in_stock',
  url: null,
  featured: false,
  status: 'active',
  moderationNote: null,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
};

describe('a Theme read of the product view (q1292)', () => {
  it('takes a visitor’s read, with the people counts', () => {
    const parsed = ThemeProductSchema.safeParse({
      ...PRODUCT,
      likeCount: 3,
      wishlistCount: 1,
      ratingScaleMax: 5,
    });
    expect(parsed.success).toBe(true);
  });

  it('takes a signed-in read, with the viewer’s own state', () => {
    const parsed = ThemeProductSchema.safeParse({
      ...PRODUCT,
      likeCount: 3,
      wishlistCount: 1,
      ratingScaleMax: 5,
      liked: true,
      wished: false,
      myRating: null,
    });
    expect(parsed.success).toBe(true);
  });

  it('still takes a read from an API before the view fields', () => {
    expect(ThemeProductSchema.safeParse(PRODUCT).success).toBe(true);
  });

  it('takes a read with a product type and its specifications (TASK-292)', () => {
    const parsed = ThemeProductSchema.safeParse({
      ...PRODUCT,
      productTypeId: '0f7d1c8e-4b8a-4c51-9a55-0d7f6f3c1a22',
      specs: [
        {
          key: 'net_weight',
          label: 'Net weight',
          input: 'quantity',
          value: { amount: 155, unit: 'g' },
          valueLabels: [],
        },
      ],
    });
    expect(parsed.success).toBe(true);
  });

  it('takes a read with the unit price inputs, and refuses two families (TASK-293)', () => {
    const sardines = { measure: { value: 155, unit: 'g' }, base: { value: 100, unit: 'g' } };
    expect(ThemeProductSchema.safeParse({ ...PRODUCT, unitPricing: sardines }).success).toBe(true);
    expect(ThemeProductSchema.safeParse({ ...PRODUCT, unitPricing: null }).success).toBe(true);
    expect(
      ThemeProductSchema.safeParse({
        ...PRODUCT,
        unitPricing: { ...sardines, base: { value: 100, unit: 'ml' } },
      }).success,
    ).toBe(false);
  });

  it('takes a read with its permits, and refuses a proof riding on one (TASK-295)', () => {
    const permit = {
      kind: 'fda_cpr',
      label: 'FDA CPR',
      number: 'FR-123456',
      issuer: 'Food and Drug Administration',
    };
    expect(ThemeProductSchema.safeParse({ ...PRODUCT, permits: [permit] }).success).toBe(true);
    expect(
      ThemeProductSchema.safeParse({ ...PRODUCT, permits: [{ ...permit, proofMediaIds: [] }] })
        .success,
    ).toBe(false);
  });

  it('takes a service’s terms and its Book, and refuses a range with no maximum (TASK-296)', () => {
    const haircut = {
      durationMinutes: 45,
      durationMaxMinutes: null,
      priceType: 'starts_at',
      priceMaxMinor: null,
    };
    const booking = { takesAppointments: true, businessSlug: 'joes-barbers' };
    expect(
      ThemeProductSchema.safeParse({ ...PRODUCT, serviceTerms: haircut, booking }).success,
    ).toBe(true);
    expect(ThemeProductSchema.safeParse({ ...PRODUCT, serviceTerms: null }).success).toBe(true);
    expect(
      ThemeProductSchema.safeParse({ ...PRODUCT, serviceTerms: { ...haircut, priceType: 'range' } })
        .success,
    ).toBe(false);
    expect(
      ThemeProductSchema.safeParse({ ...PRODUCT, booking: { ...booking, url: 'x' } }).success,
    ).toBe(false);
  });

  it('still refuses a field nobody named', () => {
    expect(ThemeProductSchema.safeParse({ ...PRODUCT, surprise: 1 }).success).toBe(false);
  });
});
