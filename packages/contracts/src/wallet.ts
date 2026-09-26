/**
 * The consumables wallet — SuperSwipes, Spotlights and Notes (`PAY-2`; feature
 * map §28 "Consumables … wallet/ledger, expiry", §29 "SuperSwipes/wk,
 * Spotlights/wk, Notes/wk … weekly reset scheduler, credit expiry"; P68 ·
 * TASK-068; ADR-076).
 *
 * PDD §13 gives the rule in one line — "wallet/coins use an append-only ledger
 * with balance snapshots" — and this file is that rule as data and pure
 * functions, so the API, the admin console and the tests state it once.
 *
 * ## One counter, not two
 *
 * A consumable has two sources: the **weekly allowance** a plan grants
 * (`dating.superswipe`, `dating.spotlight`, `dating.note` are `quota`-kind
 * cells) and the **packs** a person buys. Both land in the wallet as *lots*:
 * a grant lot of the cell's limit that expires at the period end the matrix
 * reports, and a purchase lot of the pack's quantity that expires after the
 * SKU's `expiryDays` (or never). `QuotaService` is never incremented for these
 * three keys — a second counter would be a second reset semantics, the P66
 * rule. A spend takes one credit from the lot that expires soonest.
 *
 * ## Three tables, one invariant
 *
 * `wallet_lots` is where the credits are, `wallet_balances` is the snapshot a
 * screen reads, and `wallet_ledger` is the append-only history. For every
 * account and kind: **balance = Σ lot.remaining = Σ ledger.delta**, and per lot
 * the ledger rows naming it sum to its `remaining`. {@link walletViolations}
 * states that as a function the reconciliation and the acceptance test share;
 * the database states it as CHECKs and triggers.
 *
 * Coins (`RPS-8`) are not a kind here yet: the coin economy is P102's, behind
 * the `virtual_goods` flag and PDD §19 step 3's legal sign-off (PRD §12 q389).
 */

import { z } from 'zod';

import type { FeatureKey } from './feature-keys.js';
import {
  CountryCodeSchema,
  CurrencyCodeSchema,
  IdSchema,
  IsoDateTimeSchema,
  MinorUnitsSchema,
} from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * Vocabulary
 * ---------------------------------------------------------------------------
 */

/** What a wallet holds. One balance per account per kind. */
export const CONSUMABLE_KINDS = ['superswipe', 'spotlight', 'note'] as const;
export const ConsumableKindSchema = z.enum(CONSUMABLE_KINDS);
export type ConsumableKind = z.infer<typeof ConsumableKindSchema>;

/**
 * The matrix cell each kind's weekly allowance is read from. Asked through
 * `can()` without consuming — the answer's `limit` and `resetsAt` become a
 * grant lot — and never spent through `QuotaService`.
 */
export const CONSUMABLE_FEATURE_KEYS = {
  superswipe: 'dating.superswipe',
  spotlight: 'dating.spotlight',
  note: 'dating.note',
} as const satisfies Record<ConsumableKind, FeatureKey>;

/** Where a lot came from. */
export const WALLET_LOT_SOURCES = ['grant', 'purchase', 'adjustment'] as const;
export const WalletLotSourceSchema = z.enum(WALLET_LOT_SOURCES);
export type WalletLotSource = z.infer<typeof WalletLotSourceSchema>;

/**
 * Why a ledger row exists. `grant`, `purchase` and `adjustment` open a lot;
 * `spend` takes one credit out, `release` puts a spent credit back when the
 * thing it was spent on did not happen, `expire` removes what is left of a
 * lot whose `expires_at` has passed, and `revoke` (P78) removes what is left of
 * a purchase lot whose purchase the store refunded — never more than is left,
 * so a refund of spent credits takes nothing back that was already used.
 */
export const WALLET_LEDGER_REASONS = [
  'grant',
  'purchase',
  'adjustment',
  'spend',
  'release',
  'expire',
  'revoke',
] as const;
export const WalletLedgerReasonSchema = z.enum(WALLET_LEDGER_REASONS);
export type WalletLedgerReason = z.infer<typeof WalletLedgerReasonSchema>;

/** The sign each reason's delta must carry. `adjustment` opens a lot, so it credits. */
export const WALLET_REASON_SIGN: Readonly<Record<WalletLedgerReason, 1 | -1>> = {
  grant: 1,
  purchase: 1,
  adjustment: 1,
  release: 1,
  spend: -1,
  expire: -1,
  revoke: -1,
};

/**
 * The idempotency key of a weekly grant: one lot per account, kind and period.
 * The period end is the instant the matrix reports as `resetsAt`, so two
 * replicas granting at once collide on the unique key rather than doubling.
 */
export function walletGrantKey(userId: string, kind: ConsumableKind, periodEnd: string): string {
  return `grant:${userId}:${kind}:${periodEnd}`;
}

/*
 * ---------------------------------------------------------------------------
 * Lots — the pure rules
 * ---------------------------------------------------------------------------
 */

/** One lot as the rules read it. */
export interface WalletLot {
  readonly id: string;
  readonly kind: ConsumableKind;
  readonly source: WalletLotSource;
  readonly quantity: number;
  readonly remaining: number;
  /** `null` never expires. */
  readonly expiresAt: string | null;
  readonly createdAt: string;
}

/** A lot is live while it has credit and its expiry has not passed. `expires_at` is exclusive. */
export function lotIsLive(lot: WalletLot, now: Date): boolean {
  return lot.remaining > 0 && (lot.expiresAt === null || Date.parse(lot.expiresAt) > now.getTime());
}

/** Lots with credit whose expiry has passed — what a settlement writes `expire` rows for. */
export function lotsDueToExpire(lots: readonly WalletLot[], now: Date): WalletLot[] {
  return lots.filter(
    (lot) =>
      lot.remaining > 0 && lot.expiresAt !== null && Date.parse(lot.expiresAt) <= now.getTime(),
  );
}

/**
 * The order credits are spent in: the soonest expiry first, a lot that never
 * expires last, then the oldest, then the id — a total order, so two replicas
 * spending from the same wallet pick the same lot. Spending a weekly grant
 * before a purchased pack is what makes a pack last.
 */
export function spendOrder(lots: readonly WalletLot[], now: Date): WalletLot[] {
  return lots
    .filter((lot) => lotIsLive(lot, now))
    .toSorted((a, b) => {
      const ea = a.expiresAt === null ? Number.POSITIVE_INFINITY : Date.parse(a.expiresAt);
      const eb = b.expiresAt === null ? Number.POSITIVE_INFINITY : Date.parse(b.expiresAt);
      if (ea !== eb) return ea - eb;
      const ca = Date.parse(a.createdAt);
      const cb = Date.parse(b.createdAt);
      if (ca !== cb) return ca - cb;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
}

/** Credits a person can spend right now — expired-but-unsettled lots excluded. */
export function availableCredits(lots: readonly WalletLot[], now: Date): number {
  return lots.reduce((sum, lot) => (lotIsLive(lot, now) ? sum + lot.remaining : sum), 0);
}

/*
 * ---------------------------------------------------------------------------
 * Invariants — the acceptance criterion, as a function
 * ---------------------------------------------------------------------------
 */

/** One ledger row as the invariants read it, in insertion order. */
export interface WalletLedgerRow {
  readonly kind: ConsumableKind;
  readonly lotId: string;
  readonly delta: number;
  readonly reason: WalletLedgerReason;
  readonly balanceAfter: number;
}

export interface WalletViolation {
  readonly rule: string;
  readonly detail: string;
}

/**
 * Everything that must be true of one account's wallet for one kind.
 *
 * The database enforces the row-level half (CHECKs, the append-only trigger,
 * the advisory lock every write takes); this is the whole of it in one
 * readable place, for the reconciliation and the property test.
 *
 * @param ledger every row for this account and kind, in insertion order.
 */
export function walletViolations(input: {
  readonly kind: ConsumableKind;
  readonly balance: number;
  readonly lots: readonly WalletLot[];
  readonly ledger: readonly WalletLedgerRow[];
}): WalletViolation[] {
  const violations: WalletViolation[] = [];
  const add = (rule: string, detail: string): void => void violations.push({ rule, detail });

  if (input.balance < 0) add('balance_non_negative', `balance ${input.balance}`);

  let running = 0;
  const perLot = new Map<string, number>();
  for (const [index, row] of input.ledger.entries()) {
    if (row.kind !== input.kind) {
      add('ledger_kind_matches', `row ${index} is ${row.kind}`);
      continue;
    }
    if (row.delta === 0) add('delta_non_zero', `row ${index}`);
    if (Math.sign(row.delta) !== WALLET_REASON_SIGN[row.reason]) {
      add('delta_sign_matches_reason', `row ${index}: ${row.reason} with delta ${row.delta}`);
    }
    running += row.delta;
    if (running < 0) add('running_non_negative', `row ${index}: ${running}`);
    if (row.balanceAfter !== running) {
      add(
        'balance_after_chain',
        `row ${index}: balance_after ${row.balanceAfter}, running ${running}`,
      );
    }
    perLot.set(row.lotId, (perLot.get(row.lotId) ?? 0) + row.delta);
  }

  if (running !== input.balance) {
    add('balance_matches_ledger', `balance ${input.balance}, ledger sum ${running}`);
  }

  let remaining = 0;
  for (const lot of input.lots) {
    if (lot.kind !== input.kind) {
      add('lot_kind_matches', `lot ${lot.id} is ${lot.kind}`);
      continue;
    }
    if (lot.quantity <= 0) add('lot_quantity_positive', `lot ${lot.id}: ${lot.quantity}`);
    if (lot.remaining < 0 || lot.remaining > lot.quantity) {
      add('lot_remaining_in_range', `lot ${lot.id}: ${lot.remaining} of ${lot.quantity}`);
    }
    const fromLedger = perLot.get(lot.id) ?? 0;
    if (fromLedger !== lot.remaining) {
      add('lot_matches_ledger', `lot ${lot.id}: remaining ${lot.remaining}, ledger ${fromLedger}`);
    }
    perLot.delete(lot.id);
    remaining += lot.remaining;
  }
  for (const lotId of perLot.keys()) add('ledger_names_known_lot', `ledger names ${lotId}`);

  if (remaining !== input.balance) {
    add('balance_matches_lots', `balance ${input.balance}, lots ${remaining}`);
  }
  return violations;
}

/*
 * ---------------------------------------------------------------------------
 * The catalogue — `consumable_skus` and their regional prices
 * ---------------------------------------------------------------------------
 */

/** A SKU code: what an administrator names a pack, and what a store product maps to (P78). */
export const ConsumableSkuCodeSchema = z
  .string()
  .trim()
  .min(2)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9._-]*$/u, 'Lower-case letters, digits, dots, dashes and underscores');

/** One regional price. `country: null` is the price everywhere a country row does not cover. */
export const ConsumableSkuPriceSchema = z
  .object({
    country: CountryCodeSchema.nullable(),
    currency: CurrencyCodeSchema,
    amount: MinorUnitsSchema.positive(),
  })
  .strict();
export type ConsumableSkuPrice = z.infer<typeof ConsumableSkuPriceSchema>;

/** The store products one SKU is sold as on the phone — mapped here, validated by P78. */
export const ConsumableStoreProductsSchema = z
  .object({
    apple: z.string().trim().min(1).max(200).optional(),
    google: z.string().trim().min(1).max(200).optional(),
  })
  .strict();
export type ConsumableStoreProducts = z.infer<typeof ConsumableStoreProductsSchema>;

/**
 * TASK-092g · feature map §39 "Visibility boosts & profile promotion … Boost
 * SKUs, duration/multiplier". A Spotlight pack's own boost terms: each credit
 * bought from it runs this long at this multiplier. `null` on a SKU is the
 * region's `dating.spotlight_minutes`/`dating.spotlight_multiplier`, as before.
 * Part of what was sold, so it is set when the SKU is created and never edited.
 */
export const ConsumableBoostSchema = z
  .object({
    minutes: z.int().min(1).max(10_080),
    multiplier: z.number().gt(1).max(100),
  })
  .strict();
export type ConsumableBoost = z.infer<typeof ConsumableBoostSchema>;

/** Only a Spotlight is a boost; every other kind carries no terms. */
export function boostAllowedFor(kind: ConsumableKind): boolean {
  return kind === 'spotlight';
}

export const ConsumableSkuSchema = z
  .object({
    id: IdSchema,
    code: ConsumableSkuCodeSchema,
    kind: ConsumableKindSchema,
    /** Credits one purchase adds. */
    quantity: z.int().min(1).max(10_000),
    /** Days after purchase the credits expire; `null` never. */
    expiryDays: z.int().min(1).max(3_650).nullable(),
    /** TASK-092g · a Spotlight pack's own terms, or `null` for the region's. */
    boost: ConsumableBoostSchema.nullable(),
    active: z.boolean(),
    storeProducts: ConsumableStoreProductsSchema,
    prices: z.array(ConsumableSkuPriceSchema),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type ConsumableSku = z.infer<typeof ConsumableSkuSchema>;

/** `POST /admin/consumables/skus`. Created inactive: selling it is a second decision. */
export const AdminCreateConsumableSkuSchema = z
  .object({
    code: ConsumableSkuCodeSchema,
    kind: ConsumableKindSchema,
    quantity: z.int().min(1).max(10_000),
    expiryDays: z.int().min(1).max(3_650).nullable(),
    storeProducts: ConsumableStoreProductsSchema.default({}),
    boost: ConsumableBoostSchema.nullable().default(null),
  })
  .strict()
  .refine((body) => body.boost === null || boostAllowedFor(body.kind), {
    message: 'Only a Spotlight pack carries boost terms.',
    path: ['boost'],
  });
export type AdminCreateConsumableSku = z.infer<typeof AdminCreateConsumableSkuSchema>;

/** `PATCH /admin/consumables/skus/:id`. Kind and quantity are what was sold; they never change. */
export const AdminUpdateConsumableSkuSchema = z
  .object({
    active: z.boolean().optional(),
    expiryDays: z.int().min(1).max(3_650).nullable().optional(),
    storeProducts: ConsumableStoreProductsSchema.optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, { message: 'Nothing to change.' });
export type AdminUpdateConsumableSku = z.infer<typeof AdminUpdateConsumableSkuSchema>;

/** `PUT /admin/consumables/skus/:id/prices` — the whole regional price list, replaced. */
export const AdminSetConsumablePricesSchema = z
  .object({ prices: z.array(ConsumableSkuPriceSchema).max(300) })
  .strict()
  .refine(
    (body) => new Set(body.prices.map((price) => price.country ?? '*')).size === body.prices.length,
    { message: 'One price per country, and at most one global price.', path: ['prices'] },
  );
export type AdminSetConsumablePrices = z.infer<typeof AdminSetConsumablePricesSchema>;

/**
 * The price a payer in `country` is quoted: their country's row, else the
 * global row, else nothing — a SKU with no applicable price is not sold there.
 */
export function priceFor(
  prices: readonly ConsumableSkuPrice[],
  country: string | null | undefined,
): ConsumableSkuPrice | null {
  if (country !== null && country !== undefined) {
    const local = prices.find((price) => price.country === country);
    if (local !== undefined) return local;
  }
  return prices.find((price) => price.country === null) ?? null;
}

/*
 * ---------------------------------------------------------------------------
 * Wire shapes — `/me/wallet`
 * ---------------------------------------------------------------------------
 */

/** One SKU as a buyer sees it: the price already resolved for their country. */
export const PricedConsumableSkuSchema = z
  .object({
    code: ConsumableSkuCodeSchema,
    kind: ConsumableKindSchema,
    quantity: z.int().positive(),
    expiryDays: z.int().positive().nullable(),
    /** TASK-092g · what one credit from this pack runs for; `null` is the region's terms. */
    boost: ConsumableBoostSchema.nullable(),
    currency: CurrencyCodeSchema,
    amount: MinorUnitsSchema.positive(),
  })
  .strict();
export type PricedConsumableSku = z.infer<typeof PricedConsumableSkuSchema>;

export const PricedConsumableSkuListSchema = z
  .object({ items: z.array(PricedConsumableSkuSchema) })
  .strict();
export type PricedConsumableSkuList = z.infer<typeof PricedConsumableSkuListSchema>;

/** What a kind's weekly allowance looks like right now. */
export const WalletAllowanceSchema = z
  .object({
    /** `can()`'s answer for the kind's feature key, peeked. */
    granted: z.boolean(),
    /** Under an unlimited grant nothing is counted and every figure is `null`. */
    unlimited: z.boolean(),
    limit: z.int().nonnegative().nullable(),
    resetsAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type WalletAllowance = z.infer<typeof WalletAllowanceSchema>;

export const WalletLotViewSchema = z
  .object({
    id: IdSchema,
    source: WalletLotSourceSchema,
    quantity: z.int().positive(),
    remaining: z.int().nonnegative(),
    expiresAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type WalletLotView = z.infer<typeof WalletLotViewSchema>;

export const WalletKindViewSchema = z
  .object({
    kind: ConsumableKindSchema,
    /** Credits spendable now. */
    available: z.int().nonnegative(),
    allowance: WalletAllowanceSchema,
    /** Live lots, in the order they will be spent. */
    lots: z.array(WalletLotViewSchema),
  })
  .strict();
export type WalletKindView = z.infer<typeof WalletKindViewSchema>;

export const WalletLedgerEntryViewSchema = z
  .object({
    id: z.string().min(1),
    kind: ConsumableKindSchema,
    reason: WalletLedgerReasonSchema,
    delta: z.int(),
    balanceAfter: z.int().nonnegative(),
    reference: z.string().nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type WalletLedgerEntryView = z.infer<typeof WalletLedgerEntryViewSchema>;

/** `GET /me/wallet`, and the admin read of somebody's wallet. */
export const WalletViewSchema = z
  .object({
    kinds: z.array(WalletKindViewSchema),
    /** The most recent ledger rows, newest first. */
    ledger: z.array(WalletLedgerEntryViewSchema),
  })
  .strict();
export type WalletView = z.infer<typeof WalletViewSchema>;

/** What a spend reports back to the surface that spent it. */
export const WalletSpendSummarySchema = z
  .object({
    kind: ConsumableKindSchema,
    /** `unlimited` under an unlimited grant (nothing counted), otherwise the source of the lot spent. */
    from: z.enum(['unlimited', 'grant', 'purchase', 'adjustment']),
    /** Credits left after the spend; `null` under an unlimited grant. */
    available: z.int().nonnegative().nullable(),
  })
  .strict();
export type WalletSpendSummary = z.infer<typeof WalletSpendSummarySchema>;

/** `POST /me/wallet/purchases`. */
export const WalletPurchaseRequestSchema = z
  .object({
    sku: ConsumableSkuCodeSchema,
    /** A saved method's JEIGER id (`/me/billing/methods`); omitted, the client confirms with Stripe Elements. */
    paymentMethodId: IdSchema.nullish(),
  })
  .strict();
export type WalletPurchaseRequest = z.infer<typeof WalletPurchaseRequestSchema>;

export const WalletPurchaseResultSchema = z
  .object({
    transactionId: IdSchema,
    status: z.enum(['pending', 'requires_action', 'succeeded', 'failed', 'cancelled']),
    /** Stripe's client secret, for Elements to confirm. Never logged. */
    clientSecret: z.string().nullable(),
    sku: PricedConsumableSkuSchema,
  })
  .strict();
export type WalletPurchaseResult = z.infer<typeof WalletPurchaseResultSchema>;

/** `GET /admin/consumables/skus`. */
export const AdminConsumableSkuListSchema = z
  .object({ items: z.array(ConsumableSkuSchema) })
  .strict();
export type AdminConsumableSkuList = z.infer<typeof AdminConsumableSkuListSchema>;
