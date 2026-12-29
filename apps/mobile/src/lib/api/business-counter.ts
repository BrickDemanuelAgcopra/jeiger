/**
 * The gift counter, the voucher counter and the review replies, from the phone
 * (TASK-312 · `BIZ-14`, `HOME-5`, `REV-1`; TASK-338 · `PAY-4`; PDD §8.16).
 *
 * The dashboard's own routes with the member's own session. The API asks
 * `permission.gift.redeem` for the first two and `permission.business.edit`
 * for a reply. Reviews are read with `reviews()` in `content.ts`.
 */

import {
  BusinessGiftSchema,
  ReviewReplySchema,
  VoucherAtCounterSchema,
  VoucherRedemptionSchema,
  type BusinessGift,
  type ReviewReply,
  type ReviewReplyWrite,
  type VoucherAtCounter,
  type VoucherRedemption,
} from '@jeiger/contracts';

import { api, query } from './client';
import { countedListOf } from './shapes';

/** How many of the newest gifts the counter lists; the dashboard's own page. */
export const GIFT_PAGE = 50;

const gifts = (businessId: string): string => `/businesses/${encodeURIComponent(businessId)}/gifts`;

export async function businessGifts(
  businessId: string,
): Promise<{ readonly items: readonly BusinessGift[]; readonly total: number }> {
  return api(
    { path: `${gifts(businessId)}${query({ limit: GIFT_PAGE })}` },
    countedListOf(BusinessGiftSchema.loose()),
  );
}

/** Marks the gift redeemed and pays the business. There is no undo. */
export async function redeemGift(businessId: string, code: string): Promise<BusinessGift> {
  return api(
    { method: 'POST', path: `${gifts(businessId)}/redeem`, body: { code } },
    BusinessGiftSchema.loose(),
  );
}

const vouchers = (businessId: string): string =>
  `/businesses/${encodeURIComponent(businessId)}/vouchers`;

/**
 * What a customer's voucher code is worth here (TASK-338 · `PAY-4`). Nothing
 * is redeemed. The code travels in the body, never the address.
 */
export async function checkVoucher(businessId: string, code: string): Promise<VoucherAtCounter> {
  return api(
    { method: 'POST', path: `${vouchers(businessId)}/check`, body: { code } },
    VoucherAtCounterSchema.loose(),
  );
}

/** Redeems part or all of a voucher and pays the business. There is no undo. */
export async function redeemVoucher(
  businessId: string,
  code: string,
  amountMinor: number,
): Promise<VoucherRedemption> {
  return api(
    { method: 'POST', path: `${vouchers(businessId)}/redeem`, body: { code, amountMinor } },
    VoucherRedemptionSchema.loose(),
  );
}

export async function replyToReview(
  reviewId: string,
  reply: ReviewReplyWrite,
): Promise<ReviewReply> {
  return api(
    { method: 'POST', path: `/reviews/${encodeURIComponent(reviewId)}/replies`, body: reply },
    ReviewReplySchema.loose(),
  );
}
