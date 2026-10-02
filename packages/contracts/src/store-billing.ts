/**
 * Store billing — `PAY-1`'s mobile half: App Store and Google Play purchases of
 * plans and consumable packs (P78 · TASK-078; PDD §13 "Mobile billing"; ADR-086).
 *
 * ## What the phone sends, and what it is trusted with
 *
 * The phone sends **what the store gave it** and nothing it could have made up:
 * on iOS the StoreKit 2 signed transaction (a JWS Apple signed, verified on the
 * server against Apple's root certificates), on Android the product id and the
 * purchase token (which the server exchanges with the Play Developer API for
 * the purchase's actual state). No price, no plan id, no quantity and no
 * status ever crosses from the client — a product id maps to a plan or a pack
 * through the catalogue (`plans.store_products_json`,
 * `consumable_skus.store_products`), and the state comes from the store.
 *
 * ## One vocabulary for state
 *
 * A store's subscription state is translated into `SUBSCRIPTION_STATUSES` by
 * the two pure functions below and nowhere else — the P26 rule for Stripe
 * (`subscriptionStatusFromStripe`), for the same reason: two translations of
 * "billing retry" would be an account entitled on one path and not the other.
 */

import { z } from 'zod';

import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema } from './primitives.js';
import { FEATURE_AUDIENCES } from './feature-keys.js';
import {
  LIVE_SUBSCRIPTION_STATUSES,
  PlanIntervalSchema,
  SubscriptionStatusSchema,
  type SubscriptionStatus,
} from './plans.js';
import { CoinPackCodeSchema, CoinPackCoinsSchema } from './coin-packs.js';
import { ConsumableKindSchema, ConsumableSkuCodeSchema } from './wallet.js';

/** The two stores. `web` (Stripe) and `admin` are `SUBSCRIPTION_STORES`' other two. */
export const BILLING_STORES = ['apple', 'google'] as const;
export const BillingStoreSchema = z.enum(BILLING_STORES);
export type BillingStore = z.infer<typeof BillingStoreSchema>;

/** Where a purchase was made. A sandbox purchase moves no money (ADR-086 §4). */
export const STORE_ENVIRONMENTS = ['production', 'sandbox'] as const;
export const StoreEnvironmentSchema = z.enum(STORE_ENVIRONMENTS);
export type StoreEnvironment = z.infer<typeof StoreEnvironmentSchema>;

/** A compact JWS: three base64url segments. Apple's are a few kilobytes. */
const CompactJwsSchema = z
  .string()
  .max(32_768)
  .regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u, 'Not a signed transaction');

const StoreProductIdSchema = z.string().trim().min(1).max(200);
const PurchaseTokenSchema = z.string().min(1).max(4_096);

export const ApplePurchaseInputSchema = z
  .object({ store: z.literal('apple'), signedTransaction: CompactJwsSchema })
  .strict();

export const GooglePurchaseInputSchema = z
  .object({
    store: z.literal('google'),
    productId: StoreProductIdSchema,
    purchaseToken: PurchaseTokenSchema,
  })
  .strict();

/** `POST /me/store/purchases` — one purchase the phone has just been handed. */
export const StorePurchaseRequestSchema = z.discriminatedUnion('store', [
  ApplePurchaseInputSchema,
  GooglePurchaseInputSchema,
]);
export type StorePurchaseRequest = z.infer<typeof StorePurchaseRequestSchema>;

/** The most purchases one restore may present. A phone holds a handful. */
export const STORE_RESTORE_MAX = 100;

/** `POST /me/store/restore` — everything the store says this device owns. */
export const StoreRestoreRequestSchema = z.discriminatedUnion('store', [
  z
    .object({
      store: z.literal('apple'),
      signedTransactions: z.array(CompactJwsSchema).max(STORE_RESTORE_MAX),
    })
    .strict(),
  z
    .object({
      store: z.literal('google'),
      purchases: z
        .array(
          z
            .object({ productId: StoreProductIdSchema, purchaseToken: PurchaseTokenSchema })
            .strict(),
        )
        .max(STORE_RESTORE_MAX),
    })
    .strict(),
]);
export type StoreRestoreRequest = z.infer<typeof StoreRestoreRequestSchema>;

/**
 * What applying one purchase did.
 *
 * - `applied` — this call changed something (a subscription projected, a pack credited);
 * - `unchanged` — it had already been applied (a replay, a restore of what is live);
 * - `pending` — the store has not taken the money yet (Play's pending purchases);
 * - `revoked` — the store refunded or revoked it.
 */
export const STORE_PURCHASE_OUTCOMES = ['applied', 'unchanged', 'pending', 'revoked'] as const;
export const StorePurchaseOutcomeSchema = z.enum(STORE_PURCHASE_OUTCOMES);
export type StorePurchaseOutcome = z.infer<typeof StorePurchaseOutcomeSchema>;

export const StorePurchaseResultSchema = z
  .object({
    store: BillingStoreSchema,
    productId: StoreProductIdSchema,
    /** P102b · `coins`: a coin pack (`RPS-8`), credited to the coin ledger, not the wallet. */
    kind: z.enum(['subscription', 'consumable', 'coins']),
    outcome: StorePurchaseOutcomeSchema,
    environment: StoreEnvironmentSchema,
    subscription: z
      .object({
        id: IdSchema,
        planId: IdSchema,
        status: SubscriptionStatusSchema,
        currentPeriodEnd: IsoDateTimeSchema.nullable(),
        autoRenew: z.boolean(),
      })
      .strict()
      .nullable(),
    consumable: z
      .object({
        sku: ConsumableSkuCodeSchema,
        kind: ConsumableKindSchema,
        quantity: z.int().min(1),
      })
      .strict()
      .nullable(),
    /** P102b · the coin pack a `coins` purchase was. */
    coins: z
      .object({
        pack: CoinPackCodeSchema,
        coins: CoinPackCoinsSchema,
      })
      .strict()
      .nullable(),
    /**
     * Whether the phone may now finish the transaction with the store. `false`
     * only for a pending purchase: finishing it would tell the store the goods
     * were delivered before the money arrived.
     */
    finish: z.boolean(),
  })
  .strict();
export type StorePurchaseResult = z.infer<typeof StorePurchaseResultSchema>;

/** Why one restored purchase could not be applied. The rest still are. */
export const STORE_REFUSAL_CODES = [
  'invalid_signature',
  'wrong_app',
  'unknown_product',
  'owned_elsewhere',
  'sandbox_refused',
  'not_found',
] as const;
export const StoreRefusalCodeSchema = z.enum(STORE_REFUSAL_CODES);
export type StoreRefusalCode = z.infer<typeof StoreRefusalCodeSchema>;

export const StoreRestoreResultSchema = z
  .object({
    items: z.array(StorePurchaseResultSchema),
    refused: z.array(
      z.object({ index: z.int().nonnegative(), code: StoreRefusalCodeSchema }).strict(),
    ),
  })
  .strict();
export type StoreRestoreResult = z.infer<typeof StoreRestoreResultSchema>;

/**
 * `GET /me/store/products?store=` — which store products JEIGER sells, and what
 * each one is. **No prices**: the phone shows the store's own localised price
 * (App Store and Play rules require it), and a JEIGER price beside it could
 * only ever disagree.
 */
export const StoreCatalogSchema = z
  .object({
    store: BillingStoreSchema,
    plans: z.array(
      z
        .object({
          planId: IdSchema,
          name: z.string(),
          audience: z.enum(FEATURE_AUDIENCES),
          interval: PlanIntervalSchema,
          productId: StoreProductIdSchema,
        })
        .strict(),
    ),
    packs: z.array(
      z
        .object({
          sku: ConsumableSkuCodeSchema,
          kind: ConsumableKindSchema,
          quantity: z.int().min(1),
          productId: StoreProductIdSchema,
        })
        .strict(),
    ),
  })
  .strict();
export type StoreCatalog = z.infer<typeof StoreCatalogSchema>;

/**
 * `GET /me/store/account-token` — the UUID the phone hands the store with every
 * purchase (StoreKit's `appAccountToken`, Play's `obfuscatedAccountId`), which
 * the store signs back into the transaction. It is how a signed purchase is
 * bound to the account that made it rather than to whoever posts it first.
 */
export const StoreAccountTokenSchema = z.object({ appAccountToken: z.uuid() }).strict();
export type StoreAccountToken = z.infer<typeof StoreAccountTokenSchema>;

/*
 * ---------------------------------------------------------------------------
 * State translation
 * ---------------------------------------------------------------------------
 */

/** Apple's subscription `status` (App Store Server API / Notifications v2 `data.status`). */
export const APPLE_SUBSCRIPTION_STATUS = {
  active: 1,
  expired: 2,
  billingRetry: 3,
  billingGracePeriod: 4,
  revoked: 5,
} as const;

export interface StoreStatusAnswer {
  readonly status: SubscriptionStatus;
  /** When a `grace` status stops entitling; `null` otherwise. */
  readonly graceEndsAt: Date | null;
}

/**
 * Apple → JEIGER.
 *
 * `status` is Apple's own answer when the caller has it (a notification's
 * `data.status`, or `Get All Subscription Statuses`); without it the state is
 * derived from the signed transaction and renewal info, in the order Apple
 * documents them: a revocation ends it, an unexpired period entitles, a grace
 * window entitles, a billing retry does not, and anything else has expired.
 *
 * `grace` entitles and `past_due` does not (`ENTITLING_SUBSCRIPTION_STATUSES`),
 * which is exactly Apple's split between the Billing Grace Period (the
 * subscriber keeps access) and Billing Retry (they do not).
 */
export function appleSubscriptionStatus(input: {
  readonly status?: number | null;
  readonly expiresAt: Date | null;
  readonly gracePeriodExpiresAt: Date | null;
  readonly revokedAt: Date | null;
  readonly inBillingRetry: boolean;
  /** The current period is a free-trial introductory offer. */
  readonly freeTrial: boolean;
  readonly now: Date;
}): StoreStatusAnswer {
  const now = input.now.getTime();
  const live = input.freeTrial ? 'trialing' : 'active';
  const graceLive =
    input.gracePeriodExpiresAt !== null && input.gracePeriodExpiresAt.getTime() > now;

  switch (input.status) {
    case APPLE_SUBSCRIPTION_STATUS.active:
      return { status: live, graceEndsAt: null };
    case APPLE_SUBSCRIPTION_STATUS.expired:
      return { status: 'expired', graceEndsAt: null };
    case APPLE_SUBSCRIPTION_STATUS.billingRetry:
      return { status: 'past_due', graceEndsAt: null };
    case APPLE_SUBSCRIPTION_STATUS.billingGracePeriod:
      // Apple says grace; a window that has already closed is not honoured.
      return graceLive
        ? { status: 'grace', graceEndsAt: input.gracePeriodExpiresAt }
        : { status: 'past_due', graceEndsAt: null };
    case APPLE_SUBSCRIPTION_STATUS.revoked:
      return { status: 'cancelled', graceEndsAt: null };
    default:
      break;
  }

  if (input.revokedAt !== null) return { status: 'cancelled', graceEndsAt: null };
  if (input.expiresAt !== null && input.expiresAt.getTime() > now) {
    return { status: live, graceEndsAt: null };
  }
  if (graceLive) return { status: 'grace', graceEndsAt: input.gracePeriodExpiresAt };
  if (input.inBillingRetry) return { status: 'past_due', graceEndsAt: null };
  return { status: 'expired', graceEndsAt: null };
}

/** Play's `SubscriptionPurchaseV2.subscriptionState` values. */
export const GOOGLE_SUBSCRIPTION_STATES = [
  'SUBSCRIPTION_STATE_UNSPECIFIED',
  'SUBSCRIPTION_STATE_PENDING',
  'SUBSCRIPTION_STATE_ACTIVE',
  'SUBSCRIPTION_STATE_PAUSED',
  'SUBSCRIPTION_STATE_IN_GRACE_PERIOD',
  'SUBSCRIPTION_STATE_ON_HOLD',
  'SUBSCRIPTION_STATE_CANCELED',
  'SUBSCRIPTION_STATE_EXPIRED',
  'SUBSCRIPTION_STATE_PENDING_PURCHASE_CANCELED',
] as const;

export interface GoogleStatusAnswer extends StoreStatusAnswer {
  /** Play's `CANCELED`: the subscriber turned renewal off and keeps the paid period. */
  readonly cancelAtPeriodEnd: boolean;
}

/**
 * Play → JEIGER. `null` means **nothing to grant or record yet** — a pending
 * purchase (the money has not arrived) or one whose pending payment was
 * abandoned.
 *
 * `PAUSED` is `past_due` (PRD §12 q492): Play withdraws access while paused and
 * the subscription resumes on its own, which is a live, non-entitling state —
 * `past_due`'s definition — rather than `expired`, which would be final, or
 * `grace`, which entitles.
 */
export function googleSubscriptionStatus(input: {
  readonly state: string | null | undefined;
  readonly expiresAt: Date | null;
  readonly freeTrial: boolean;
  readonly now: Date;
}): GoogleStatusAnswer | null {
  const live = input.freeTrial ? 'trialing' : 'active';
  const unexpired = input.expiresAt !== null && input.expiresAt.getTime() > input.now.getTime();

  switch (input.state) {
    case 'SUBSCRIPTION_STATE_ACTIVE':
      return { status: live, graceEndsAt: null, cancelAtPeriodEnd: false };
    case 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD':
      // Play's expiry *is* the end of the grace window while in grace.
      return unexpired
        ? { status: 'grace', graceEndsAt: input.expiresAt, cancelAtPeriodEnd: false }
        : { status: 'past_due', graceEndsAt: null, cancelAtPeriodEnd: false };
    case 'SUBSCRIPTION_STATE_ON_HOLD':
    case 'SUBSCRIPTION_STATE_PAUSED':
      return { status: 'past_due', graceEndsAt: null, cancelAtPeriodEnd: false };
    case 'SUBSCRIPTION_STATE_CANCELED':
      return unexpired
        ? { status: live, graceEndsAt: null, cancelAtPeriodEnd: true }
        : { status: 'cancelled', graceEndsAt: null, cancelAtPeriodEnd: true };
    case 'SUBSCRIPTION_STATE_EXPIRED':
      return { status: 'expired', graceEndsAt: null, cancelAtPeriodEnd: false };
    default:
      return null;
  }
}

/**
 * A later store state may replace an earlier one; an earlier one may not
 * replace a later one. Notifications arrive out of order (Apple and Pub/Sub both
 * say so), and applying state rather than events makes the order irrelevant
 * **only** if a stale snapshot cannot overwrite a fresh one. An equal instant is
 * the same snapshot delivered twice and is applied (it changes nothing).
 */
export function isStoreStateCurrent(stored: Date | null, incoming: Date): boolean {
  return stored === null || incoming.getTime() >= stored.getTime();
}

/*
 * ---------------------------------------------------------------------------
 * Money and price parity
 * ---------------------------------------------------------------------------
 */

/** ISO 4217 minor-unit exponent. `Intl` knows every currency the stores sell in. */
export function currencyExponent(currency: string): number {
  return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
    .maximumFractionDigits as number;
}

/**
 * Apple's transaction `price` is in **milliunits** of the currency (9990 is
 * 9.99). Answers integer minor units, or `null` for a missing or unusable price.
 */
export function appleMilliunitsToMinor(
  price: number | null | undefined,
  currency: string | null | undefined,
): { readonly amount: number; readonly currency: string } | null {
  if (price == null || currency == null || !Number.isFinite(price) || price < 0) return null;
  const parsed = CurrencyCodeSchema.safeParse(currency);
  if (!parsed.success) return null;
  const exponent = currencyExponent(parsed.data);
  return { amount: Math.round(price / 10 ** (3 - exponent)), currency: parsed.data };
}

/** Play's `Money` (`units` as a decimal string, `nanos` billionths) → minor units. */
export function googleMoneyToMinor(
  money: { units?: string | null; nanos?: number | null; currencyCode?: string | null } | null,
): { readonly amount: number; readonly currency: string } | null {
  if (money == null || money.currencyCode == null) return null;
  const parsed = CurrencyCodeSchema.safeParse(money.currencyCode);
  if (!parsed.success) return null;
  const units = Number(money.units ?? '0');
  const nanos = money.nanos ?? 0;
  if (!Number.isInteger(units) || !Number.isInteger(nanos) || units < 0 || nanos < 0) return null;
  const exponent = currencyExponent(parsed.data);
  return {
    amount: units * 10 ** exponent + Math.round(nanos / 10 ** (9 - exponent)),
    currency: parsed.data,
  };
}

export const STORE_PRICE_PARITY = ['match', 'mismatch', 'unknown'] as const;
export type StorePriceParity = (typeof STORE_PRICE_PARITY)[number];

/**
 * Store-price parity: whether the store charged what JEIGER's catalogue says
 * the product costs where the buyer is. The store sets its own prices in App
 * Store Connect and the Play Console, so the two lists can drift, and nothing
 * but a comparison on every purchase notices. `unknown` when either side is
 * missing (Play states no price for a one-time product; a catalogue with no
 * price for the country) — never guessed as a match.
 */
export function storePriceParity(
  catalogue: { readonly amount: number; readonly currency: string } | null,
  charged: { readonly amount: number; readonly currency: string } | null,
  /**
   * TASK-092c · `billing.store_price_parity_tolerance_bps`: a store's price
   * tiers rarely land on the catalogue's exact amount, so a difference within
   * this share of the catalogue price is a match. `0` (the default) is exact.
   */
  toleranceBps = 0,
): StorePriceParity {
  if (catalogue === null || charged === null) return 'unknown';
  if (catalogue.currency !== charged.currency) return 'mismatch';
  return Math.abs(catalogue.amount - charged.amount) * 10_000 <= toleranceBps * catalogue.amount
    ? 'match'
    : 'mismatch';
}

/**
 * Where a subscriber manages a store subscription. JEIGER cannot cancel or
 * pause one — the store owns the billing agreement — so every "cancel" a
 * store subscriber sees is this link.
 */
export function storeManageUrl(
  store: BillingStore,
  options: { readonly productId?: string; readonly packageName?: string } = {},
): string {
  if (store === 'apple') return 'https://apps.apple.com/account/subscriptions';
  const url = new URL('https://play.google.com/store/account/subscriptions');
  if (options.productId !== undefined && options.packageName !== undefined) {
    url.searchParams.set('sku', options.productId);
    url.searchParams.set('package', options.packageName);
  }
  return url.toString();
}

/**
 * The stores still billing this account for a subscription that has not
 * ended — what an erasure confirmation must name (PRD §12 q498).
 *
 * Erasure deletes the account's `billing_subscriptions` and `store_accounts`
 * rows, but JEIGER cannot end Apple's or Google's billing agreement: the
 * store keeps charging until the person cancels there. So a surface that
 * deletes an account asks this first and, for each store it answers, says so
 * beside {@link storeManageUrl}. Each store once, in `BILLING_STORES` order; a
 * web or console subscription is not a store's to bill and is never named.
 */
export function storesStillBilling(
  subscriptions: readonly { readonly status: string; readonly store: string }[],
): BillingStore[] {
  const live = subscriptions.filter((entry) =>
    (LIVE_SUBSCRIPTION_STATUSES as readonly string[]).includes(entry.status),
  );
  return BILLING_STORES.filter((store) => live.some((entry) => entry.store === store));
}

/** `GET /admin/finance/store-parity` — purchases whose store price differed. */
export const StoreParityRowSchema = z
  .object({
    transactionId: IdSchema,
    store: BillingStoreSchema,
    productId: z.string(),
    region: z.string().nullable(),
    charged: z.object({ amount: z.int(), currency: CurrencyCodeSchema }).strict(),
    catalogue: z.object({ amount: z.int(), currency: CurrencyCodeSchema }).strict().nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type StoreParityRow = z.infer<typeof StoreParityRowSchema>;

export const StoreParityListSchema = z.object({ items: z.array(StoreParityRowSchema) }).strict();
export type StoreParityList = z.infer<typeof StoreParityListSchema>;
