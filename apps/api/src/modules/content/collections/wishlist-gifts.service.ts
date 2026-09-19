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
    return { ownerId: collection.ownerId, productId: item.entityId };
  }
}
