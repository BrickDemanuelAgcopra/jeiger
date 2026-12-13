/**
 * Gifts on the phone (P76 · TASK-076b · `HOME-5`, `COL-2`; ADR-084).
 *
 * The phone **reads and redeems-to-show**; it does not take the card. "Gift
 * this" opens the web checkout (`/gifts/new`) in the system browser, because
 * Stripe's card form on a phone is P78's native billing work and a second
 * card form built here would be a second place card data could be mishandled
 * (PRD §12 q474). What stays native is the recipient's side: the gift, and
 * "Show code", which issues a fresh code exactly as the web page does.
 *
 * Every response is **parsed, never cast** (P56's rule).
 */

import {
  GiftCodeRevealSchema,
  GiftStatusSchema,
  IdSchema,
  ReceivedGiftListSchema,
  ReceivedGiftSchema,
  SentGiftListSchema,
  giftCheckoutPath,
  type GiftCodeReveal,
  type GiftStatus,
  type ReceivedGift,
  type SentGift,
  type WishlistGiftRef,
} from '@jeiger/contracts';
import { z } from 'zod';

import { siteBaseUrl } from '../env';
import { api } from './client';

/** What `POST /me/gifts/:giftId/cancel` answers. */
const CancelledGiftSchema = z.object({ id: IdSchema, status: GiftStatusSchema }).strict();

export async function receivedGifts(): Promise<readonly ReceivedGift[]> {
  return (await api({ path: '/me/gifts/received' }, ReceivedGiftListSchema)).items;
}

export async function receivedGift(giftId: string): Promise<ReceivedGift> {
  return api({ path: `/me/gifts/received/${encodeURIComponent(giftId)}` }, ReceivedGiftSchema);
}

/** A fresh code, shown once; the previous one (in the email or text) stops working. */
export async function revealGiftCode(giftId: string): Promise<GiftCodeReveal> {
  return api(
    { method: 'POST', path: `/me/gifts/${encodeURIComponent(giftId)}/code` },
    GiftCodeRevealSchema,
  );
}

/** The gifts you bought: what was paid, a masked recipient, and whether it can be cancelled. */
export async function sentGifts(): Promise<readonly SentGift[]> {
  return (await api({ path: '/me/gifts/sent' }, SentGiftListSchema)).items;
}

/**
 * Cancel an unredeemed gift you sent, for a refund under `gift.refund_rules`
 * (P76). No card is involved — the refund goes back to the card that paid —
 * so this stays native. `not_cancellable` (409) arrives as the API's message.
 */
export async function cancelGift(giftId: string): Promise<GiftStatus> {
  const answered = await api(
    { method: 'POST', path: `/me/gifts/${encodeURIComponent(giftId)}/cancel` },
    CancelledGiftSchema,
  );
  return answered.status;
}

/**
 * The web checkout for a product, which the phone opens rather than
 * re-implementing (q474, q688). From somebody's Wishlist it carries the list
 * and the row, spelt by the contracts helper the web's own rows link with.
 */
export function giftCheckoutUrl(
  productId: string,
  wishlist?: WishlistGiftRef | null,
  /** TASK-294: the combination chosen on the product screen. */
  variantId?: string | null,
): string {
  return `${siteBaseUrl().replace(/\/+$/u, '')}${giftCheckoutPath(productId, wishlist, variantId)}`;
}
