/**
 * `WISHLIST_GIFTS` — the one question `modules/commerce` asks about a
 * collection (P76 · `COL-2`: "Gift registry — others can 'Gift this' from a
 * shared Wishlist").
 *
 * A gift from a wishlist is addressed to the list's **owner**, whom the sender
 * knows only by the list. So commerce hands over the list and the item and is
 * told who that is, and nothing more: it never reads `collections`, and the
 * sender never learns an account id through the answer (the gift's own views
 * name the recipient by display name).
 *
 * The rules are content's, stated once here:
 *  - the collection is somebody's **Wishlist** (`kind`, not name — the owner
 *    may have renamed it, the reason `kind` exists);
 *  - the sender can see it: it is shareable (`unlisted` or `public` — the
 *    link is how a registry is shared) or they are a collaborator;
 *  - the item is on it and is a **product**;
 *  - the sender is not the owner — gifting yourself your own wishlist is a
 *    purchase, not a gift.
 *
 * Every refusal is `null`: commerce answers 404 whichever rule failed, so the
 * port cannot be used to probe a private list.
 */

import type { Principal } from '../../identity/identity.types.js';

export interface WishlistGiftTarget {
  readonly ownerId: string;
  readonly productId: string;
  /**
   * TASK-294: the combination the owner wished for, or null (a product without
   * variants, or an entry wished before variants existed). Commerce prices it
   * on the server; content never reads a price.
   */
  readonly variantId: string | null;
}

export interface WishlistGiftsPort {
  giftTarget(
    principal: Principal,
    collectionId: string,
    itemId: string,
  ): Promise<WishlistGiftTarget | null>;

  /**
   * The product ids on somebody's **publicly readable** Wishlists (P84a).
   *
   * What grounds an AI gift suggestion, and the reason it is a method here
   * rather than a query there: whether this sender may see that list is a
   * collections rule, and `modules/commerce` asking it directly would be the
   * second place the rule lives. The same four checks `giftTarget` applies,
   * minus the item — a Wishlist by `kind`, shareable or collaborated on, not
   * the sender's own.
   *
   * A **private** wishlist is simply absent, so a suggestion can never
   * disclose one — not even by being suspiciously well chosen. An empty array
   * is the answer for "nothing public", and the caller offers no suggestion
   * rather than falling back on what the *sender* likes.
   */
  publicWishlistProducts(
    principal: Principal,
    ownerId: string,
    limit: number,
  ): Promise<readonly string[]>;
}

export const WISHLIST_GIFTS = Symbol.for('jeiger:content:wishlist-gifts');
