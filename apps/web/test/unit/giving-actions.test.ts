/**
 * TASK-103c's Server Actions at their seams (`actions/giving.actions.ts`;
 * `RSVP-5`).
 *
 * - Each action calls exactly its route, and the three that move money carry
 *   the form's `Idempotency-Key`; without one nothing is sent.
 * - Joining after saving a card re-reads the card **from Stripe** first, then
 *   joins — in that order.
 * - A refusal keeps the API's reason (`dues_no_saved_method`,
 *   `fundraising_pledge_exists`) as `code`, which is what opens the card step
 *   and what the panel words.
 * - A typed gift becomes minor units in the campaign's currency through
 *   `parseGiftAmount` — no float, no extra decimals — and a box the parser
 *   refuses is a field error with nothing sent.
 * - Nothing is sent without the CSRF check.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const assertCsrf = vi.fn();
const revalidatePath = vi.fn();

vi.mock('next/cache', () => ({ revalidatePath: (path: string) => revalidatePath(path) }));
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
const { cancelDues, donate, payDues, pledge, subscribeDues, withdrawPledge } =
  await import('@/actions/giving.actions');
const { CsrfError } = await import('@/lib/server/csrf');

const GROUP = '7b1d7a64-6c5b-4b5e-9a39-2d5f7c0e1a01';
const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const DUES = 'c3b2a1f0-9e8d-4c7b-a6f5-0e1d2c3b4a59';
const PLEDGE = '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';
const KEY = 'b4f6a1c2-0d3e-4f5a-9b8c-7d6e5f4a3b2c';
const AT = '2026-01-15T10:00:00.000Z';

const MEMBER_DUES = {
  id: DUES,
  groupId: GROUP,
  status: 'trialing',
  interval: 'month',
  currency: 'CAD',
  feeExempt: false,
  currentPeriodStart: AT,
  currentPeriodEnd: AT,
  trialEndsAt: AT,
  nextChargeAt: AT,
  cancelAtPeriodEnd: false,
  openCharge: null,
  createdAt: AT,
};

const DONATION = {
  id: DUES,
  eventId: EVENT,
  status: 'pending',
  currency: 'CAD',
  amountMinor: 2_550,
  feeMinor: 102,
  totalMinor: 2_652,
  refundedMinor: 0,
  anonymous: true,
  pledgeId: null,
  paidAt: null,
  createdAt: AT,
};

function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  data.set('csrf', 'ok');
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

function refusal(reason: string): InstanceType<typeof ApiError> {
  return new ApiError(409, {
    code: 'conflict',
    message: `refused: ${reason}`,
    fieldErrors: [],
    details: { reason },
  });
}

beforeEach(() => {
  apiFetch.mockReset();
  assertCsrf.mockReset();
  revalidatePath.mockClear();
});

describe('subscribeDues', () => {
  it('posts to the group’s subscribe route with the form’s key and revalidates the pages', async () => {
    apiFetch.mockResolvedValueOnce({ dues: MEMBER_DUES, transactionId: null, clientSecret: null });
    const result = await subscribeDues(
      undefined,
      form({ groupId: GROUP, slug: 'hikers', idempotencyKey: KEY }),
    );
    expect(result).toMatchObject({ ok: true, data: { dues: { status: 'trialing' } } });
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      method: 'POST',
      path: `/groups/${GROUP}/dues/subscribe`,
      idempotencyKey: KEY,
      accessToken: 'token',
    });
    expect(revalidatePath).toHaveBeenCalledWith('/dues');
    expect(revalidatePath).toHaveBeenCalledWith('/groups/hikers');
  });

  it('after a card was saved, re-reads it from Stripe first and then joins', async () => {
    apiFetch.mockResolvedValueOnce({ items: [] });
    apiFetch.mockResolvedValueOnce({ dues: MEMBER_DUES, transactionId: null, clientSecret: null });
    await subscribeDues(
      undefined,
      form({ groupId: GROUP, slug: 'hikers', idempotencyKey: KEY, afterCard: '1' }),
    );
    expect(apiFetch.mock.calls.map(([request]) => (request as { path: string }).path)).toEqual([
      '/me/billing/payment-methods/sync',
      `/groups/${GROUP}/dues/subscribe`,
    ]);
  });

  it('keeps the API’s reason, which is what opens the card step', async () => {
    apiFetch.mockRejectedValueOnce(refusal('dues_no_saved_method'));
    const result = await subscribeDues(undefined, form({ groupId: GROUP, idempotencyKey: KEY }));
    expect(result).toMatchObject({ ok: false, code: 'dues_no_saved_method' });
  });

  it('sends nothing without a key, a group, or the CSRF check', async () => {
    expect(await subscribeDues(undefined, form({ groupId: GROUP }))).toMatchObject({ ok: false });
    expect(await subscribeDues(undefined, form({ idempotencyKey: KEY }))).toMatchObject({
      ok: false,
      code: 'not_found',
    });
    assertCsrf.mockRejectedValueOnce(new CsrfError('Reload the page.'));
    expect(
      await subscribeDues(undefined, form({ groupId: GROUP, idempotencyKey: KEY })),
    ).toMatchObject({ ok: false, code: 'forbidden' });
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('revalidates no page for a slug that is not one', async () => {
    apiFetch.mockResolvedValueOnce({ dues: MEMBER_DUES, transactionId: null, clientSecret: null });
    await subscribeDues(undefined, form({ groupId: GROUP, slug: '../admin', idempotencyKey: KEY }));
    expect(revalidatePath.mock.calls.map(([path]) => path)).toEqual(['/dues']);
  });
});

describe('a 5xx, which carries no reason (q680)', () => {
  it('words a deliberate 503 as "nothing was charged" and any other 5xx as "refresh"', async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(503, {
        code: 'internal_error',
        message: 'An unexpected error occurred.',
        fieldErrors: [],
      }),
    );
    expect(
      await subscribeDues(undefined, form({ groupId: GROUP, idempotencyKey: KEY })),
    ).toMatchObject({ ok: false, code: 'unavailable' });
    apiFetch.mockRejectedValueOnce(
      new ApiError(500, {
        code: 'internal_error',
        message: 'An unexpected error occurred.',
        fieldErrors: [],
      }),
    );
    expect(
      await donate(
        undefined,
        form({ eventId: EVENT, currency: 'CAD', amount: '5', idempotencyKey: KEY }),
      ),
    ).toMatchObject({ ok: false, code: 'server_error' });
  });
});

describe('payDues and cancelDues', () => {
  it('pays the open period on its own route, with the key', async () => {
    apiFetch.mockResolvedValueOnce({
      dues: { ...MEMBER_DUES, status: 'active' },
      transactionId: DUES,
      clientSecret: 'pi_secret',
    });
    const result = await payDues(undefined, form({ groupId: GROUP, idempotencyKey: KEY }));
    expect(result.ok).toBe(true);
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      method: 'POST',
      path: `/groups/${GROUP}/dues/pay`,
      idempotencyKey: KEY,
    });
  });

  it('cancels with a DELETE that carries no key — nothing is charged', async () => {
    apiFetch.mockResolvedValueOnce({ ...MEMBER_DUES, cancelAtPeriodEnd: true });
    const result = await cancelDues(undefined, form({ groupId: GROUP, slug: 'hikers' }));
    expect(result).toMatchObject({ ok: true, data: { cancelAtPeriodEnd: true } });
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      method: 'DELETE',
      path: `/groups/${GROUP}/dues`,
    });
    expect((apiFetch.mock.calls[0]?.[0] as { idempotencyKey?: string }).idempotencyKey).toBe(
      undefined,
    );
  });
});

describe('donate', () => {
  it('sends the typed gift as minor units, the anonymity and a kept pledge, with the key', async () => {
    apiFetch.mockResolvedValueOnce({
      donation: DONATION,
      transactionId: DUES,
      clientSecret: 'pi_secret',
    });
    const result = await donate(
      undefined,
      form({
        eventId: EVENT,
        currency: 'CAD',
        amount: '25.50',
        anonymous: 'on',
        pledgeId: PLEDGE,
        idempotencyKey: KEY,
      }),
    );
    expect(result).toMatchObject({ ok: true, data: { clientSecret: 'pi_secret' } });
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      method: 'POST',
      path: `/events/${EVENT}/fundraising/donations`,
      body: { amountMinor: 2_550, anonymous: true, pledgeId: PLEDGE },
      idempotencyKey: KEY,
    });
    expect(revalidatePath).toHaveBeenCalledWith(`/events/${EVENT}`);
    expect(revalidatePath).toHaveBeenCalledWith('/donations');
  });

  it('reads the box in the campaign’s own decimals', async () => {
    apiFetch.mockResolvedValue({ donation: DONATION, transactionId: null, clientSecret: 'x' });
    await donate(
      undefined,
      form({ eventId: EVENT, currency: 'JPY', amount: '1500', idempotencyKey: KEY }),
    );
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      body: { amountMinor: 1_500, anonymous: false },
    });
  });

  it('answers a field error on the box and sends nothing for an amount it would have to guess', async () => {
    for (const [amount, currency] of [
      ['', 'CAD'],
      ['1,250.00', 'CAD'],
      ['12.345', 'CAD'],
      ['1500.5', 'JPY'],
      ['25', 'NOT-A-CODE'],
    ] as const) {
      const result = await donate(
        undefined,
        form({ eventId: EVENT, currency, amount, idempotencyKey: KEY }),
      );
      expect(result).toMatchObject({ ok: false, code: 'validation_failed' });
      expect(result.ok ? [] : result.fieldErrors.map((error) => error.path)).toEqual(['amount']);
    }
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('sends nothing without a key', async () => {
    const result = await donate(undefined, form({ eventId: EVENT, currency: 'CAD', amount: '5' }));
    expect(result.ok).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('keeps the API’s reason for a closed campaign', async () => {
    apiFetch.mockRejectedValueOnce(refusal('fundraising_campaign_closed'));
    const result = await donate(
      undefined,
      form({ eventId: EVENT, currency: 'CAD', amount: '5', idempotencyKey: KEY }),
    );
    expect(result).toMatchObject({ ok: false, code: 'fundraising_campaign_closed' });
  });
});

describe('pledge and withdrawPledge', () => {
  it('pledges with no key and no card', async () => {
    apiFetch.mockResolvedValueOnce({
      id: PLEDGE,
      eventId: EVENT,
      status: 'open',
      currency: 'CAD',
      amountMinor: 4_000,
      anonymous: false,
      fulfilledDonationId: null,
      createdAt: AT,
    });
    const result = await pledge(undefined, form({ eventId: EVENT, currency: 'CAD', amount: '40' }));
    expect(result).toMatchObject({ ok: true, data: { status: 'open' } });
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      method: 'POST',
      path: `/events/${EVENT}/fundraising/pledge`,
      body: { amountMinor: 4_000, anonymous: false },
    });
  });

  it('keeps the reason a second pledge is refused', async () => {
    apiFetch.mockRejectedValueOnce(refusal('fundraising_pledge_exists'));
    const result = await pledge(undefined, form({ eventId: EVENT, currency: 'CAD', amount: '40' }));
    expect(result).toMatchObject({ ok: false, code: 'fundraising_pledge_exists' });
  });

  it('withdraws with a DELETE', async () => {
    apiFetch.mockResolvedValueOnce(undefined);
    const result = await withdrawPledge(undefined, form({ eventId: EVENT }));
    expect(result).toEqual({ ok: true, data: null });
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      method: 'DELETE',
      path: `/events/${EVENT}/fundraising/pledge`,
    });
  });
});
