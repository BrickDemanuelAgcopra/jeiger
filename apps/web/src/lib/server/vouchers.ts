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
  VoucherStandingSchema,
  type Voucher,
  type VoucherOnSale,
  type VoucherStanding,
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

const StandingSchema = z.object({ items: z.array(VoucherStandingSchema.loose()) }).loose();

/**
 * TASK-338 · what `/me/vouchers` does not say about each voucher: a hold while
 * its payment is disputed, and its refund request. Keyed by voucher. A failure
 * is an empty map — the wallet then draws no hold and no refund control, and
 * the API still refuses a code for a held voucher.
 */
export async function myVoucherStanding(): Promise<ReadonlyMap<string, VoucherStanding>> {
  const token = await accessToken();
  if (token === undefined) return new Map();
  try {
    const parsed = StandingSchema.safeParse(
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        path: '/me/vouchers/standing',
        accessToken: token,
      }),
    );
    return new Map(parsed.success ? parsed.data.items.map((item) => [item.voucherId, item]) : []);
  } catch {
    return new Map();
  }
}
