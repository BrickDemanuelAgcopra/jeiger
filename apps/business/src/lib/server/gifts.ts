import 'server-only';

/**
 * The gifts bought for one business's products (P76 · TASK-076b · `HOME-5`).
 *
 * `GET /businesses/:businessId/gifts` answers under `permission.gift.redeem` at
 * that business — no sender, no recipient: the code is the credential, and a
 * business has no reason to know who bought what for whom. **Parsed with the
 * contracts wire schema** (P51's rule: a schema nothing parses with drifts).
 */

import { BusinessGiftListSchema, type BusinessGift, type GiftStatus } from '@jeiger/contracts';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

export interface BusinessGiftPage {
  readonly items: readonly BusinessGift[];
  readonly total: number;
}

export async function businessGifts(
  businessId: string,
  filter: { readonly status?: GiftStatus | undefined; readonly limit?: number } = {},
): Promise<ReadResult<BusinessGiftPage>> {
  const read = await readApi<unknown>(
    `/businesses/${encodeURIComponent(businessId)}/gifts${queryString({
      status: filter.status,
      limit: filter.limit ?? 50,
      offset: 0,
    })}`,
  );
  if (!read.ok) return read;
  const parsed = BusinessGiftListSchema.safeParse(read.data);
  if (!parsed.success) {
    throw new Error(
      'The API answered GET /businesses/:id/gifts with a shape this app does not recognise.',
    );
  }
  return { ok: true, data: parsed.data };
}
