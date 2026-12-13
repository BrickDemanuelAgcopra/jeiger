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
 *
 * ## Wishlist is a toggle (TASK-181 · q1292)
 *
 * So the port can take a save back ({@link ContentQuickActions.unsave}) and
 * answer the viewer's own state for a page of cards in one call per question —
 * which of these are in my Wishlist, what did I rate each — and the count of
 * people who hold one. Still no reads of this module's tables from outside it.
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
   *
   * @returns whether this call added it — false when it was already saved. The
   * caller logs a change only; the state is right either way.
   */
  save(
    principal: Principal,
    entityType: CollectionEntityType,
    entityId: string,
    /**
     * TASK-294: the combination wished for ("Navy / M"), checked by the caller;
     * a second save naming another one moves the entry to it. Left out, the
     * entry keeps what it names.
     */
    variant?: { readonly id: string; readonly label: string },
  ): Promise<boolean>;

  /**
   * Take an entity out of the caller's Wishlist. Idempotent: an entity that is
   * not there answers `false` rather than a 404, and an account with no
   * Wishlist yet is not given one.
   *
   * @returns whether this call removed it.
   */
  unsave(
    principal: Principal,
    entityType: CollectionEntityType,
    entityId: string,
  ): Promise<boolean>;

  /** Of these entities, the ones in the caller's Wishlist. */
  wishedAmong(
    principal: Principal,
    entityType: CollectionEntityType,
    entityIds: readonly string[],
  ): Promise<Set<string>>;

  /** How many people hold this entity in their Wishlist — people, not taps. */
  wishlistCount(entityType: CollectionEntityType, entityId: string): Promise<number>;

  /** The caller's rating of each of these entities they have rated. */
  ratingsAmong(
    principal: Principal,
    entityType: ReviewEntityType,
    entityIds: readonly string[],
  ): Promise<Map<string, number>>;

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
