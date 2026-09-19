import 'server-only';

/**
 * Money ▸ Gifts (P76 · TASK-076b · `HOME-5`; feature map §40 Money ▸ Gifts).
 * `GET /admin/gifts` under `permission.finance.manage`, parsed with the
 * contracts wire schema (P51).
 */

import { AdminGiftListSchema, type AdminGiftList, type GiftStatus } from '@jeiger/contracts';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

export async function adminGifts(
  filter: { readonly status?: GiftStatus | undefined } = {},
): Promise<ReadResult<AdminGiftList>> {
  const result = await readApi<unknown>(
    `/admin/gifts${queryString({ status: filter.status, limit: 100, offset: 0 })}`,
  );
  if (!result.ok) return result;
  const parsed = AdminGiftListSchema.safeParse(result.data);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, reason: 'unavailable' };
}
