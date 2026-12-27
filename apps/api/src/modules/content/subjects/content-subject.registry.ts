/**
 * What a review is about, and what a collection holds.
 *
 * `modules/content` may not read `businesses`, `products`, `events` or
 * `groups` — CLAUDE.md's module rule is explicit — and it needs two answers
 * about every one of them:
 *
 *  - **Is this entity visible to this viewer?** A review written against a
 *    draft listing must be a 404, and a collection must not become a way to
 *    find out that an unpublished product exists at a given id.
 *  - **May this principal act as its owner?** Feature map §16's public and
 *    private owner replies, and `review.self_review_allowed`'s "somebody who
 *    can act as an entity's owner may not review it".
 *
 * So this is the contributor pattern the codebase already uses four times
 * (`ModeEligibilityRegistry`, `GeoEligibilityRegistry`, `DataRightsRegistry`,
 * `MediaOwnerRegistry`): the module that owns the entity registers in its own
 * `onModuleInit` and answers about its own rows.
 *
 * **An entity type nobody has claimed refuses everything**, exactly as an
 * unregistered media owner denies every upload. That is what makes P42
 * forgetting to register `group` a 404 on a review rather than a review
 * attached to an id nothing can answer for.
 *
 * ## Why this is not `MediaOwnerRegistry`
 *
 * Today the two registries would give identical answers for `business` and
 * `product` — the contributors in `modules/business` delegate to the same
 * store lookups and the same scoped permissions. Reusing the media registry
 * would still be wrong, and for a reason that only shows up later: the two ask
 * *different questions that happen to share an answer*. "Who may upload a photo
 * to this listing" is a content-management permission; "who may reply to a
 * review of it as its owner" is a reputation one. The day a deployment lets
 * Marketing upload photos but not answer a one-star review, one registry would
 * have to grow a second method — and until somebody noticed, the reply
 * permission would have silently changed with the upload one.
 *
 * The vocabularies differ too: media hangs off `profile` and `review`, which
 * are not reviewable; collections hold no groups. `ContentSubjectType` is the
 * union of what reviews and collections can point at, and each caller narrows.
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  REVIEW_ENTITY_TYPES,
  type CollectionEntityType,
  type ReviewEntityType,
} from '@jeiger/contracts';

import type { Principal } from '../../identity/identity.types.js';

/**
 * Everything a review or a collection may point at.
 *
 * `REVIEW_ENTITY_TYPES` is the wider of the two — business, product, event,
 * group — and `COLLECTION_ENTITY_TYPES` is a subset of it, which
 * `packages/contracts/test/reviews.test.ts` pins. Deriving the union rather
 * than writing a third list is what keeps a fourth vocabulary from appearing.
 */
export type ContentSubjectType = ReviewEntityType | CollectionEntityType;

/** Every type a contributor may claim. */
export const CONTENT_SUBJECT_TYPES: readonly ContentSubjectType[] = REVIEW_ENTITY_TYPES;

/** What one module tells the registry about the entity it owns. */
export interface ContentSubjectContributor {
  readonly entityType: ContentSubjectType;

  /**
   * Does the entity exist, and may this viewer see it?
   *
   * `principal` is `null` for a logged-out read of a public review list. A
   * contributor that answers `false` makes the whole thing a 404, which is the
   * right answer for a private group as well as for an id that was never real.
   *
   * A contributor that cannot answer must **throw**; the registry turns that
   * into a denial. Returning `true` on an error is how an outage in one module
   * becomes a write path in another.
   */
  isVisible(principal: Principal | null, entityId: string): Promise<boolean>;

  /**
   * May this principal act as the entity's owner?
   *
   * The contributor decides, because it is the only code that knows what
   * "owner" means for its entity — a business team member with the right role,
   * a product's catalogue manager, a group's organiser. Two things read it: who
   * may reply to a review, and who may **not** review the entity at all when
   * `review.self_review_allowed` is false.
   */
  canActAsOwner(principal: Principal, entityId: string): Promise<boolean>;

  /**
   * A human label for the entity, for a notification's `{{entityName}}`.
   *
   * `null` when the contributor cannot name it, which the caller renders as a
   * generic phrase rather than as an empty string. Deliberately not part of
   * the two authorisation questions: a naming failure must never decide who may
   * write, and this is why it returns `null` instead of throwing.
   */
  displayName(entityId: string): Promise<string | null>;

  /**
   * P50 · Beyond visibility and ownership, may this principal review the
   * entity at all?
   *
   * Optional; absent means yes, which is every entity before P50. An event
   * answers here because its reviews sit behind the `event_reviews` flag and
   * are an account of having attended (`event.review_requires_attendance`) —
   * two rules this module cannot know. `reason` is what the event page shows
   * instead of the composer (`REVIEW_COMPOSER_REASONS`).
   */
  mayReview?(principal: Principal, entityId: string): Promise<ReviewEligibility>;

  /**
   * TASK-309 · The members of the business the entity belongs to who may act as
   * its owner, for a new review's alert.
   *
   * Optional; absent (an event, a group) means the alert goes to nobody.
   */
  ownerTeam?(entityId: string): Promise<ContentSubjectOwners | null>;
}

/** Who answers for an entity, and the business whose dashboard they do it in. */
export interface ContentSubjectOwners {
  readonly businessId: string;
  readonly userIds: readonly string[];
}

/** The answer to `mayReview`. */
export interface ReviewEligibility {
  readonly allowed: boolean;
  readonly reason: string | null;
}

@Injectable()
export class ContentSubjectRegistry {
  private readonly logger = new Logger(ContentSubjectRegistry.name);
  private readonly contributors = new Map<ContentSubjectType, ContentSubjectContributor>();

  /**
   * Called by an owning module in its own `onModuleInit`.
   *
   * Registering twice is a wiring mistake — two modules each believing they own
   * `business` would silently give one of them the last word — so it throws
   * rather than overwriting, exactly as `MediaOwnerRegistry` does.
   */
  register(contributor: ContentSubjectContributor): void {
    const existing = this.contributors.get(contributor.entityType);
    if (existing) {
      throw new Error(
        `Content subject "${contributor.entityType}" is already claimed. Two modules cannot own one entity.`,
      );
    }
    this.contributors.set(contributor.entityType, contributor);
    this.logger.log(`Registered content subject "${contributor.entityType}"`);
  }

  /** Which types are claimed. Read by the tests and by the module README's table. */
  claimed(): ContentSubjectType[] {
    return [...this.contributors.keys()].toSorted();
  }

  /** Whether anyone has claimed a type at all — the "not yet" a 404 is dressed as. */
  isClaimed(entityType: ContentSubjectType): boolean {
    return this.contributors.has(entityType);
  }

  /** Fails closed: unclaimed, or a contributor that threw, is a denial. */
  async isVisible(
    entityType: ContentSubjectType,
    entityId: string,
    principal: Principal | null,
  ): Promise<boolean> {
    const contributor = this.contributors.get(entityType);
    if (!contributor) {
      this.logger.warn(
        `No module has claimed content subject "${entityType}"; denying. The module that owns the entity registers it in its own onModuleInit.`,
      );
      return false;
    }

    try {
      return await contributor.isVisible(principal, entityId);
    } catch (error) {
      this.logger.error(
        `The "${entityType}" content subject could not answer isVisible: ${message(error)}`,
      );
      return false;
    }
  }

  /**
   * Fails closed, and the direction matters twice over.
   *
   * A `false` here denies an owner reply, which is the safe outcome. It also
   * *allows* a review when `review.self_review_allowed` is false — so the
   * caller must treat an outage as "not the owner", which lets a business owner
   * review their own listing during one. That is the lesser of the two harms
   * and is stated here so the choice is visible: the alternative is refusing
   * every review of every business while one module is unwell.
   */
  async canActAsOwner(
    entityType: ContentSubjectType,
    entityId: string,
    principal: Principal,
  ): Promise<boolean> {
    const contributor = this.contributors.get(entityType);
    if (!contributor) return false;

    try {
      return await contributor.canActAsOwner(principal, entityId);
    } catch (error) {
      this.logger.error(
        `The "${entityType}" content subject could not answer canActAsOwner: ${message(error)}`,
      );
      return false;
    }
  }

  /** TASK-309 · `null` when nobody can be named; a failure costs the alert, never the review. */
  async ownerTeam(
    entityType: ContentSubjectType,
    entityId: string,
  ): Promise<ContentSubjectOwners | null> {
    try {
      return (await this.contributors.get(entityType)?.ownerTeam?.(entityId)) ?? null;
    } catch (error) {
      this.logger.error(
        `The "${entityType}" content subject could not name its owners: ${message(error)}`,
      );
      return null;
    }
  }

  /**
   * P50 · Fails closed: unclaimed, or a contributor that threw, refuses. A
   * contributor with no `mayReview` allows, which is every type before P50.
   */
  async mayReview(
    entityType: ContentSubjectType,
    entityId: string,
    principal: Principal,
  ): Promise<ReviewEligibility> {
    const contributor = this.contributors.get(entityType);
    if (!contributor) return { allowed: false, reason: 'not_found' };
    if (contributor.mayReview === undefined) return { allowed: true, reason: null };

    try {
      return await contributor.mayReview(principal, entityId);
    } catch (error) {
      this.logger.error(
        `The "${entityType}" content subject could not answer mayReview: ${message(error)}`,
      );
      return { allowed: false, reason: 'unavailable' };
    }
  }

  /**
   * A label for a notification, or `null`.
   *
   * Never throws: a notification that cannot name what was reviewed is still
   * worth sending, and failing the review write because the label lookup was
   * unwell would be the tail wagging the dog.
   */
  async displayName(entityType: ContentSubjectType, entityId: string): Promise<string | null> {
    const contributor = this.contributors.get(entityType);
    if (!contributor) return null;

    try {
      return await contributor.displayName(entityId);
    } catch (error) {
      this.logger.warn(
        `The "${entityType}" content subject could not name ${entityId}: ${message(error)}`,
      );
      return null;
    }
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
