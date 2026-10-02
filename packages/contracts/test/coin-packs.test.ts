/**
 * P102b · `RPS-8`, `MON-1`: coin packs — the guard on a pack's name, what a
 * reversal takes back, and the wire shapes (PDD §9.4; ADR-147).
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  AdminCreateCoinPackSchema,
  AdminSetCoinPackPricesSchema,
  AdminUpdateCoinPackSchema,
  CASH_OUT_TERMS,
  COIN_PACK_MAX_COINS,
  CoinPurchaseRequestSchema,
  CoinPurchaseResultSchema,
  CoinStorePackListSchema,
  RANDOM_CONTAINER_TERMS,
  StorePurchaseResultSchema,
  coinPackViolations,
  coinsToTakeBack,
} from '../src/index.js';

const price = (country: string | null) => ({ country, currency: 'GBP', amount: 499 });

describe('coinPackViolations', () => {
  it('passes a plain pack code', () => {
    expect(coinPackViolations({ code: 'coins-500' })).toEqual([]);
    expect(coinPackViolations({ code: 'starter.pack_1200' })).toEqual([]);
  });

  it('refuses every cash-out and every random-container word, whole words only', () => {
    for (const term of CASH_OUT_TERMS) {
      expect(coinPackViolations({ code: `coins-${term}` }).map((v) => v.reason)).toEqual([
        'cash_out_semantics',
      ]);
    }
    for (const term of RANDOM_CONTAINER_TERMS) {
      expect(coinPackViolations({ code: `${term}.coins` }).map((v) => v.reason)).toEqual([
        'paid_randomness',
      ]);
    }
    // "bet" is a word; "alphabet" is not.
    expect(coinPackViolations({ code: 'alphabet-coins' })).toEqual([]);
  });

  it('names both refusals when a code earns both', () => {
    expect(coinPackViolations({ code: 'mystery-cash' })).toEqual([
      { reason: 'cash_out_semantics', detail: 'cash' },
      { reason: 'paid_randomness', detail: 'mystery' },
    ]);
  });
});

describe('coinsToTakeBack', () => {
  const sale = fc.record({
    coins: fc.integer({ min: 1, max: COIN_PACK_MAX_COINS }),
    amount: fc.integer({ min: 1, max: 10_000_000 }),
  });

  it('is the whole pack for a full reversal and nothing for none', () => {
    fc.assert(
      fc.property(sale, ({ coins, amount }) => {
        expect(coinsToTakeBack({ coins, amount, reversedAmount: amount })).toBe(coins);
        expect(coinsToTakeBack({ coins, amount, reversedAmount: 0 })).toBe(0);
      }),
    );
  });

  it('never exceeds the pack, never goes negative, and grows with what was reversed', () => {
    fc.assert(
      fc.property(
        sale,
        fc.integer({ min: -1_000, max: 20_000_000 }),
        fc.integer({ min: 0, max: 20_000_000 }),
        ({ coins, amount }, first, more) => {
          const a = coinsToTakeBack({ coins, amount, reversedAmount: first });
          const b = coinsToTakeBack({ coins, amount, reversedAmount: first + more });
          expect(a).toBeGreaterThanOrEqual(0);
          expect(b).toBeLessThanOrEqual(coins);
          expect(b).toBeGreaterThanOrEqual(a);
          expect(Number.isInteger(a)).toBe(true);
        },
      ),
    );
  });

  it('rounds up: the coins kept are never more than the money kept paid for', () => {
    fc.assert(
      fc.property(sale, fc.integer({ min: 0, max: 10_000_000 }), ({ coins, amount }, raw) => {
        const reversed = raw % (amount + 1);
        const kept = coins - coinsToTakeBack({ coins, amount, reversedAmount: reversed });
        // kept / coins ≤ (amount − reversed) / amount, in integers.
        expect(kept * amount).toBeLessThanOrEqual((amount - reversed) * coins);
      }),
    );
  });

  it('takes the share a partial refund paid for, and nothing from a zero-amount charge', () => {
    expect(coinsToTakeBack({ coins: 500, amount: 499, reversedAmount: 150 })).toBe(151);
    expect(coinsToTakeBack({ coins: 500, amount: 1_000, reversedAmount: 500 })).toBe(250);
    expect(coinsToTakeBack({ coins: 500, amount: 0, reversedAmount: 0 })).toBe(0);
  });
});

describe('wire shapes', () => {
  it('creates a pack with a fixed number of coins, and edits only its sale state and products', () => {
    expect(AdminCreateCoinPackSchema.parse({ code: 'coins-500', coins: 500 })).toEqual({
      code: 'coins-500',
      coins: 500,
      storeProducts: {},
    });
    expect(AdminCreateCoinPackSchema.safeParse({ code: 'coins-0', coins: 0 }).success).toBe(false);
    expect(
      AdminCreateCoinPackSchema.safeParse({ code: 'xx', coins: COIN_PACK_MAX_COINS + 1 }).success,
    ).toBe(false);
    expect(AdminUpdateCoinPackSchema.safeParse({ coins: 600 }).success).toBe(false);
    expect(AdminUpdateCoinPackSchema.safeParse({}).success).toBe(false);
    expect(AdminUpdateCoinPackSchema.parse({ active: true })).toEqual({ active: true });
  });

  it('allows one price per country and one global price', () => {
    expect(
      AdminSetCoinPackPricesSchema.safeParse({ prices: [price('GB'), price(null)] }).success,
    ).toBe(true);
    expect(
      AdminSetCoinPackPricesSchema.safeParse({ prices: [price('GB'), price('GB')] }).success,
    ).toBe(false);
    expect(
      AdminSetCoinPackPricesSchema.safeParse({ prices: [price(null), price(null)] }).success,
    ).toBe(false);
  });

  it('names a pack and never a recipient', () => {
    expect(CoinPurchaseRequestSchema.parse({ pack: 'coins-500' })).toEqual({ pack: 'coins-500' });
    expect(
      CoinPurchaseRequestSchema.safeParse({
        pack: 'coins-500',
        recipientUserId: '00000000-0000-4000-8000-000000000000',
      }).success,
    ).toBe(false);
    expect(
      CoinPurchaseResultSchema.safeParse({
        transactionId: '00000000-0000-4000-8000-000000000001',
        status: 'pending',
        clientSecret: null,
        pack: { code: 'coins-500', coins: 500, currency: 'GBP', amount: 499 },
      }).success,
    ).toBe(true);
    expect(
      CoinStorePackListSchema.parse({
        store: 'apple',
        items: [{ pack: 'coins-500', coins: 500, productId: 'jeiger.coins.500' }],
      }).items,
    ).toHaveLength(1);
  });

  it('carries a store coin purchase as kind `coins`', () => {
    const result = {
      store: 'google',
      productId: 'jeiger.coins.500',
      kind: 'coins',
      outcome: 'applied',
      environment: 'production',
      subscription: null,
      consumable: null,
      coins: { pack: 'coins-500', coins: 500 },
      finish: true,
    };
    expect(StorePurchaseResultSchema.parse(result)).toEqual(result);
    expect(StorePurchaseResultSchema.safeParse({ ...result, coins: undefined }).success).toBe(
      false,
    );
  });
});
