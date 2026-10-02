/**
 * What happens between the store's sheet closing and the credit appearing
 * (P78 · `PAY-1` mobile; ADR-086 §7).
 *
 * The order is the one `expo-iap` and both stores ask for: **the server first,
 * `finishTransaction` second**. Finishing tells the store the goods were
 * delivered — StoreKit stops replaying the transaction, Play stops counting
 * down to its three-day auto-refund — so it waits until JEIGER has recorded
 * the purchase, and it is skipped when the server says the money has not
 * arrived yet (a pending Play purchase). A purchase the server refused is left
 * unfinished: the store replays it on the next launch and it is tried again,
 * and the store's own notification reaches the server regardless.
 *
 * On Android the server has already acknowledged or consumed the purchase; the
 * phone's `finish` is then a second, harmless attempt and its failure is not
 * one.
 */

import type {
  BillingStore,
  StorePurchaseRequest,
  StorePurchaseResult,
  StoreRestoreRequest,
  StoreRestoreResult,
} from '@jeiger/contracts';

import type { StoreAdapter } from './store-adapter';
import {
  purchaseIdempotencyKey,
  purchaseRequestOf,
  restoreRequestOf,
  type StorePurchaseLike,
} from './store-logic';

export interface PurchaseFlowDeps {
  readonly store: BillingStore;
  readonly adapter: Pick<StoreAdapter, 'finish' | 'owned'>;
  readonly record: (request: StorePurchaseRequest, key: string) => Promise<StorePurchaseResult>;
  readonly restore: (request: StoreRestoreRequest, key: string) => Promise<StoreRestoreResult>;
}

/** `null` when the store handed over nothing to send (no token yet). */
export async function settlePurchase(
  deps: PurchaseFlowDeps,
  purchase: StorePurchaseLike,
): Promise<StorePurchaseResult | null> {
  const request = purchaseRequestOf(deps.store, purchase);
  if (request === null) return null;
  const result = await deps.record(request, purchaseIdempotencyKey(deps.store, purchase));
  if (result.finish) {
    // A coin pack (P102c) is a consumable at the store too: unconsumed, Play
    // would refuse the next purchase of the same pack.
    const consumable = result.kind === 'consumable' || result.kind === 'coins';
    await deps.adapter.finish(purchase, consumable).catch(() => undefined);
  }
  return result;
}

/**
 * Restore: everything the store says this device owns, applied in one call.
 * `key` is minted when the person taps Restore and reused if they retry.
 */
export async function restorePurchases(
  deps: PurchaseFlowDeps,
  key: string,
): Promise<StoreRestoreResult> {
  const owned = await deps.adapter.owned();
  return deps.restore(restoreRequestOf(deps.store, owned), key);
}

/** One sentence for what a recorded purchase did. Never a plan price or a rule. */
export function purchaseSentence(result: StorePurchaseResult, planName?: string): string {
  if (result.outcome === 'pending') {
    return 'Your purchase is waiting for the store to confirm payment.';
  }
  if (result.outcome === 'revoked') return 'The store has refunded this purchase.';
  if (result.coins !== null) {
    return result.outcome === 'applied'
      ? `Added ${String(result.coins.coins)} coins.`
      : 'Those coins are already in your balance.';
  }
  if (result.consumable !== null) {
    const noun = CREDIT_NOUNS[result.consumable.kind];
    return result.outcome === 'applied'
      ? `Added ${result.consumable.quantity} ${noun}.`
      : `Those ${noun} are already in your wallet.`;
  }
  const name = planName ?? 'Your plan';
  return result.outcome === 'applied' ? `${name} is active.` : `${name} is already active.`;
}

/** A restore, in one sentence. */
export function restoreSentence(result: StoreRestoreResult): string {
  if (result.items.length === 0 && result.refused.length === 0) {
    return 'There was nothing to restore.';
  }
  const restored = result.items.filter((item) => item.outcome !== 'revoked').length;
  const parts = [restored === 1 ? 'Restored 1 purchase.' : `Restored ${restored} purchases.`];
  if (result.refused.some((refusal) => refusal.code === 'owned_elsewhere')) {
    parts.push('Some belong to another JEIGER account.');
  } else if (result.refused.length > 0) {
    parts.push(
      result.refused.length === 1
        ? '1 purchase could not be restored.'
        : `${result.refused.length} purchases could not be restored.`,
    );
  }
  return parts.join(' ');
}

const CREDIT_NOUNS = { superswipe: 'SuperSwipes', spotlight: 'Spotlights', note: 'Notes' } as const;
