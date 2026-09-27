/**
 * The device's store, through `expo-iap` (P78 · `PAY-1` mobile; ADR-086 §7).
 *
 * Expo's in-app purchase guidance names two libraries: RevenueCat's
 * `react-native-purchases` and `expo-iap`. RevenueCat validates receipts on its
 * own servers; PDD §13 says receipts are validated server-side — by JEIGER's —
 * so this is `expo-iap` (StoreKit 2 and Play Billing), which hands the app the
 * raw signed transaction and purchase token and nothing decided.
 *
 * ## Loaded lazily, inside a `try`
 *
 * `expo-iap` reaches its native module when it is imported, and P73 learned
 * what that means under Expo Router: every route is evaluated at startup, so a
 * module that throws on import is a crash of every screen. Where the native
 * module is absent — Expo Go, the Jest environment, a build made before this
 * dependency — the import fails here, {@link openStore} answers `null`, and the
 * screens say the store is unavailable.
 *
 * The adapter is an interface so the purchase flow is tested against a fake;
 * the real one is a thin pass-through with no rules of its own.
 */

import type { Purchase, Product } from 'expo-iap';

import type { StoreProductLike, StorePurchaseLike } from './store-logic';

export interface StoreAdapter {
  products(productIds: readonly string[], type: 'in-app' | 'subs'): Promise<StoreProductLike[]>;
  /**
   * Starts the store's sheet. The outcome arrives through {@link onPurchase} / {@link onError}.
   * `type` is the store's own vocabulary: `subs` for a subscription, `in-app` for
   * a one-time product — a pack, or a lifetime plan (TASK-094i).
   */
  buy(input: {
    readonly productId: string;
    readonly type: 'subs' | 'in-app';
    readonly accountToken: string;
    readonly offerToken: string | null;
  }): Promise<void>;
  finish(purchase: StorePurchaseLike, consumable: boolean): Promise<void>;
  owned(): Promise<StorePurchaseLike[]>;
  onPurchase(listener: (purchase: StorePurchaseLike) => void): () => void;
  onError(
    listener: (error: { readonly code: string; readonly message: string }) => void,
  ): () => void;
  manageSubscriptions(productId: string | null, packageName: string | null): Promise<void>;
  close(): Promise<void>;
}

/** The store, connected — or `null` when this build or device cannot reach one. */
export async function openStore(): Promise<StoreAdapter | null> {
  let iap: typeof import('expo-iap');
  try {
    iap = await import('expo-iap');
  } catch {
    return null;
  }
  try {
    if (!(await iap.initConnection())) return null;
  } catch {
    return null;
  }

  /** The purchases `expo-iap` handed out, by id, so `finish` passes back its own object. */
  const seen = new Map<string, Purchase>();
  const remember = (purchase: Purchase): StorePurchaseLike => {
    seen.set(purchase.id, purchase);
    return purchase;
  };

  return {
    async products(productIds, type) {
      if (productIds.length === 0) return [];
      const found = await iap.fetchProducts({ skus: [...productIds], type });
      return ((found ?? []) as Product[]).map((product) => product as StoreProductLike);
    },

    async buy({ productId, type, accountToken, offerToken }) {
      if (type === 'subs') {
        await iap.requestPurchase({
          type: 'subs',
          request: {
            apple: { sku: productId, appAccountToken: accountToken },
            google: {
              skus: [productId],
              obfuscatedAccountId: accountToken,
              ...(offerToken === null
                ? {}
                : { subscriptionOffers: [{ sku: productId, offerToken }] }),
            },
          },
        });
        return;
      }
      await iap.requestPurchase({
        type: 'in-app',
        request: {
          apple: { sku: productId, appAccountToken: accountToken },
          google: { skus: [productId], obfuscatedAccountId: accountToken },
        },
      });
    },

    async finish(purchase, consumable) {
      const original = seen.get(purchase.id);
      if (original === undefined) return;
      await iap.finishTransaction({ purchase: original, isConsumable: consumable });
      seen.delete(purchase.id);
    },

    async owned() {
      return (await iap.getAvailablePurchases()).map(remember);
    },

    onPurchase(listener) {
      const subscription = iap.purchaseUpdatedListener((purchase) => listener(remember(purchase)));
      return () => subscription.remove();
    },

    onError(listener) {
      const subscription = iap.purchaseErrorListener((error) =>
        listener({ code: String(error.code ?? 'unknown'), message: error.message }),
      );
      return () => subscription.remove();
    },

    async manageSubscriptions(productId, packageName) {
      await iap.deepLinkToSubscriptions({
        ...(productId === null ? {} : { skuAndroid: productId }),
        ...(packageName === null ? {} : { packageNameAndroid: packageName }),
      });
    },

    async close() {
      await iap.endConnection();
    },
  };
}
