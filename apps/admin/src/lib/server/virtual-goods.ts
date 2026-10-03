import 'server-only';

/**
 * The virtual-goods consoles' reads (`RPS-8`, `MON-1`; P102d · TASK-102d):
 * the item catalogue (`permission.games.read`), the coin packs and what they
 * sold (`permission.plan.read`). Each is parsed with its contracts wire schema,
 * so a shape the API changes reads as "unavailable" rather than a wrong table
 * (the P51 rule) — and none of the three had a reader before this console.
 */

import {
  AdminCoinPackListSchema,
  AdminCoinPackSalesListSchema,
  VirtualGoodSchema,
  type CoinPack,
  type CoinPackSales,
  type VirtualGood,
} from '@jeiger/contracts';
import { z } from 'zod';

import { readApi, type ReadResult } from '@/lib/server/read';

const AdminVirtualGoodListSchema = z.object({ items: z.array(VirtualGoodSchema) }).strict();

async function readParsed<T>(
  path: string,
  schema: z.ZodType<{ items: T[] }>,
): Promise<ReadResult<T[]>> {
  const result = await readApi<unknown>(path);
  if (!result.ok) return result;
  const parsed = schema.safeParse(result.data);
  return parsed.success
    ? { ok: true, data: parsed.data.items }
    : { ok: false, reason: 'unavailable' };
}

/** `GET /admin/virtual-goods/items` — every item, on sale or not. */
export async function listVirtualGoods(): Promise<ReadResult<VirtualGood[]>> {
  return readParsed('/admin/virtual-goods/items', AdminVirtualGoodListSchema);
}

/** `GET /admin/coin-packs` — every pack with its regional prices. */
export async function listCoinPacks(): Promise<ReadResult<CoinPack[]>> {
  return readParsed('/admin/coin-packs', AdminCoinPackListSchema);
}

/** `GET /admin/coin-packs/sales` — totals per pack; a pack nobody bought is absent. */
export async function coinPackSales(): Promise<ReadResult<CoinPackSales[]>> {
  return readParsed('/admin/coin-packs/sales', AdminCoinPackSalesListSchema);
}

export type { CoinPack, CoinPackSales, VirtualGood };
