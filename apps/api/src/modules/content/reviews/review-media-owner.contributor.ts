/**
 * Who may attach photos to a review, and who may see them (`MED-1`, `REV-1`).
 *
 * `MEDIA_OWNER_TYPES` has carried a `review` entry since P17 with nobody
 * claiming it, which `MediaOwnerRegistry` answers as a 403 on every upload —
 * the safe failure it was designed for. P22 claims it.
 *
 * The two halves are different questions with different answers, as
 * `BusinessMediaOwnerContributor` and `ProductMediaOwnerContributor` both
 * record — and here the split is sharper than anywhere else in the codebase:
 *
 * **`canManage` is "you wrote this review", and nothing else.** Not the
 * business's team, not a moderator. A review is one person's account of what
 * happened to them, and a business being able to add or remove photos from a
 * customer's review would be the most direct possible way to make the review
 * system worthless. A moderator acts through `/admin/media`, which is a
 * moderation surface with its own permission and its own audit trail — not by
 * being treated as the owner.
 *
 * This is also why a Super Admin does **not** pass here, unlike on a business
 * gallery. Their `scope_id NULL` grant makes them every business's team, and
 * that is right for public listing content; a review's photos are the
 * reviewer's own, the position `ProfileMediaOwnerContributor` already takes.
 *
 * **`isVisible` is "the review is published, and so is what it is about".** A
 * review held for moderation, or removed, shows its photos to its author alone
 * — an author whose photos vanished from their own review would think the
 * upload failed. And a review of an entity that is not visible to this viewer
 * is not visible either, which is what stops a review's gallery from becoming a
 * way to see inside a private group.
 *
 * ## The bootstrapping problem, and how it is solved
 *
 * Photos are uploaded to `(review, <id>)` *before* `reviews.media_ids` names
 * them — a client uploads, then submits the ids in order, and `ReviewService`
 * checks that every named id already belongs to the review. So the upload
 * happens against a review that must already exist. The client's sequence is:
 * write the review (rating and text), upload against its id, then edit it with
 * the ids. That is one extra round trip and it is the arrangement that keeps
 * "you may only name photos that are yours" true.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { PUBLIC_REVIEW_STATUSES, type MediaOwnerType } from '@jeiger/contracts';

import type { Principal } from '../../identity/identity.types.js';
import {
  MediaOwnerRegistry,
  type MediaOwnerContributor,
} from '../media/owners/media-owner.registry.js';
import { ContentSubjectRegistry } from '../subjects/content-subject.registry.js';
import { ReviewStore } from './review.store.js';

/** The owner type `reviews/` claims. */
export const REVIEW_OWNER_TYPE: MediaOwnerType = 'review';

@Injectable()
export class ReviewMediaOwnerContributor implements MediaOwnerContributor, OnModuleInit {
  readonly ownerType = REVIEW_OWNER_TYPE;

  constructor(
    private readonly registry: MediaOwnerRegistry,
    private readonly reviews: ReviewStore,
    private readonly subjects: ContentSubjectRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async canManage(principal: Principal, ownerId: string): Promise<boolean> {
    // The review has to exist. An upload against an invented id would otherwise
    // be refused only by whichever lookup came back empty, which is the right
    // answer for the wrong reason.
    const review = await this.reviews.findById(ownerId);
    if (review === null) return false;
    return review.userId === principal.id;
  }

  async isVisible(principal: Principal | null, ownerId: string): Promise<boolean> {
    const review = await this.reviews.findById(ownerId);
    if (review === null) return false;

    // The author, whatever the state — see the header.
    if (principal !== null && review.userId === principal.id) return true;
    if (!PUBLIC_REVIEW_STATUSES.includes(review.status)) return false;

    // And the thing reviewed has to be visible to this viewer, or a review's
    // gallery would be a way to see inside a private group.
    return this.subjects.isVisible(review.entityType, review.entityId, principal);
  }
}
