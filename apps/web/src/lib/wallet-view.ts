/**
 * The wallet screen's pure vocabulary (TASK-094b · `PAY-2`; feature map §28).
 *
 * Kept out of `server-only` so a unit test can hold it to the contracts
 * catalogues. Nothing here prices anything: every amount is the API's quote
 * for this request (`GET /me/wallet/skus`), drawn as it arrives.
 */

import {
  CONSUMABLE_KINDS,
  type ConsumableKind,
  type PaymentMethod,
  type PricedConsumableSku,
  type WalletPurchaseResult,
} from '@jeiger/contracts';

export const WALLET_PATH = '/settings/wallet';

/**
 * `?done=` after a purchase, a closed list (P85e): `purchased` the credits are
 * in the wallet, `pending` the payment is still being confirmed and they
 * arrive with Stripe's webhook. Anything else in the address bar is dropped.
 */
export const WALLET_OUTCOMES = ['purchased', 'pending'] as const;
export type WalletOutcome = (typeof WALLET_OUTCOMES)[number];

export function walletOutcomeOf(value: string | string[] | undefined): WalletOutcome | undefined {
  return typeof value === 'string' && (WALLET_OUTCOMES as readonly string[]).includes(value)
    ? (value as WalletOutcome)
    : undefined;
}

export function walletPath(outcome?: WalletOutcome): string {
  return outcome === undefined ? WALLET_PATH : `${WALLET_PATH}?done=${outcome}`;
}

/**
 * What the screen does with the API's answer to `POST /me/wallet/purchases`.
 *
 * - `done` — nothing more to confirm: navigate with the outcome.
 * - `confirm` — Stripe wants the buyer's card in Elements (no saved method,
 *   or the bank asked for a challenge); the credits follow the webhook.
 * - `refused` — the charge failed or was cancelled; nothing was credited.
 */
export type PurchaseNext =
  | { readonly next: 'done'; readonly outcome: WalletOutcome }
  | { readonly next: 'confirm'; readonly clientSecret: string }
  | { readonly next: 'refused' };

export function purchaseNextOf(result: WalletPurchaseResult): PurchaseNext {
  if (result.status === 'succeeded') return { next: 'done', outcome: 'purchased' };
  if (result.status === 'failed' || result.status === 'cancelled') return { next: 'refused' };
  if (result.clientSecret !== null) return { next: 'confirm', clientSecret: result.clientSecret };
  return { next: 'done', outcome: 'pending' };
}

/** Packs grouped under the kind they add to, in catalogue order; a kind with none is left out. */
export function packsByKind(
  skus: readonly PricedConsumableSku[],
): { readonly kind: ConsumableKind; readonly packs: readonly PricedConsumableSku[] }[] {
  return CONSUMABLE_KINDS.map((kind) => ({
    kind,
    packs: skus
      .filter((sku) => sku.kind === kind)
      .toSorted((a, b) => a.quantity - b.quantity || a.code.localeCompare(b.code)),
  })).filter((group) => group.packs.length > 0);
}

/** The saved method a purchase offers first: the default, else the newest. */
export function preferredMethodOf(methods: readonly PaymentMethod[]): PaymentMethod | undefined {
  return (
    methods.find((method) => method.isDefault) ??
    methods.toSorted((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0]
  );
}
