/**
 * Merchant vouchers on the phone — deals and gift certificates (TASK-338 ·
 * `PAY-4`).
 *
 * The phone **reads and shows the code**; it does not take the card. Buying
 * opens the listing's voucher page on the site in the in-app browser, for the
 * reason a gift's checkout does (q474, q688): the purchase answers a Stripe
 * client secret, and this app carries no card form. What stays native is what
 * needs no card — what is on sale, what a person holds, what is left on each,
 * and the code for the counter.
 *
 * Every response is **parsed, never cast**. What is on sale is one section of
 * a listing, so a failed read is "nothing on sale"; a person's own vouchers
 * throw, so the screen can say they could not be read rather than show an
 * empty wallet.
 */

import {
  VoucherCodeSchema,
  VoucherListSchema,
  VoucherOnSaleSchema,
  type Voucher,
  type VoucherOnSale,
} from '@jeiger/contracts';
import { z } from 'zod';

import { siteBaseUrl } from '../env';
import { api } from './client';

/** A reader: a field the API adds later must not empty the section. */
const OnSaleSchema = z.object({ items: z.array(VoucherOnSaleSchema.loose()) }).loose();

/** What a listing sells. Empty while vouchers are closed, and for any failure. */
export async function vouchersOnSale(businessId: string): Promise<readonly VoucherOnSale[]> {
  try {
    const read = await api(
      { path: `/businesses/${encodeURIComponent(businessId)}/vouchers-on-sale` },
      OnSaleSchema,
    );
    return read.items;
  } catch {
    return [];
  }
}

/**
 * The vouchers the signed-in person bought, newest first. Reading the list
 * also asks about any payment still pending, so a person back from the
 * browser sees what it did.
 */
export async function myVouchers(): Promise<readonly Voucher[]> {
  return (await api({ path: '/me/vouchers' }, VoucherListSchema.loose())).items;
}

/** A fresh code for the counter; the one before it stops working. */
export async function revealVoucherCode(voucherId: string): Promise<string> {
  const read = await api(
    { method: 'POST', path: `/me/vouchers/${encodeURIComponent(voucherId)}/code` },
    VoucherCodeSchema,
  );
  return read.code;
}

/** The page of the site that takes the card for a listing's vouchers. */
export function voucherShopUrl(slug: string): string {
  return `${siteBaseUrl().replace(/\/+$/u, '')}/biz/${encodeURIComponent(slug)}/vouchers`;
}
