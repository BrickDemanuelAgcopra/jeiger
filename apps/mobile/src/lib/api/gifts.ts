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
  ReceivedGiftListSchema,
  ReceivedGiftSchema,
  type GiftCodeReveal,
  type ReceivedGift,
} from '@jeiger/contracts';

import { siteBaseUrl } from '../env';
import { api } from './client';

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

/** The web checkout for a product, which the phone opens rather than re-implementing. */
export function giftCheckoutUrl(productId: string): string {
  return `${siteBaseUrl()}/gifts/new?${new URLSearchParams({ productId }).toString()}`;
}
