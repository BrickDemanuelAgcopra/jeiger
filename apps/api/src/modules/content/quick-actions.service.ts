/**
 * `CONTENT_QUICK_ACTIONS` — the two masonry card actions, performed.
 *
 * Thin on purpose: everything it does goes through `CollectionService` and
 * `ReviewService`, so a card action and the full-page form apply exactly the
 * same limits, the same visibility rules and the same self-review refusal. A
 * shortcut here would be a second way in with a different set of rules, which
 * is the failure mode this class exists to avoid rather than the convenience it
 * offers.
 *
 * The one piece of real behaviour is in {@link QuickActionsService.rate}, and
 * it is a correctness fix rather than a nicety — see its own comment.
 */

import { Injectable } from '@nestjs/common';
import {
  DEFAULT_COLLECTION_NAMES,
  type CollectionEntityType,
  type ReviewEntityType,
} from '@jeiger/contracts';

import type { Principal } from '../identity/identity.types.js';
import { CollectionRejectedError, CollectionService } from './collections/collection.service.js';
import { CollectionStore } from './collections/collection.store.js';
import type { ContentQuickActions } from './quick-actions.port.js';
import { ReviewService } from './reviews/review.service.js';
import { ReviewStore } from './reviews/review.store.js';

@Injectable()
export class QuickActionsService implements ContentQuickActions {
  constructor(
    private readonly collections: CollectionService,
    private readonly collectionStore: CollectionStore,
    private readonly reviews: ReviewService,
    private readonly reviewStore: ReviewStore,
  ) {}

  /**
   * Save to the caller's Wishlist.
   *
   * `ensureDefaults` first, because this may be the first thing a person ever
   * does — a card action is reachable from the feed without ever opening the
   * collections tab, and the `user.registered` event may not have been consumed
   * yet. It is an idempotent insert, so the cost is one conflicting statement.
   */
  async save(
    principal: Principal,
    entityType: CollectionEntityType,
    entityId: string,
    variant?: { readonly id: string; readonly label: string },
  ): Promise<boolean> {
    await this.collections.ensureDefaults(principal.id);

    const wishlist = await this.collectionStore.findDefault(principal.id, 'wishlist');
    if (wishlist === null) {
      // Unreachable while `ensureDefaults` succeeds; a refusal rather than a
      // silent no-op so a wiring mistake is loud.
      throw new CollectionRejectedError(
        'not_found',
        `This account has no ${DEFAULT_COLLECTION_NAMES.wishlist} collection.`,
      );
    }

    // Read before the add, so the answer says whether this call added it. Two
    // racing saves may both answer `true`; the row is still one
    // (`ON CONFLICT DO NOTHING`), and the cost is one extra log row.
    const held = await this.collectionStore.findItem(wishlist.id, entityType, entityId);
    await this.collections.addItem(wishlist.id, principal, { entityType, entityId });
    // TASK-294: the combination wished for, on the entry just added or held.
    if (variant !== undefined) {
      const item = held ?? (await this.collectionStore.findItem(wishlist.id, entityType, entityId));
      if (item !== null) await this.collectionStore.setItemVariant(item.id, variant);
    }
    return held === null;
  }

  /**
   * Take it out of the Wishlist, through `CollectionService.removeItem` so the
   * item count and the `collection.updated` event move as they do from the
   * collection page. A row a racing call removed first is `false`, not a 404.
   */
  async unsave(
    principal: Principal,
    entityType: CollectionEntityType,
    entityId: string,
  ): Promise<boolean> {
    const wishlist = await this.collectionStore.findDefault(principal.id, 'wishlist');
    if (wishlist === null) return false;

    const item = await this.collectionStore.findItem(wishlist.id, entityType, entityId);
    if (item === null) return false;

    try {
      await this.collections.removeItem(wishlist.id, item.id, principal);
      return true;
    } catch (error) {
      if (error instanceof CollectionRejectedError && error.reason === 'not_found') return false;
      throw error;
    }
  }

  async wishedAmong(
    principal: Principal,
    entityType: CollectionEntityType,
    entityIds: readonly string[],
  ): Promise<Set<string>> {
    if (entityIds.length === 0) return new Set();
    const wishlist = await this.collectionStore.findDefault(principal.id, 'wishlist');
    if (wishlist === null) return new Set();
    return this.collectionStore.entityIdsIn(wishlist.id, entityType, entityIds);
  }

  async wishlistCount(entityType: CollectionEntityType, entityId: string): Promise<number> {
    return this.collectionStore.wishlistOwnerCount(entityType, entityId);
  }

  async ratingsAmong(
    principal: Principal,
    entityType: ReviewEntityType,
    entityIds: readonly string[],
  ): Promise<Map<string, number>> {
    return this.reviewStore.ratingsByAuthor(entityType, entityIds, principal.id);
  }

  /**
   * Record a rating from a card.
   *
   * **The existing text is read and passed back**, and that is the whole reason
   * this method is not a one-liner. `ReviewService.write` writes the review it
   * is given, so omitting the text would set it to null — a star tapped from
   * the feed would silently delete a paragraph somebody wrote last month. The
   * same is true of the media and the feedback tags.
   */
  async rate(
    principal: Principal,
    entityType: ReviewEntityType,
    entityId: string,
    rating: number,
  ): Promise<void> {
    const existing = await this.reviews.mine(entityType, entityId, principal);

    await this.reviews.write(entityType, entityId, principal, {
      rating,
      ...(existing === null
        ? {}
        : {
            text: existing.review.text,
            mediaIds: existing.review.mediaIds,
            feedback: existing.feedback,
          }),
    });
  }
}
