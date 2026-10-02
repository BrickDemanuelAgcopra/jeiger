/**
 * The pure half of store billing on the phone (P78 · `PAY-1` mobile; ADR-086).
 *
 * Everything here is a function of what the store and the API said, so it is
 * unit-tested without a store: which store this platform uses, what a purchase
 * becomes on the wire, the key that makes a retry the same request, which
 * products are actually purchasable, and which Play offer a subscription is
 * bought under. The phone decides none of what a purchase *buys* — the server
 * maps the product id and reads the state from the store.
 */

import type {
  BillingStore,
  CoinStorePackList,
  StoreCatalog,
  StorePurchaseRequest,
  StoreRestoreRequest,
} from '@jeiger/contracts';

/** The store a platform bills through; `null` where there is none (web, tests). */
export function storeForPlatform(os: string): BillingStore | null {
  if (os === 'ios') return 'apple';
  if (os === 'android') return 'google';
  return null;
}

/** The fields of an `expo-iap` purchase this module reads. */
export interface StorePurchaseLike {
  readonly id: string;
  readonly productId: string;
  /** iOS: the StoreKit 2 signed transaction (JWS). Android: Play's purchase token. */
  readonly purchaseToken?: string | null;
  readonly purchaseState: 'pending' | 'purchased' | 'unknown';
}

/** What a purchase becomes on the wire, or `null` when the store gave no token to send. */
export function purchaseRequestOf(
  store: BillingStore,
  purchase: StorePurchaseLike,
): StorePurchaseRequest | null {
  const token = purchase.purchaseToken;
  if (token == null || token.length === 0) return null;
  return store === 'apple'
    ? { store: 'apple', signedTransaction: token }
    : { store: 'google', productId: purchase.productId, purchaseToken: token };
}

/** Everything the store reports the device owns, as one restore. */
export function restoreRequestOf(
  store: BillingStore,
  purchases: readonly StorePurchaseLike[],
): StoreRestoreRequest {
  const withToken = purchases.filter(
    (purchase) => purchase.purchaseToken != null && purchase.purchaseToken.length > 0,
  );
  return store === 'apple'
    ? { store: 'apple', signedTransactions: withToken.map((p) => p.purchaseToken as string) }
    : {
        store: 'google',
        purchases: withToken.map((p) => ({
          productId: p.productId,
          purchaseToken: p.purchaseToken as string,
        })),
      };
}

/**
 * The idempotency key of one purchase (P56: a key belongs to the decision). The
 * store's own transaction id makes a retry after a lost answer the same request;
 * the state is in the key because Play delivers a pending purchase and then the
 * same purchase paid, and the second must not be answered with the first's
 * recorded "pending".
 */
export function purchaseIdempotencyKey(store: BillingStore, purchase: StorePurchaseLike): string {
  const id = purchase.id.replace(/[^A-Za-z0-9_.:-]/gu, '_').slice(0, 200);
  return `store-${store}-${purchase.purchaseState}-${id}`;
}

/** The fields of an `expo-iap` product this module reads. */
export interface StoreProductLike {
  readonly id: string;
  readonly displayPrice: string;
  readonly subscriptionOffers?:
    | readonly {
        readonly id: string;
        readonly basePlanIdAndroid?: string | null;
        readonly offerTokenAndroid?: string | null;
      }[]
    | null;
}

export interface PurchasablePlan {
  readonly planId: string;
  readonly name: string;
  readonly interval: StoreCatalog['plans'][number]['interval'];
  readonly productId: string;
  /** The store's own localised price — the only price the phone shows. */
  readonly displayPrice: string;
}

export interface PurchasablePack {
  readonly sku: string;
  readonly kind: StoreCatalog['packs'][number]['kind'];
  readonly quantity: number;
  readonly productId: string;
  readonly displayPrice: string;
}

/**
 * What can actually be bought: JEIGER's catalogue joined to what the store
 * returned. A product the store did not return (not yet approved, not sold in
 * this storefront) is left out rather than shown without a price.
 */
export function purchasable(
  catalog: StoreCatalog,
  products: readonly StoreProductLike[],
): { plans: PurchasablePlan[]; packs: PurchasablePack[] } {
  const priced = new Map(products.map((product) => [product.id, product.displayPrice]));
  return {
    plans: catalog.plans.flatMap((plan) => {
      const displayPrice = priced.get(plan.productId);
      return displayPrice === undefined
        ? []
        : [
            {
              planId: plan.planId,
              name: plan.name,
              interval: plan.interval,
              productId: plan.productId,
              displayPrice,
            },
          ];
    }),
    packs: catalog.packs.flatMap((pack) => {
      const displayPrice = priced.get(pack.productId);
      return displayPrice === undefined ? [] : [{ ...pack, displayPrice }];
    }),
  };
}

export interface PurchasableCoinPack {
  readonly pack: string;
  readonly coins: number;
  readonly productId: string;
  /** The store's own localised price — the only price the phone shows. */
  readonly displayPrice: string;
}

/**
 * The coin packs (P102c) that can actually be bought: `GET /me/coins/store-packs`
 * joined to what the store returned, in the API's order. Like a plan or a
 * consumable, a product the store did not return is left out rather than
 * shown without a price.
 */
export function purchasableCoins(
  packs: CoinStorePackList['items'],
  products: readonly StoreProductLike[],
): PurchasableCoinPack[] {
  const priced = new Map(products.map((product) => [product.id, product.displayPrice]));
  return packs.flatMap((entry) => {
    const displayPrice = priced.get(entry.productId);
    return displayPrice === undefined ? [] : [{ ...entry, displayPrice }];
  });
}

/**
 * How the store sells one of JEIGER's products (TASK-094i): a recurring plan is
 * a subscription (`subs`); a pack **and a lifetime plan** are one-time products
 * (`in-app`: a consumable, or a non-consumable the server records as a
 * perpetual subscription, TASK-092b). Until TASK-094i every plan was asked for
 * and bought as `subs`, so a lifetime plan was never returned by the store and
 * could not be bought in the app. The server still decides what a purchase
 * bought; this only picks which of the store's two APIs to ask.
 */
export function storeProductType(catalog: StoreCatalog, productId: string): 'subs' | 'in-app' {
  const plan = catalog.plans.find((entry) => entry.productId === productId);
  return plan !== undefined && plan.interval !== 'lifetime' ? 'subs' : 'in-app';
}

/**
 * The Play offer a subscription is bought under. Play requires an offer token
 * for every subscription purchase; the base plan's own offer (no offer id of
 * its own, i.e. its id is the base plan's) is preferred, and otherwise the
 * first the store lists — which offer applies is the store's configuration,
 * not a choice the phone makes.
 */
export function androidOfferToken(product: StoreProductLike): string | null {
  const offers = (product.subscriptionOffers ?? []).filter(
    (offer) => offer.offerTokenAndroid != null && offer.offerTokenAndroid.length > 0,
  );
  const base = offers.find((offer) => offer.id === offer.basePlanIdAndroid);
  return (base ?? offers[0])?.offerTokenAndroid ?? null;
}
