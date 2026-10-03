/**
 * Coin packs — buying RPS coins with money (P102b · `RPS-8`, `MON-1`, `PAY-1`,
 * `PAY-2`; PDD §9.4, §13; ADR-147).
 *
 * P102a built the coins themselves (`coin_ledger`, `COIN_WALLET`); this file
 * is what money buys. Four rules, each a shape a test can hold:
 *
 * 1. **A pack is a fixed number of coins.** `coins` is part of what was sold
 *    and never changes; there is no bonus roll, no "mystery" pack, and a code
 *    that says otherwise is refused by the same vocabulary the item guard
 *    uses ({@link coinPackViolations}; legal checklist B1).
 * 2. **Money buys coins, and only coins.** An item is priced in coins
 *    (`virtual_goods.price_coins`); nothing sells an item for money directly,
 *    so there is one path from a card to the economy and one thing to reverse.
 * 3. **A reversal takes back what the money bought, never more and never
 *    what is gone.** {@link coinsToTakeBack} is the share of the pack the
 *    reversed money paid for, rounded up; the wallet takes it up to the
 *    balance and the rest is recorded as unrecovered (q1020). A balance never
 *    goes negative and an item already bought is not taken.
 * 4. **An undecided reversal changes nothing.** While a charge is `disputed`
 *    the coins stand; a lost dispute takes them back, a won one leaves them.
 */

import { z } from 'zod';
import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema } from './primitives.js';
import { complianceTokens, CASH_OUT_TERMS, RANDOM_CONTAINER_TERMS } from './virtual-goods.js';
import { ConsumableSkuPriceSchema, ConsumableStoreProductsSchema } from './wallet.js';

/** The most coins one pack may hold — a typo guard, not a commercial number. */
export const COIN_PACK_MAX_COINS = 1_000_000;

/** A pack code: what an administrator names it, and what a store product maps to. */
export const CoinPackCodeSchema = z
  .string()
  .trim()
  .min(2)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9._-]*$/u, 'Lower-case letters, digits, dots, dashes and underscores');

export const CoinPackCoinsSchema = z.int().min(1).max(COIN_PACK_MAX_COINS);

/** One regional price — the consumables shape (country row, else the global row). */
export const CoinPackPriceSchema = ConsumableSkuPriceSchema;
export type CoinPackPrice = z.infer<typeof CoinPackPriceSchema>;

export const CoinPackStoreProductsSchema = ConsumableStoreProductsSchema;
export type CoinPackStoreProducts = z.infer<typeof CoinPackStoreProductsSchema>;

export const CoinPackSchema = z
  .object({
    id: IdSchema,
    code: CoinPackCodeSchema,
    coins: CoinPackCoinsSchema,
    active: z.boolean(),
    storeProducts: CoinPackStoreProductsSchema,
    prices: z.array(CoinPackPriceSchema),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type CoinPack = z.infer<typeof CoinPackSchema>;

/*
 * ---------------------------------------------------------------------------
 * The guard — a pack's name may not promise money or chance
 * ---------------------------------------------------------------------------
 */

export const COIN_PACK_VIOLATION_REASONS = ['cash_out_semantics', 'paid_randomness'] as const;
export type CoinPackViolationReason = (typeof COIN_PACK_VIOLATION_REASONS)[number];

export interface CoinPackViolation {
  readonly reason: CoinPackViolationReason;
  readonly detail: string;
}

/**
 * Everything wrong with a pack's code: the item guard's two vocabularies,
 * matched on whole words. Empty means it may be stored and sold.
 */
export function coinPackViolations(pack: { readonly code: string }): CoinPackViolation[] {
  const tokens = new Set(complianceTokens(pack.code));
  const violations: CoinPackViolation[] = [];
  const cash = CASH_OUT_TERMS.filter((term) => tokens.has(term));
  if (cash.length > 0) violations.push({ reason: 'cash_out_semantics', detail: cash.join(', ') });
  const random = RANDOM_CONTAINER_TERMS.filter((term) => tokens.has(term));
  if (random.length > 0) violations.push({ reason: 'paid_randomness', detail: random.join(', ') });
  return violations;
}

/*
 * ---------------------------------------------------------------------------
 * Reversals
 * ---------------------------------------------------------------------------
 */

/**
 * How many of a pack's coins the reversed money paid for: `coins ×
 * reversed / amount`, **rounded up**, so a partial refund never leaves the
 * buyer coins the platform has already paid back for. Never more than the
 * pack, never negative; a full reversal is the whole pack. A zero-amount
 * charge (a store sandbox purchase, q493) has no money to share out — its
 * reversal is a store revocation, which takes the whole pack.
 */
export function coinsToTakeBack(input: {
  readonly coins: number;
  readonly amount: number;
  readonly reversedAmount: number;
}): number {
  const { coins, amount } = input;
  const reversed = Math.min(Math.max(input.reversedAmount, 0), amount);
  if (coins <= 0 || amount <= 0 || reversed <= 0) return 0;
  // Integers throughout: `coins × reversed` stays well inside 2^53 for any
  // pack (≤ 10^6) and any amount a card can carry.
  return Math.min(coins, Math.ceil((coins * reversed) / amount));
}

/*
 * ---------------------------------------------------------------------------
 * Wire shapes — `/me/coins/packs`, `/me/coins/purchases`
 * ---------------------------------------------------------------------------
 */

/** One pack as a buyer sees it: the price already resolved for their country. */
export const PricedCoinPackSchema = z
  .object({
    code: CoinPackCodeSchema,
    coins: CoinPackCoinsSchema,
    currency: CurrencyCodeSchema,
    amount: z.int().positive(),
  })
  .strict();
export type PricedCoinPack = z.infer<typeof PricedCoinPackSchema>;

export const PricedCoinPackListSchema = z.object({ items: z.array(PricedCoinPackSchema) }).strict();
export type PricedCoinPackList = z.infer<typeof PricedCoinPackListSchema>;

/**
 * `GET /me/coins/store-packs?store=` — the packs the phone may buy at its
 * store. No prices: the phone shows the store's own localised price (the
 * `StoreCatalog` rule); listed only to somebody the economy is on for.
 */
export const CoinStorePackListSchema = z
  .object({
    store: z.enum(['apple', 'google']),
    items: z.array(
      z
        .object({
          pack: CoinPackCodeSchema,
          coins: CoinPackCoinsSchema,
          productId: z.string().trim().min(1).max(200),
        })
        .strict(),
    ),
  })
  .strict();
export type CoinStorePackList = z.infer<typeof CoinStorePackListSchema>;

export const CoinPurchaseRequestSchema = z
  .object({
    pack: CoinPackCodeSchema,
    /** A saved method's JEIGER id (`/me/billing/methods`); omitted, the client confirms with Stripe Elements. */
    paymentMethodId: IdSchema.nullish(),
  })
  .strict();
export type CoinPurchaseRequest = z.infer<typeof CoinPurchaseRequestSchema>;

export const CoinPurchaseResultSchema = z
  .object({
    transactionId: IdSchema,
    status: z.enum(['pending', 'requires_action', 'succeeded', 'failed', 'cancelled']),
    /** Stripe's client secret, for Elements to confirm. Never logged. */
    clientSecret: z.string().nullable(),
    pack: PricedCoinPackSchema,
  })
  .strict();
export type CoinPurchaseResult = z.infer<typeof CoinPurchaseResultSchema>;

/*
 * ---------------------------------------------------------------------------
 * Admin — `/admin/coin-packs`
 * ---------------------------------------------------------------------------
 */

/** `POST /admin/coin-packs`. Created inactive: selling it is a second decision, once it has a price. */
export const AdminCreateCoinPackSchema = z
  .object({
    code: CoinPackCodeSchema,
    coins: CoinPackCoinsSchema,
    storeProducts: CoinPackStoreProductsSchema.default({}),
  })
  .strict();
export type AdminCreateCoinPack = z.infer<typeof AdminCreateCoinPackSchema>;

/** `PATCH /admin/coin-packs/:id`. The code and the coins are what was sold; they never change. */
export const AdminUpdateCoinPackSchema = z
  .object({
    active: z.boolean().optional(),
    storeProducts: CoinPackStoreProductsSchema.optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, { message: 'Nothing to change.' });
export type AdminUpdateCoinPack = z.infer<typeof AdminUpdateCoinPackSchema>;

/** `PUT /admin/coin-packs/:id/prices` — the whole regional price list, replaced. */
export const AdminSetCoinPackPricesSchema = z
  .object({ prices: z.array(CoinPackPriceSchema).max(300) })
  .strict()
  .refine(
    (body) => new Set(body.prices.map((price) => price.country ?? '*')).size === body.prices.length,
    { message: 'One price per country, and at most one global price.', path: ['prices'] },
  );
export type AdminSetCoinPackPrices = z.infer<typeof AdminSetCoinPackPricesSchema>;

export const AdminCoinPackListSchema = z.object({ items: z.array(CoinPackSchema) }).strict();
export type AdminCoinPackList = z.infer<typeof AdminCoinPackListSchema>;

/**
 * `GET /admin/coin-packs/sales` — what each pack has sold and what reversals
 * have done to it (P102d). Counts and coin totals only, never a buyer: the
 * console needs q1020's **unrecovered** figure — coins a refund, a lost dispute
 * or a store revocation could not take back because they were already spent —
 * and nothing about who. A pack nobody has bought is absent.
 */
export const CoinPackSalesSchema = z
  .object({
    packId: IdSchema,
    /** Every charge that bought the pack, credited or not (a pending card included). */
    purchases: z.int().nonnegative(),
    /** Charges whose coins reached a wallet. */
    credited: z.int().nonnegative(),
    coinsCredited: z.int().nonnegative(),
    /** Taken back by a refund, a lost dispute or a store revocation. */
    coinsRevoked: z.int().nonnegative(),
    /** Owed back by a reversal but already spent (q1020). */
    coinsUnrecovered: z.int().nonnegative(),
  })
  .strict();
export type CoinPackSales = z.infer<typeof CoinPackSalesSchema>;

export const AdminCoinPackSalesListSchema = z
  .object({ items: z.array(CoinPackSalesSchema) })
  .strict();
export type AdminCoinPackSalesList = z.infer<typeof AdminCoinPackSalesListSchema>;
