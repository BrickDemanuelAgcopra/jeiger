import 'server-only';

/**
 * Subscriptions ▸ Consumables reads (`PAY-2`; P68 · TASK-068): the pack
 * catalogue with its regional prices, parsed with the contracts wire schema so
 * a shape the API changes fails here as "unavailable" rather than drawing a
 * wrong table (the P51 rule).
 */

import { AdminConsumableSkuListSchema, type ConsumableSku } from '@jeiger/contracts';

import { readApi, type ReadResult } from '@/lib/server/read';

export async function listConsumableSkus(): Promise<ReadResult<ConsumableSku[]>> {
  const result = await readApi<unknown>('/admin/consumables/skus');
  if (!result.ok) return result;
  const parsed = AdminConsumableSkuListSchema.safeParse(result.data);
  return parsed.success
    ? { ok: true, data: parsed.data.items }
    : { ok: false, reason: 'unavailable' };
}

export type { ConsumableSku };
