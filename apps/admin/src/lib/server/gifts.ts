import 'server-only';

/**
 * Money ▸ Gifts (P76 · TASK-076b · `HOME-5`; feature map §40 Money ▸ Gifts).
 * `GET /admin/gifts` under `permission.finance.manage`, parsed with the
 * contracts wire schema (P51).
 */

import {
  AdminGiftListSchema,
  AdminVoucherSchema,
  VoucherOfferSchema,
  type AdminGiftList,
  type AdminVoucher,
  type AdminVoucherView,
  type GiftStatus,
  type VoucherOffer,
} from '@jeiger/contracts';
import { z } from 'zod';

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

const VoucherQueueSchema = z.object({ items: z.array(VoucherOfferSchema.loose()) }).loose();

/** TASK-338 · merchant voucher offers waiting for the platform's review, oldest first. */
export async function voucherOffersInReview(): Promise<ReadResult<readonly VoucherOffer[]>> {
  const result = await readApi<unknown>(
    `/admin/voucher-offers${queryString({ status: 'in_review' })}`,
  );
  if (!result.ok) return result;
  const parsed = VoucherQueueSchema.safeParse(result.data);
  return parsed.success
    ? { ok: true, data: parsed.data.items }
    : { ok: false, reason: 'unavailable' };
}

const SoldVouchersSchema = z.object({ items: z.array(AdminVoucherSchema.loose()) }).loose();

/**
 * TASK-338 · sold vouchers for one of the console's views: refund requests
 * waiting, money owed (a transfer or a refund that has not gone out), held by
 * a dispute, or the newest. `GET /admin/vouchers` under
 * `permission.finance.manage`; the rows name no buyer.
 */
export async function soldVouchers(
  view: AdminVoucherView,
): Promise<ReadResult<readonly AdminVoucher[]>> {
  const result = await readApi<unknown>(`/admin/vouchers${queryString({ view })}`);
  if (!result.ok) return result;
  const parsed = SoldVouchersSchema.safeParse(result.data);
  return parsed.success
    ? { ok: true, data: parsed.data.items }
    : { ok: false, reason: 'unavailable' };
}
