/**
 * The store-billing routes (P78 · TASK-078 · `PAY-1` mobile; ADR-086).
 *
 * The phone sends only what the store handed it — the StoreKit 2 signed
 * transaction, or Play's product id and purchase token — and the server decides
 * what that bought. Every response is **parsed, never cast** (P56's rule).
 */

import {
  BillingSubscriptionListSchema,
  StoreAccountTokenSchema,
  StoreCatalogSchema,
  StorePurchaseResultSchema,
  StoreRestoreResultSchema,
  type BillingStore,
  type BillingSubscription,
  type StoreCatalog,
  type StorePurchaseRequest,
  type StorePurchaseResult,
  type StoreRestoreRequest,
  type StoreRestoreResult,
} from '@jeiger/contracts';

import { api, query } from './client';

export async function storeCatalog(store: BillingStore): Promise<StoreCatalog> {
  return api({ path: `/me/store/products${query({ store })}` }, StoreCatalogSchema);
}

/** The UUID every purchase carries, so the store signs it back to this account. */
export async function storeAccountToken(): Promise<string> {
  return (await api({ path: '/me/store/account-token' }, StoreAccountTokenSchema)).appAccountToken;
}

/**
 * Record one purchase. `idempotencyKey` belongs to the purchase (P56): the
 * caller derives it from the store's own transaction, so a retry after a lost
 * answer is the same request rather than a second one.
 */
export async function recordStorePurchase(
  request: StorePurchaseRequest,
  idempotencyKey: string,
): Promise<StorePurchaseResult> {
  return api(
    { path: '/me/store/purchases', method: 'POST', body: request, idempotencyKey },
    StorePurchaseResultSchema,
  );
}

export async function restoreStorePurchases(
  request: StoreRestoreRequest,
  idempotencyKey: string,
): Promise<StoreRestoreResult> {
  return api(
    { path: '/me/store/restore', method: 'POST', body: request, idempotencyKey },
    StoreRestoreResultSchema,
  );
}

/** Every subscription the account has held — web or store — newest first. */
export async function mySubscriptions(): Promise<readonly BillingSubscription[]> {
  return (await api({ path: '/me/subscriptions' }, BillingSubscriptionListSchema)).items;
}
