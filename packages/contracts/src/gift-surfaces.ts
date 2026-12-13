/**
 * "Gift this" as the surfaces draw it (P94d · TASK-094d · `HOME-5`, `COL-2`,
 * `PAY-3`; ADR-084).
 *
 * Two rules the web and the phone both apply, moved here before the phone's
 * copy was written (P56's test: could a second copy decide differently?):
 *
 * - **Where the card step is.** The phone takes no card for a gift — it opens
 *   the web checkout in the system browser (PRD §12 q474, q688) — so the
 *   checkout's path and query are a contract between two apps that never
 *   import each other. `giftCheckoutPath` builds it for both: the web's
 *   wishlist rows link to it and the phone opens it. A query the web page
 *   reads as a wishlist gift must be spelt the same way by both, or a gift
 *   from somebody's list silently becomes a gift to nobody in particular.
 * - **When a wishlist row offers "Gift this".** Somebody else's Wishlist, a
 *   product row. The API is the check (`POST /gifts` resolves the owner from
 *   the list and refuses what it must); this is only what a surface offers.
 */

import type { CollectionEntityType, CollectionKind, CollectionRelation } from './collections.js';

/** The web checkout's route (`apps/web` `/gifts/new`). */
export const GIFT_CHECKOUT_PATH = '/gifts/new';
/** The two list pages, on the web and the phone alike. */
export const SENT_GIFTS_PATH = '/gifts/sent';
export const RECEIVED_GIFTS_PATH = '/gifts/received';

/** A gift from somebody's Wishlist: the list and the row, never the owner. */
export interface WishlistGiftRef {
  readonly collectionId: string;
  readonly itemId: string;
}

/**
 * The checkout for a product, optionally addressed to the owner of the
 * Wishlist it was chosen from. A relative path; the phone prefixes the site.
 */
export function giftCheckoutPath(
  productId: string,
  wishlist?: WishlistGiftRef | null,
  /** TASK-294: the combination chosen on the product screen; the API prices it. */
  variantId?: string | null,
): string {
  const query = new URLSearchParams({ productId });
  if (wishlist !== undefined && wishlist !== null) {
    query.set('collectionId', wishlist.collectionId);
    query.set('itemId', wishlist.itemId);
  }
  const variant = variantId == null ? '' : `&variantId=${encodeURIComponent(variantId)}`;
  return `${GIFT_CHECKOUT_PATH}?${query.toString()}${variant}`;
}

/** `/gifts/received/:giftId` — the path every gift push and inbox row links to. */
export function receivedGiftPath(giftId: string): string {
  return `${RECEIVED_GIFTS_PATH}/${encodeURIComponent(giftId)}`;
}

/**
 * Whether a collection row offers "Gift this" (`COL-2`).
 *
 * A Wishlist the viewer does not own — a collaborator or a visitor may gift
 * from it, and an anonymous read (no `relation`) is offered the button so the
 * checkout can ask them to sign in — and a **product** row, since only a
 * product has a price to gift.
 */
export function wishlistRowGiftable(
  collection: { readonly kind: CollectionKind; readonly relation?: CollectionRelation | undefined },
  item: { readonly entityType: CollectionEntityType },
): boolean {
  return (
    collection.kind === 'wishlist' &&
    collection.relation !== 'owner' &&
    item.entityType === 'product'
  );
}
