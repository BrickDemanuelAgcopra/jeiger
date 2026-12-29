import 'server-only';

/**
 * Merchant vouchers, read for a buyer (TASK-338 · `PAY-4`).
 *
 * What is on sale is one section of a listing: any failure is "nothing on
 * sale", never an error page. A person's own vouchers are `null` when they
 * cannot be read, so the page can say so rather than show an empty wallet.
 */

import {
  VoucherListSchema,
  VoucherOnSaleSchema,
  type Voucher,
  type VoucherOnSale,
} from '@jeiger/contracts';
import { z } from 'zod';

import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

const OnSaleSchema = z.object({ items: z.array(VoucherOnSaleSchema.loose()) }).loose();

export async function vouchersOnSale(businessId: string): Promise<VoucherOnSale[]> {
  try {
    const parsed = OnSaleSchema.safeParse(
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        path: `/businesses/${encodeURIComponent(businessId)}/vouchers-on-sale`,
      }),
    );
    return parsed.success ? parsed.data.items : [];
  } catch {
    return [];
  }
}

export async function myVouchers(): Promise<Voucher[] | null> {
  const token = await accessToken();
  if (token === undefined) return null;
  try {
    const parsed = VoucherListSchema.loose().safeParse(
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        path: '/me/vouchers',
        accessToken: token,
      }),
    );
    return parsed.success ? parsed.data.items : null;
  } catch {
    return null;
  }
}
