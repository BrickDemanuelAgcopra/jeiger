/** `WISHLIST_GIFTS`, answered from the collection store. See the port. */

import { Injectable } from '@nestjs/common';
import { SHAREABLE_VISIBILITIES } from '@jeiger/contracts';

import type { Principal } from '../../identity/identity.types.js';
import { CollectionStore } from './collection.store.js';
import type { WishlistGiftTarget, WishlistGiftsPort } from './wishlist-gifts.port.js';

@Injectable()
export class WishlistGiftsService implements WishlistGiftsPort {
  constructor(private readonly store: CollectionStore) {}

  async giftTarget(
    principal: Principal,
    collectionId: string,
    itemId: string,
  ): Promise<WishlistGiftTarget | null> {
    const collection = await this.store.findById(collectionId);
    if (collection === null || collection.kind !== 'wishlist') return null;
    if (collection.ownerId === principal.id) return null;

    if (!SHAREABLE_VISIBILITIES.includes(collection.visibility)) {
      const membership = await this.store.findCollaborator(collectionId, principal.id);
      if (membership?.status !== 'accepted') return null;
    }

    const item = await this.store.itemById(itemId);
    if (item === null || item.collectionId !== collectionId || item.entityType !== 'product') {
      return null;
    }
    const variant = (await this.store.itemVariants([item.id])).get(item.id);
    return {
      ownerId: collection.ownerId,
      productId: item.entityId,
      variantId: variant?.variantId ?? null,
    };
  }

  async publicWishlistProducts(
    principal: Principal,
    ownerId: string,
    limit: number,
  ): Promise<readonly string[]> {
    // Gifting yourself from your own list is a purchase; `giftTarget`'s rule.
    if (ownerId === principal.id || limit <= 0) return [];

    const wishlists = (await this.store.listOwned(ownerId)).filter(
      (collection) => collection.kind === 'wishlist',
    );

    /*
     * Visibility first, then items, each pass in parallel. A person has a
     * handful of wishlists, so the sequential form's one advantage — stopping
     * before it reads the last one — buys nothing worth a round trip apiece.
     */
    const visible = (
      await Promise.all(
        wishlists.map(async (collection) => {
          if (SHAREABLE_VISIBILITIES.includes(collection.visibility)) return collection;
          const membership = await this.store.findCollaborator(collection.id, principal.id);
          return membership?.status === 'accepted' ? collection : null;
        }),
      )
    ).filter((collection) => collection !== null);

    const itemLists = await Promise.all(
      visible.map(async (collection) => this.store.listItems(collection.id)),
    );

    const productIds = new Set<string>();
    for (const item of itemLists.flat()) {
      if (item.entityType !== 'product') continue;
      productIds.add(item.entityId);
      if (productIds.size >= limit) break;
    }
    return [...productIds];
  }
}
