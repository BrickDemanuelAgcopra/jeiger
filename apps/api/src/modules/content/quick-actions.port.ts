/**
 * The two card actions `modules/business` performs through this module.
 *
 * PDD §7 step 4 puts six actions behind one masonry card; P20 records all of
 * them in `product_action_log` and performs none, because the effects belong to
 * the modules that own them. Its own header says so: *"a wishlist is a P22
 * collection, a rating is a P22 review"*. This port is that sentence made
 * callable.
 *
 * ## Why a port rather than an event
 *
 * CLAUDE.md allows both — "service interfaces **or** domain events" — and the
 * choice here is decided by what the caller has to tell the user. A wishlist
 * tap that silently failed a limit check would show a filled heart on a card
 * that was never saved; a rating outside the configured scale has to be a 400
 * on the request that sent it. An event is fire-and-forget and cannot answer
 * either. So: a narrow synchronous port, two methods, no reads.
 *
 * ## Why it is generic over the entity type
 *
 * `save` and `rate` are not product operations. A business card (P29) and an
 * event card (P43) have the same two affordances, and a port named after
 * products would be renamed the first time one of them arrived — or, worse,
 * copied.
 *
 * ## A `Principal`, not a user id
 *
 * Both methods take the whole principal, because both end in a visibility
 * question that `ContentSubjectRegistry` answers about a *viewer* — and a
 * registry contributor that was handed only an id would have to look the
 * account up again to ask it. The caller has one; passing it costs nothing.
 *
 * ## What the caller keeps
 *
 * The Cassandra log stays the record of the **tap**, and this is the record of
 * the **effect**. They are different facts: `HOME-6` counts how many times
 * somebody hit the star, and `REV-1` averages what they said. Folding one into
 * the other would make "how popular is this card" unanswerable the moment a
 * person changed their rating.
 */

import type { CollectionEntityType, ReviewEntityType } from '@jeiger/contracts';

import type { Principal } from '../identity/identity.types.js';

export interface ContentQuickActions {
  /**
   * Save an entity to the caller's **Wishlist** — feature map §6's card action
   * and §18's default collection.
   *
   * The Wishlist rather than "Want to go", because that is what the icon on a
   * *product* card means and what `COL-2` gifts from. Creates the default
   * collections if they are somehow missing, so the first tap of a person's
   * life works.
   *
   * Idempotent: saving something already saved answers normally. Throws when a
   * limit refuses it, so the caller can tell the user.
   */
  save(principal: Principal, entityType: CollectionEntityType, entityId: string): Promise<void>;

  /**
   * Record a rating with no words — `REV-1`, through the masonry card.
   *
   * An upsert of the caller's one review of the entity: tapping four stars and
   * then five is a person changing their mind, not two opinions. Existing text
   * is **kept**, because a star tapped from a feed must not silently delete a
   * paragraph somebody wrote last month.
   *
   * Throws when the rating is outside `review.rating_scale_max`, when the
   * entity is not visible, or when the caller manages it and
   * `review.self_review_allowed` is false.
   */
  rate(
    principal: Principal,
    entityType: ReviewEntityType,
    entityId: string,
    rating: number,
  ): Promise<void>;
}

/** Injection token. `ContentModule` binds it to `QuickActionsService`. */
export const CONTENT_QUICK_ACTIONS = Symbol('CONTENT_QUICK_ACTIONS');
