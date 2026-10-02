/**
 * P102c · the RPS economy's Server Actions at their seams
 * (`actions/virtual-goods.actions.ts`) and the pages' pure vocabulary.
 *
 * - Every write sends exactly the contracts body, with the form's
 *   idempotency key on the spends, and lands on its page with a closed-list
 *   outcome.
 * - A refusal keeps the API's reason as `code` and is worded by it — never by
 *   the API's sentence when this app has its own — and a 5xx is "nothing was
 *   spent".
 * - There is no coin recipient: a gift posts an item and a person, and
 *   nothing else reaches the API.
 * - Nothing is sent without the CSRF check, and a malformed key or id is
 *   refused before the API is asked.
 * - Every catalogue value the screens word has copy in both languages.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  COIN_LEDGER_REASONS,
  VIRTUAL_GOOD_KINDS,
  VIRTUAL_GOOD_RARITIES,
  VIRTUAL_GOODS_REFUSALS,
} from '@jeiger/contracts';

import en from '../../messages/en.json';
import es from '../../messages/es.json';

const apiFetch = vi.fn();
const assertCsrf = vi.fn();
const revalidatePath = vi.fn();

vi.mock('next/cache', () => ({ revalidatePath: (path: string) => revalidatePath(path) }));
const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});
vi.mock('next/navigation', () => ({ redirect: (to: string) => redirect(to) }));
vi.mock('next-intl/server', () => ({
  getTranslations: async (namespace: string) => (key: string) => `${namespace}.${key}`,
}));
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
const { buyCoinPack, buyItem, equipItem, giftItem } =
  await import('@/actions/virtual-goods.actions');
const {
  COINS_OUTCOMES,
  economyRefusalOf,
  giftPath,
  INVENTORY_OUTCOMES,
  ledgerCursorOf,
  outcomeOf,
  SHOP_OUTCOMES,
} = await import('@/lib/virtual-goods-view');

const ITEM = '0f8fad5b-d9cb-469f-a165-70867728950e';
const FRIEND = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const KEY = 'b1f7a1d2-7c4e-4a8b-9d3f-2e6c5a4b3c21';
const TX = '7a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';

function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  data.set('csrf', 'ok');
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

const acquisition = (ownerId = 'me') => ({
  itemId: ITEM,
  ownerId: ownerId === 'me' ? TX : ownerId,
  source: ownerId === 'me' ? 'purchase' : 'gift',
  coinsSpent: 300,
  balance: 200,
});

function refusal(status: number, reason: string, message = 'The API said no.') {
  return new ApiError(status, {
    code: status === 403 ? 'forbidden' : 'conflict',
    message,
    fieldErrors: [],
    details: { reason },
  });
}

beforeEach(() => {
  apiFetch.mockReset();
  assertCsrf.mockReset();
  redirect.mockClear();
  revalidatePath.mockClear();
});

describe('buyItem', () => {
  it('posts the item with the form’s key and lands on the shop with “bought”', async () => {
    apiFetch.mockResolvedValueOnce(acquisition());
    await expect(buyItem(undefined, form({ itemId: ITEM, idempotencyKey: KEY }))).rejects.toThrow(
      'NEXT_REDIRECT /games/shop?done=bought',
    );
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: '/me/virtual-goods/purchases',
        body: { itemId: ITEM },
        idempotencyKey: KEY,
        accessToken: 'token',
      }),
    );
    expect(revalidatePath).toHaveBeenCalledWith('/games/inventory');
  });

  it('words a refusal by its reason and keeps the reason as the code', async () => {
    for (const [status, reason] of [
      [422, 'insufficient_coins'],
      [422, 'already_owned'],
      [403, 'age'],
      [403, 'age_unknown'],
      [404, 'unknown_item'],
    ] as const) {
      apiFetch.mockRejectedValueOnce(refusal(status, reason));
      const result = await buyItem(undefined, form({ itemId: ITEM, idempotencyKey: KEY }));
      expect(result).toMatchObject({
        ok: false,
        code: reason,
        message: `virtualGoods.refusal.${reason}`,
      });
    }
  });

  it('says the shop is closed for can()’s flag step, and nothing was spent for a 5xx', async () => {
    apiFetch.mockRejectedValueOnce(refusal(403, 'flag'));
    expect(await buyItem(undefined, form({ itemId: ITEM, idempotencyKey: KEY }))).toMatchObject({
      code: 'flag',
      message: 'virtualGoods.refusal.flag',
    });
    apiFetch.mockRejectedValueOnce(
      new ApiError(503, { code: 'service_unavailable', message: '', fieldErrors: [] }),
    );
    expect(await buyItem(undefined, form({ itemId: ITEM, idempotencyKey: KEY }))).toMatchObject({
      code: 'service_unavailable',
      message: 'virtualGoods.failed.unavailable',
    });
  });

  it('refuses a missing key or a malformed id without asking the API', async () => {
    expect((await buyItem(undefined, form({ itemId: ITEM }))).ok).toBe(false);
    expect((await buyItem(undefined, form({ itemId: 'not an id', idempotencyKey: KEY }))).ok).toBe(
      false,
    );
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('sends nothing when the CSRF check fails', async () => {
    const { CsrfError } = await import('@/lib/server/csrf');
    assertCsrf.mockRejectedValueOnce(new CsrfError('Reload the page.'));
    const result = await buyItem(undefined, form({ itemId: ITEM, idempotencyKey: KEY }));
    expect(result).toMatchObject({ ok: false, code: 'forbidden' });
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('giftItem', () => {
  it('posts an item and a person — never coins — and lands on the shop with “gifted”', async () => {
    apiFetch.mockResolvedValueOnce(acquisition(FRIEND));
    await expect(
      giftItem(
        undefined,
        form({ itemId: ITEM, recipientUserId: FRIEND, idempotencyKey: KEY, coins: '500' }),
      ),
    ).rejects.toThrow('NEXT_REDIRECT /games/shop?done=gifted');
    const call = apiFetch.mock.calls[0]![0] as { body: unknown; path: string };
    expect(call.path).toBe('/me/virtual-goods/gifts');
    expect(call.body).toStrictEqual({ itemId: ITEM, recipientUserId: FRIEND });
  });

  it('answers one sentence for an ineligible recipient, whatever the reason was', async () => {
    apiFetch.mockRejectedValueOnce(refusal(422, 'recipient_ineligible', 'They are 17.'));
    const result = await giftItem(
      undefined,
      form({ itemId: ITEM, recipientUserId: FRIEND, idempotencyKey: KEY }),
    );
    expect(result).toMatchObject({
      code: 'recipient_ineligible',
      message: 'virtualGoods.refusal.recipient_ineligible',
    });
  });

  it('asks for a recipient before the API is asked', async () => {
    const result = await giftItem(undefined, form({ itemId: ITEM, idempotencyKey: KEY }));
    expect(result).toMatchObject({ ok: false, message: 'virtualGoods.gift.chooseRecipient' });
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('equipItem', () => {
  it('puts one slot, and an empty item unequips it', async () => {
    apiFetch.mockResolvedValue({});
    // The response is parsed; a shape the app does not know is a failure, not a success.
    expect((await equipItem(undefined, form({ slot: 'skin', itemId: ITEM }))).ok).toBe(false);
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: 'PUT',
        path: '/me/virtual-goods/equipped',
        body: { skin: ITEM },
      }),
    );
    await equipItem(undefined, form({ slot: 'badge' }));
    expect(apiFetch).toHaveBeenLastCalledWith(expect.objectContaining({ body: { badge: null } }));
  });

  it('lands on the inventory with “equipped” when the API answers the new view', async () => {
    apiFetch.mockResolvedValueOnce({
      eligibility: { allowed: true, reason: null },
      coins: { balance: 0 },
      catalogue: [],
      owned: [ITEM],
      equipped: { arena_theme: null, skin: ITEM, animation: null, badge: null },
      cosmetics: {
        arenaSkin: 'default',
        skin: 'ember',
        victoryAnimation: null,
        badge: null,
        emotes: [],
      },
    });
    await expect(equipItem(undefined, form({ slot: 'skin', itemId: ITEM }))).rejects.toThrow(
      'NEXT_REDIRECT /games/inventory?done=equipped',
    );
  });

  it('refuses a slot that is not one of the four (an emote has none)', async () => {
    expect((await equipItem(undefined, form({ slot: 'emote', itemId: ITEM }))).ok).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('buyCoinPack', () => {
  const pack = { code: 'coins_500', coins: 500, currency: 'GBP', amount: 499 };
  const purchase = (status: string, clientSecret: string | null = null) => ({
    transactionId: TX,
    status,
    clientSecret,
    pack,
  });

  it('charges a saved card and lands with “purchased”, or “pending” while Stripe confirms', async () => {
    apiFetch.mockResolvedValueOnce(purchase('succeeded'));
    await expect(
      buyCoinPack(undefined, form({ pack: 'coins_500', paymentMethodId: TX, idempotencyKey: KEY })),
    ).rejects.toThrow('NEXT_REDIRECT /games/coins?done=purchased');
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        path: '/me/coins/purchases',
        body: { pack: 'coins_500', paymentMethodId: TX },
        idempotencyKey: KEY,
      }),
    );
    apiFetch.mockResolvedValueOnce(purchase('pending'));
    await expect(
      buyCoinPack(undefined, form({ pack: 'coins_500', idempotencyKey: KEY })),
    ).rejects.toThrow('NEXT_REDIRECT /games/coins?done=pending');
  });

  it('hands a client secret to Elements, and never calls a declined charge a success', async () => {
    apiFetch.mockResolvedValueOnce(purchase('requires_action', 'pi_secret'));
    const confirm = await buyCoinPack(
      undefined,
      form({ pack: 'coins_500', paymentMethodId: 'new', idempotencyKey: KEY }),
    );
    expect(confirm).toMatchObject({ ok: true, data: { clientSecret: 'pi_secret' } });
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({ body: { pack: 'coins_500' } }),
    );
    for (const status of ['failed', 'cancelled']) {
      apiFetch.mockResolvedValueOnce(purchase(status));
      expect(
        await buyCoinPack(undefined, form({ pack: 'coins_500', idempotencyKey: KEY })),
      ).toMatchObject({
        ok: false,
        code: 'payment_failed',
        message: 'virtualGoods.coins.declined',
      });
    }
  });

  it('keeps the age gate’s reason, and shows the API’s own sentence for a payment refusal', async () => {
    apiFetch.mockRejectedValueOnce(refusal(403, 'age'));
    expect(
      await buyCoinPack(undefined, form({ pack: 'coins_500', idempotencyKey: KEY })),
    ).toMatchObject({ code: 'age', message: 'virtualGoods.refusal.age' });
    apiFetch.mockRejectedValueOnce(refusal(400, 'card_declined', 'Your card was declined.'));
    expect(
      await buyCoinPack(undefined, form({ pack: 'coins_500', idempotencyKey: KEY })),
    ).toMatchObject({ code: 'card_declined', message: 'Your card was declined.' });
  });
});

describe('the pages’ pure vocabulary', () => {
  it('reads only each page’s own outcomes from the address bar', () => {
    for (const [allowed, other] of [
      [SHOP_OUTCOMES, 'equipped'],
      [INVENTORY_OUTCOMES, 'bought'],
      [COINS_OUTCOMES, 'gifted'],
    ] as const) {
      for (const outcome of allowed) expect(outcomeOf(allowed, outcome)).toBe(outcome);
      expect(outcomeOf(allowed, other)).toBeUndefined();
      expect(outcomeOf(allowed, ['bought'])).toBeUndefined();
    }
  });

  it('forwards only a ledger cursor the API accepts', () => {
    expect(ledgerCursorOf('42')).toBe('42');
    for (const bad of ['0', '-1', 'abc', '1'.repeat(20), undefined, ['42']]) {
      expect(ledgerCursorOf(bad)).toBeUndefined();
    }
  });

  it('knows every economy refusal and nothing else, and encodes a gift path', () => {
    for (const reason of VIRTUAL_GOODS_REFUSALS) expect(economyRefusalOf(reason)).toBe(reason);
    expect(economyRefusalOf('card_declined')).toBeUndefined();
    expect(giftPath('a/b')).toBe('/games/shop/gift/a%2Fb');
  });
});

describe('copy', () => {
  it('words every refusal, kind, rarity and ledger reason in both languages', () => {
    for (const messages of [en, es]) {
      const vg = messages.virtualGoods as unknown as Record<string, Record<string, unknown>>;
      for (const reason of VIRTUAL_GOODS_REFUSALS) expect(vg['refusal']![reason]).toBeTruthy();
      for (const kind of VIRTUAL_GOOD_KINDS) expect(vg['kinds']![kind]).toBeTruthy();
      for (const rarity of VIRTUAL_GOOD_RARITIES) expect(vg['rarity']![rarity]).toBeTruthy();
      const reasons = (vg['coins']! as Record<string, Record<string, string>>)['reason']!;
      for (const reason of COIN_LEDGER_REASONS) expect(reasons[reason]).toBeTruthy();
    }
  });

  it('says in words that coins are cosmetics only, never cash (RPS-8)', () => {
    expect(en.virtualGoods.cosmeticsOnly).toMatch(/no cash value/u);
    expect(en.virtualGoods.cosmeticsOnly).toMatch(/can’t be sent/u);
  });
});
