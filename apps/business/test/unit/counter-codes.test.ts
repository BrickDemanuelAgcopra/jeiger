/**
 * The till's sponsored-offer code (q987 · TASK-101p).
 *
 * - The action asks `permission.gift.redeem` **at the listing in the form**
 *   before anything leaves, and sends the code as typed (the API reads dashes,
 *   spaces and lower case).
 * - A refusal keeps its reason for `AdsRefusal`, and `unknown_code` has a
 *   sentence in both languages; the attribution report labels the new figure.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const authorise = vi.fn();

vi.mock('server-only', () => ({}));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/actions/guard', () => ({
  authorise: (...args: unknown[]) => authorise(...args),
}));
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ApiError: actual.ApiError, apiFetch: (...args: unknown[]) => apiFetch(...args) };
});

const { ApiError } = await import('@/lib/server/api-client');
const { redeemCounterCodeAction } = await import('@/actions/counter-code.actions');
const { adRefusalKey } = await import('@/lib/ads-view');

const LISTING = '44444444-2222-4333-8444-666666666666';

function form(code: string): FormData {
  const data = new FormData();
  data.set('businessId', LISTING);
  data.set('code', code);
  return data;
}

beforeEach(() => {
  apiFetch.mockReset();
  authorise.mockReset();
  authorise.mockResolvedValue({ ok: true, auth: { token: 'token', membership: {} } });
});

describe('redeemCounterCodeAction', () => {
  it('asks for the till permission at the listing, then redeems the code as typed', async () => {
    apiFetch.mockResolvedValue({ status: 'attributed' });
    const result = await redeemCounterCodeAction(undefined, form(' abcd-2345 '));
    expect(result).toEqual({ ok: true, data: { status: 'attributed' } });
    expect(authorise).toHaveBeenCalledWith(expect.any(FormData), LISTING, 'permission.gift.redeem');
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/businesses/${LISTING}/ads/counter-codes/redeem`,
        body: { code: 'abcd-2345' },
        accessToken: 'token',
      }),
    );
  });

  it('sends nothing when the guard refuses, or the box is empty', async () => {
    authorise.mockResolvedValueOnce({
      ok: false,
      message: 'You do not hold permission.gift.redeem.',
      fieldErrors: [],
      code: 'forbidden',
    });
    expect(await redeemCounterCodeAction(undefined, form('ABCD2345'))).toMatchObject({
      ok: false,
      code: 'forbidden',
    });
    expect(await redeemCounterCodeAction(undefined, form('   '))).toMatchObject({ ok: false });
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('keeps the refusal’s reason, which the console words in both languages', async () => {
    apiFetch.mockRejectedValue(
      new ApiError(422, {
        code: 'unprocessable_entity',
        message: 'No sponsored offer at this location has that code.',
        fieldErrors: [],
        details: { reason: 'unknown_code' },
      } as never),
    );
    const result = await redeemCounterCodeAction(undefined, form('ABCD2345'));
    expect(result).toMatchObject({ ok: false, code: 'unknown_code' });

    const key = adRefusalKey('unknown_code');
    expect(key).toBe('ads.refusals.unknown_code');
    for (const locale of ['en', 'es']) {
      const messages = JSON.parse(
        readFileSync(resolve(import.meta.dirname, `../../messages/${locale}.json`), 'utf8'),
      ) as {
        ads: { refusals: Record<string, string> };
        gifts: { counter: Record<string, string> };
        organizations: { ads: { attribution: Record<string, string> } };
      };
      expect(messages.ads.refusals['unknown_code']).toBeTruthy();
      expect(Object.keys(messages.gifts.counter).sort()).toEqual(
        ['attributed', 'codeHint', 'codeLabel', 'duplicate', 'hint', 'redeem', 'title'].sort(),
      );
      expect(messages.organizations.ads.attribution['counterRedemptions']).toBeTruthy();
    }
  });
});
