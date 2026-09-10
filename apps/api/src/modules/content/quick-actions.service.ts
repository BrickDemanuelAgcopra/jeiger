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

@Injectable()
export class QuickActionsService implements ContentQuickActions {
  constructor(
    private readonly collections: CollectionService,
    private readonly collectionStore: CollectionStore,
    private readonly reviews: ReviewService,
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
  ): Promise<void> {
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

    await this.collections.addItem(wishlist.id, principal, { entityType, entityId });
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
