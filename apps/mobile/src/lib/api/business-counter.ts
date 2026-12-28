/**
 * The gift counter and the review replies, from the phone (TASK-312 ·
 * `BIZ-14`, `HOME-5`, `REV-1`; PDD §8.16).
 *
 * The dashboard's own routes with the member's own session. The API asks
 * `permission.gift.redeem` for the first two and `permission.business.edit`
 * for a reply. Reviews are read with `reviews()` in `content.ts`.
 */

import {
  BusinessGiftSchema,
  ReviewReplySchema,
  type BusinessGift,
  type ReviewReply,
  type ReviewReplyWrite,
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

export async function replyToReview(
  reviewId: string,
  reply: ReviewReplyWrite,
): Promise<ReviewReply> {
  return api(
    { method: 'POST', path: `/reviews/${encodeURIComponent(reviewId)}/replies`, body: reply },
    ReviewReplySchema.loose(),
  );
}
