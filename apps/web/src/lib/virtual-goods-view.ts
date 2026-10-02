/**
 * The shop, inventory and coins screens' pure vocabulary (P102c · TASK-102c ·
 * `RPS-8`; feature map §13).
 *
 * Kept out of `server-only` so a unit test can hold it to the contracts
 * catalogues. What an item *is* to this viewer — owned, equipped, buyable — is
 * `shopEntryOf` in `@jeiger/contracts`, shared with the phone; this file only
 * names the pages, the outcomes they announce and the refusals they word.
 */

import { VIRTUAL_GOODS_REFUSALS, type VirtualGoodsRefusal } from '@jeiger/contracts';

export const SHOP_PATH = '/games/shop';
export const INVENTORY_PATH = '/games/inventory';
export const COINS_PATH = '/games/coins';

export const giftPath = (itemId: string): string =>
  `${SHOP_PATH}/gift/${encodeURIComponent(itemId)}`;

/**
 * `?done=` after a write, a closed list per page (P85e): anything else in the
 * address bar is dropped. `bought`/`gifted` on the shop, `equipped` on the
 * inventory, and on the coins page P94b's pair — `purchased` (the coins are
 * in) and `pending` (they arrive with Stripe's webhook).
 */
export const SHOP_OUTCOMES = ['bought', 'gifted'] as const;
export const INVENTORY_OUTCOMES = ['equipped'] as const;
export const COINS_OUTCOMES = ['purchased', 'pending'] as const;
export type ShopOutcome = (typeof SHOP_OUTCOMES)[number];
export type InventoryOutcome = (typeof INVENTORY_OUTCOMES)[number];
export type CoinsOutcome = (typeof COINS_OUTCOMES)[number];

export function outcomeOf<T extends string>(
  allowed: readonly T[],
  value: string | string[] | undefined,
): T | undefined {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : undefined;
}

export const withOutcome = (path: string, outcome: string): string => `${path}?done=${outcome}`;

/** A ledger cursor the API accepts (`CoinLedgerQueryDto.before`); anything else is the first page. */
export function ledgerCursorOf(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' && /^[1-9][0-9]{0,18}$/u.test(value) ? value : undefined;
}

/**
 * The economy's refusal reasons this app words (`virtualGoods.refusal.*`).
 * `compliance` and `sku_taken` are an administrator's, but a hand-edited row
 * refused at the till answers `compliance` to a buyer too.
 */
export function economyRefusalOf(code: string | undefined): VirtualGoodsRefusal | undefined {
  return code !== undefined && (VIRTUAL_GOODS_REFUSALS as readonly string[]).includes(code)
    ? (code as VirtualGoodsRefusal)
    : undefined;
}
