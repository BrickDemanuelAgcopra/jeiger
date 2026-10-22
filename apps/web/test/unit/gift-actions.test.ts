/**
 * P76's gift Server Actions at their seams (`actions/gift.actions.ts`).
 *
 * - A gift is sent with exactly the contracts body for each recipient kind,
 *   and the form's `Idempotency-Key` reaches the API; a field from another kind
 *   never does.
 * - A refusal keeps the API's reason (`business_not_payable`, `plan`) as
 *   `code`, so the checkout words it.
 * - "Show code" posts to the gift's own route; a cancel redirects to the list.
 * - Nothing is sent without the CSRF check or a key.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const assertCsrf = vi.fn();

const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});
vi.mock('next/navigation', () => ({ redirect: (to: string) => redirect(to) }));
vi.mock('@/lib/server/session', () => ({ accessToken: async () => 'token' }));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/lib/server/csrf', async () => {
  class CsrfError extends Error {}
  return {
    CSRF_FIELD: 'csrf',
    CsrfError,
    assertSameOrigin: async () => undefined,
    assertCsrf: (...args: unknown[]) => assertCsrf(...args),
  };
});
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ApiError: actual.ApiError, apiFetch: (...args: unknown[]) => apiFetch(...args) };
});

const { ApiError } = await import('@/lib/server/api-client');
const { cancelGift, revealGiftCode, sendGift } = await import('@/actions/gift.actions');
const { CsrfError } = await import('@/lib/server/csrf');

const PRODUCT = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const GIFT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const LIST = '7a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';
const ITEM = '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';
const KEY = 'b4f6a1c2-0d3e-4f5a-9b8c-7d6e5f4a3b2c';

const QUOTE = {
  productId: PRODUCT,
  productName: 'Cake',
  businessId: LIST,
  businessName: 'Bakery',
  currency: 'GBP',
  price: 2500,
  giftFee: 150,
  total: 2650,
  expiresInDays: 90,
};

function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  data.set('csrf', 'ok');
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

beforeEach(() => {
  apiFetch.mockReset();
  assertCsrf.mockReset();
  redirect.mockClear();
});

describe('sendGift', () => {
  it('posts an email recipient with the form’s idempotency key and returns the client secret', async () => {
    apiFetch.mockResolvedValueOnce({
      giftId: GIFT,
      transactionId: LIST,
      status: 'pending',
      clientSecret: 'pi_1_secret_x',
      quote: QUOTE,
    });
    const result = await sendGift(
      undefined,
      form({
        productId: PRODUCT,
        recipientKind: 'email',
        email: 'fran@example.com',
        // A phone typed and then switched away from is not sent.
        phone: '+447700900123',
        idempotencyKey: KEY,
      }),
    );
    expect(result).toMatchObject({ ok: true, data: { clientSecret: 'pi_1_secret_x' } });
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: '/gifts',
        idempotencyKey: KEY,
        body: { productId: PRODUCT, recipient: { kind: 'email', email: 'fran@example.com' } },
      }),
    );
  });

  it('addresses a wishlist gift by the list and the item', async () => {
    apiFetch.mockResolvedValueOnce({
      giftId: GIFT,
      transactionId: LIST,
      status: 'succeeded',
      clientSecret: null,
      quote: QUOTE,
    });
    await sendGift(
      undefined,
      form({
        productId: PRODUCT,
        recipientKind: 'wishlist',
        collectionId: LIST,
        itemId: ITEM,
        idempotencyKey: KEY,
      }),
    );
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      body: { recipient: { kind: 'wishlist', collectionId: LIST, itemId: ITEM } },
    });
  });

  it('keeps the API’s reason as the code', async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(409, {
        code: 'conflict',
        message: 'This business is not set up to receive gifts yet.',
        fieldErrors: [],
        details: { reason: 'business_not_payable' },
      }),
    );
    const result = await sendGift(
      undefined,
      form({
        productId: PRODUCT,
        recipientKind: 'phone',
        phone: '+447700900123',
        idempotencyKey: KEY,
      }),
    );
    expect(result).toMatchObject({ ok: false, code: 'business_not_payable' });
  });

  it('words the API’s deliberate 503 as payments_unavailable, not an unexpected error (TASK-146)', async () => {
    // What `AllExceptionsFilter` sends for a 5xx: no reason, an opaque message (q680).
    apiFetch.mockRejectedValueOnce(
      new ApiError(503, {
        code: 'service_unavailable',
        message: 'An unexpected error occurred.',
        fieldErrors: [],
      }),
    );
    const result = await sendGift(
      undefined,
      form({ productId: PRODUCT, recipientKind: 'email', email: 'a@b.test', idempotencyKey: KEY }),
    );
    expect(result).toMatchObject({ ok: false, code: 'payments_unavailable' });
    expect(result.ok ? '' : result.message).not.toMatch(/unexpected/u);
  });

  it('refuses a bad recipient or a missing key before calling the API', async () => {
    const badEmail = await sendGift(
      undefined,
      form({ productId: PRODUCT, recipientKind: 'email', email: 'nope', idempotencyKey: KEY }),
    );
    expect(badEmail).toMatchObject({ ok: false, code: 'validation_failed' });
    const noKey = await sendGift(
      undefined,
      form({ productId: PRODUCT, recipientKind: 'email', email: 'fran@example.com' }),
    );
    expect(noKey.ok).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('sends nothing without the CSRF check', async () => {
    assertCsrf.mockRejectedValueOnce(new CsrfError('forged'));
    const result = await sendGift(
      undefined,
      form({ productId: PRODUCT, recipientKind: 'email', email: 'a@b.co', idempotencyKey: KEY }),
    );
    expect(result).toMatchObject({ ok: false, code: 'forbidden' });
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('revealGiftCode and cancelGift', () => {
  it('asks the gift’s own route for a fresh code', async () => {
    apiFetch.mockResolvedValueOnce({
      giftId: GIFT,
      code: 'K7Q2-9MZX-4TRB',
      expiresAt: '2026-12-18T10:00:00.000Z',
    });
    const result = await revealGiftCode(undefined, form({ giftId: GIFT }));
    expect(result).toMatchObject({ ok: true, data: { code: 'K7Q2-9MZX-4TRB' } });
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'POST', path: `/me/gifts/${GIFT}/code` }),
    );
  });

  it('refuses an id that is not a gift id', async () => {
    const result = await revealGiftCode(undefined, form({ giftId: '../admin' }));
    expect(result.ok).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('cancels, then redirects to the list with the outcome', async () => {
    apiFetch.mockResolvedValueOnce({ id: GIFT, status: 'refunded' });
    await expect(cancelGift(undefined, form({ giftId: GIFT }))).rejects.toThrow(
      'NEXT_REDIRECT /gifts/sent?cancelled=1',
    );
  });

  it('answers a refused cancel without redirecting', async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(409, {
        code: 'conflict',
        message: 'A gift that is redeemed cannot be cancelled.',
        fieldErrors: [],
        details: { reason: 'not_cancellable' },
      }),
    );
    const result = await cancelGift(undefined, form({ giftId: GIFT }));
    expect(result).toMatchObject({ ok: false, code: 'not_cancellable' });
    expect(redirect).not.toHaveBeenCalled();
  });
});
