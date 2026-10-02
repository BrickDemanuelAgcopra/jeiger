/**
 * The RPS economy's routes (P102c · TASK-102c · `RPS-8`; feature map §13
 * "Buy/earn/equip"), the phone's twin of `apps/web/src/lib/server/virtual-goods.ts`.
 *
 * Every route is `@Requires('rps.cosmetics')`, behind the `virtual_goods`
 * flag: a read comes back as `T`, `null` (404/400) or a `Refused` keeping
 * `can()`'s step (P73's `Read<T>`), and a write throws an `ApiError` whose
 * reason `refusalOf` hands the screen. Every response is parsed, never cast.
 *
 * There is no route that names a coin recipient, and none is called here: the
 * one thing that reaches another person is a cosmetic the sender's coins buy
 * them (PDD §9.4). Coins are bought at the store on the phone — the packs are
 * `GET /me/coins/store-packs` and the purchase is the store session's
 * (`lib/billing/store-session.ts`), which records it through
 * `POST /me/store/purchases`; the card route `POST /me/coins/purchases` needs
 * an SDK this app does not carry (the P87f rule: the card stays in the
 * browser).
 */

import {
  CoinLedgerPageSchema,
  CoinStorePackListSchema,
  MeVirtualGoodsSchema,
  VirtualGoodAcquisitionSchema,
  type BillingStore,
  type CoinLedgerPage,
  type CoinStorePackList,
  type EquipSlot,
  type MeVirtualGoods,
  type VirtualGoodAcquisition,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { ApiError, api, query } from './client';
import type { Read } from './refusal';

async function read<T>(path: string, schema: z.ZodType<T>): Promise<Read<T>> {
  try {
    return await api({ path }, schema);
  } catch (caught) {
    if (!(caught instanceof ApiError)) throw caught;
    if (caught.status === 404 || caught.status === 400) return null;
    if (caught.status === 403 || caught.status === 409 || caught.status === 503) {
      return {
        refused: true,
        status: caught.status,
        reason: caught.denyReason,
        message: caught.message,
      };
    }
    throw caught;
  }
}

/** `GET /me/virtual-goods` — the catalogue, the balance, what is owned and equipped. */
export function myVirtualGoods(): Promise<Read<MeVirtualGoods>> {
  return read('/me/virtual-goods', MeVirtualGoodsSchema);
}

/**
 * The catalogue for the arena, which must draw whatever happens: any failure
 * is `null`, and the arena draws the seeded defaults.
 */
export async function arenaCatalogue(): Promise<MeVirtualGoods | null> {
  try {
    const view = await myVirtualGoods();
    return view === null || 'refused' in view ? null : view;
  } catch {
    return null;
  }
}

/** `GET /me/coins/ledger` — one page, newest first, older than `before` when given. */
export function coinLedger(before?: string): Promise<Read<CoinLedgerPage>> {
  return read(`/me/coins/ledger${query({ limit: 25, before })}`, CoinLedgerPageSchema);
}

/** `GET /me/coins/store-packs` — the packs this store sells; prices are the store's. */
export function coinStorePacks(store: BillingStore): Promise<Read<CoinStorePackList>> {
  return read(`/me/coins/store-packs${query({ store })}`, CoinStorePackListSchema);
}

/** `POST /me/virtual-goods/purchases`. `key` belongs to the decision (`useIdempotencyKey`). */
export function buyItem(itemId: string, key: string): Promise<VirtualGoodAcquisition> {
  return api(
    {
      method: 'POST',
      path: '/me/virtual-goods/purchases',
      body: { itemId },
      idempotencyKey: key,
    },
    VirtualGoodAcquisitionSchema,
  );
}

/** `POST /me/virtual-goods/gifts` — an item for a person; never coins. */
export function giftItem(
  itemId: string,
  recipientUserId: string,
  key: string,
): Promise<VirtualGoodAcquisition> {
  return api(
    {
      method: 'POST',
      path: '/me/virtual-goods/gifts',
      body: { itemId, recipientUserId },
      idempotencyKey: key,
    },
    VirtualGoodAcquisitionSchema,
  );
}

/** `PUT /me/virtual-goods/equipped` — one slot; `null` empties it. */
export function equipItem(slot: EquipSlot, itemId: string | null): Promise<MeVirtualGoods> {
  return api(
    { method: 'PUT', path: '/me/virtual-goods/equipped', body: { [slot]: itemId } },
    MeVirtualGoodsSchema,
  );
}
