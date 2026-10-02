/**
 * One connection to the store for the whole app (P78 · ADR-086 §7).
 *
 * Several screens offer purchases at once — three "buy more" rows on the deck,
 * the Purchases screen — and each opening its own connection would register a
 * purchase listener per screen, so one purchase would be posted and finished
 * three times. The server would record it once (its ids are unique keys), but
 * three `finishTransaction` calls on one purchase are three chances to finish
 * the wrong one. So there is one session, opened on first use, with one
 * listener that settles each purchase and tells every subscribed screen.
 *
 * The session is `null` when there is no store to use: no native module (Expo
 * Go, tests), no store connection, or this deployment sells nothing at this
 * store (`503 store_unavailable`). Screens then show that sentence instead of
 * buttons.
 *
 * **It belongs to one account.** It holds that account's `app_account_token`,
 * which every purchase carries and which is what binds a receipt to an account
 * — so a session opened for one person and used after another signs in on the
 * same phone would buy for the first. The session is keyed on the signed-in
 * account id: a different id closes the previous session (its listeners and
 * its store connection) before the next one opens.
 */

import { Platform } from 'react-native';
import * as Application from 'expo-application';
import type {
  BillingStore,
  CoinStorePackList,
  StoreCatalog,
  StorePurchaseResult,
  StoreRestoreResult,
} from '@jeiger/contracts';

import { describeError } from '../api/describe';
import {
  recordStorePurchase,
  restoreStorePurchases,
  storeAccountToken,
  storeCatalog,
} from '../api/store';
import { myUserId } from '../session/me';
import { restorePurchases, settlePurchase, type PurchaseFlowDeps } from './purchase-flow';
import { openStore, type StoreAdapter } from './store-adapter';
import {
  androidOfferToken,
  purchasable,
  purchasableCoins,
  storeForPlatform,
  storeProductType,
  type PurchasableCoinPack,
  type PurchasablePack,
  type PurchasablePlan,
  type StoreProductLike,
} from './store-logic';

export type StoreEvent =
  | { readonly type: 'settled'; readonly result: StorePurchaseResult }
  | { readonly type: 'failed'; readonly message: string }
  | { readonly type: 'cancelled' };

export interface StoreSession {
  readonly store: BillingStore;
  readonly plans: readonly PurchasablePlan[];
  readonly packs: readonly PurchasablePack[];
  subscribe(listener: (event: StoreEvent) => void): () => void;
  /**
   * The coin packs (P102c) this store returned prices for. They are not in the
   * plans-and-packs catalogue — `GET /me/coins/store-packs` is behind the
   * `virtual_goods` flag and is read by the screen that sells them — so the
   * session asks the store for their products here, which is also what lets
   * `buy` open their sheet (Play needs the product details first).
   */
  coinPacks(packs: CoinStorePackList['items']): Promise<PurchasableCoinPack[]>;
  /** Opens the store's sheet for one product; whether it is a subscription is the catalogue's. */
  buy(productId: string): Promise<void>;
  restore(key: string): Promise<StoreRestoreResult>;
  manage(productId: string | null): Promise<void>;
  /** Remove the listeners and end the store connection. */
  close(): Promise<void>;
}

let current: { readonly userId: string; readonly session: Promise<StoreSession | null> } | null =
  null;

/** The signed-in account's session, opened on first use; `null` when signed out. */
export async function storeSession(
  whoAmI: () => Promise<string | null> = myUserId,
  open: () => Promise<StoreSession | null> = () => openSession(),
): Promise<StoreSession | null> {
  const userId = await whoAmI();
  if (userId === null) return null;
  if (current === null || current.userId !== userId) {
    const previous = current;
    current = {
      userId,
      session: (async () => {
        // Closed first: ending the old connection after the new one opened
        // would end the new one too.
        const old = previous === null ? null : await previous.session;
        await old?.close().catch(() => undefined);
        return open().catch(() => null);
      })(),
    };
  }
  return current.session;
}

/** The tests: the next caller opens a fresh session. */
export function resetStoreSession(): void {
  current = null;
}

/** Everything `openSession` reaches, injectable so the tests need no device. */
export interface SessionDeps {
  readonly os: string;
  readonly open: () => Promise<StoreAdapter | null>;
  readonly catalog: typeof storeCatalog;
  readonly accountToken: typeof storeAccountToken;
  readonly record: typeof recordStorePurchase;
  readonly restore: typeof restoreStorePurchases;
  readonly packageName: string | null;
}

const DEFAULT_DEPS: SessionDeps = {
  os: Platform.OS,
  open: openStore,
  catalog: storeCatalog,
  accountToken: storeAccountToken,
  record: recordStorePurchase,
  restore: restoreStorePurchases,
  packageName: Application.applicationId,
};

export async function openSession(deps: SessionDeps = DEFAULT_DEPS): Promise<StoreSession | null> {
  const store = storeForPlatform(deps.os);
  if (store === null) return null;
  const adapter = await deps.open();
  if (adapter === null) return null;

  let catalog: StoreCatalog;
  let accountToken: string;
  try {
    [catalog, accountToken] = await Promise.all([deps.catalog(store), deps.accountToken()]);
  } catch {
    await adapter.close().catch(() => undefined);
    return null;
  }

  const allIds = [
    ...catalog.plans.map((plan) => plan.productId),
    ...catalog.packs.map((pack) => pack.productId),
  ];
  const subscriptionIds = allIds.filter((id) => storeProductType(catalog, id) === 'subs');
  const oneTimeIds = allIds.filter((id) => storeProductType(catalog, id) === 'in-app');
  const [subscriptionProducts, oneTimeProducts] = await Promise.all([
    adapter.products(subscriptionIds, 'subs').catch((): StoreProductLike[] => []),
    adapter.products(oneTimeIds, 'in-app').catch((): StoreProductLike[] => []),
  ]);
  const products = [...subscriptionProducts, ...oneTimeProducts];
  const { plans, packs } = purchasable(catalog, products);

  const listeners = new Set<(event: StoreEvent) => void>();
  const emit = (event: StoreEvent) => {
    for (const listener of listeners) listener(event);
  };
  const flow: PurchaseFlowDeps = { store, adapter, record: deps.record, restore: deps.restore };

  const stopPurchases = adapter.onPurchase((purchase) => {
    void (async () => {
      try {
        const result = await settlePurchase(flow, purchase);
        if (result !== null) emit({ type: 'settled', result });
      } catch (error) {
        emit({ type: 'failed', message: describeError(error) });
      }
    })();
  });
  const stopErrors = adapter.onError((error) => {
    emit(
      error.code === 'user-cancelled'
        ? { type: 'cancelled' }
        : { type: 'failed', message: 'The store could not complete the purchase.' },
    );
  });

  return {
    store,
    plans,
    packs,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async coinPacks(listed) {
      const known = new Set(products.map((product) => product.id));
      const wanted = listed.map((entry) => entry.productId).filter((id) => !known.has(id));
      if (wanted.length > 0) {
        const fetched = await adapter
          .products(wanted, 'in-app')
          .catch((): StoreProductLike[] => []);
        products.push(...fetched);
      }
      return purchasableCoins(listed, products);
    },
    async buy(productId) {
      const product = products.find((entry) => entry.id === productId);
      const type = storeProductType(catalog, productId);
      await adapter.buy({
        productId,
        type,
        accountToken,
        offerToken:
          store === 'google' && type === 'subs' && product !== undefined
            ? androidOfferToken(product)
            : null,
      });
    },
    restore(key) {
      return restorePurchases(flow, key);
    },
    manage(productId) {
      return adapter.manageSubscriptions(productId, deps.packageName);
    },
    async close() {
      stopPurchases();
      stopErrors();
      listeners.clear();
      await adapter.close();
    },
  };
}
