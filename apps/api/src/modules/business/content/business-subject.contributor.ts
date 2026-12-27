/**
 * What `modules/content` may ask about a business and about a product
 * (`REV-1`, `COL-1`).
 *
 * Two contributors into `ContentSubjectRegistry`, in one file because they are
 * the same two questions asked of the same two stores, and separating them
 * would suggest they are unrelated.
 *
 * ## Why these are not `MediaOwnerContributor`
 *
 * Today the answers happen to coincide: the same store lookup decides whether
 * a listing is visible, and the same scoped permission decides whether somebody
 * may act for it. They are still different questions — "who may upload a photo
 * to this listing" is content management, "who may reply to a review of it"
 * is reputation — and one registry answering both would mean the day a
 * deployment separated them, the reply permission changed silently with the
 * upload one. `ContentSubjectRegistry`'s header records the argument in full.
 *
 * ## `canActAsOwner` is read twice, in opposite directions
 *
 * It decides who may **reply** to a review, and — when
 * `review.self_review_allowed` is false — who may **not write** one. A business
 * whose Marketing team member can post a five-star review of their own listing
 * is the failure `REV-2`'s fake-review detection exists to catch, so the
 * permission is deliberately the same one that lets them manage the listing:
 * anybody who can edit what is being reviewed is on the wrong side of it.
 *
 * A Super Admin passes, because their grant is `scope_id NULL` and the resolver
 * reads that as every scope. That is right for the reply direction — an
 * administrator answering on a business's behalf is a support action — and it
 * also means an administrator may not review a business, which is the correct
 * outcome for the other direction and worth stating rather than discovering.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { PUBLIC_BUSINESS_STATUSES, PUBLIC_PRODUCT_STATUSES } from '@jeiger/contracts';

import {
  ContentSubjectRegistry,
  type ContentSubjectContributor,
  type ContentSubjectOwners,
  type ContentSubjectType,
} from '../../content/subjects/content-subject.registry.js';
import type { Principal } from '../../identity/identity.types.js';
import { permissionHoldersAt } from '../../config/rbac/permission-holders.js';
import { RbacService } from '../../config/rbac/rbac.service.js';
import { BusinessStore } from '../business.store.js';
import { ProductStore } from '../products/product.store.js';

/** The subject type the listing claims. */
export const BUSINESS_SUBJECT_TYPE: ContentSubjectType = 'business';

@Injectable()
export class BusinessSubjectContributor implements ContentSubjectContributor, OnModuleInit {
  readonly entityType = BUSINESS_SUBJECT_TYPE;

  constructor(
    private readonly registry: ContentSubjectRegistry,
    private readonly rbac: RbacService,
    private readonly store: BusinessStore,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  /**
   * "The listing is published."
   *
   * A draft, pending, rejected, suspended or removed listing is a 404 — the
   * right answer for one awaiting the §8 queue as much as for an id that was
   * never real. The exception is somebody who can manage it, so an owner
   * previewing their own listing sees its reviews.
   */
  async isVisible(principal: Principal | null, entityId: string): Promise<boolean> {
    const business = await this.store.findById(entityId);
    if (business === undefined) return false;
    if (PUBLIC_BUSINESS_STATUSES.includes(business.status)) return true;
    return principal === null ? false : this.canActAsOwner(principal, entityId);
  }

  async canActAsOwner(principal: Principal, entityId: string): Promise<boolean> {
    // The listing has to exist: without this the answer would come from
    // whichever grant lookup came back empty, which is right for the wrong
    // reason.
    if ((await this.store.findById(entityId)) === undefined) return false;
    return this.rbac.can(principal.id, 'permission.business.edit', entityId);
  }

  async displayName(entityId: string): Promise<string | null> {
    return (await this.store.findById(entityId))?.name ?? null;
  }

  async ownerTeam(entityId: string): Promise<ContentSubjectOwners> {
    return {
      businessId: entityId,
      userIds: await permissionHoldersAt(this.rbac, 'permission.business.edit', entityId),
    };
  }
}

/** The subject type the catalogue claims. */
export const PRODUCT_SUBJECT_TYPE: ContentSubjectType = 'product';

@Injectable()
export class ProductSubjectContributor implements ContentSubjectContributor, OnModuleInit {
  readonly entityType = PRODUCT_SUBJECT_TYPE;

  constructor(
    private readonly registry: ContentSubjectRegistry,
    private readonly rbac: RbacService,
    private readonly products: ProductStore,
    private readonly businesses: BusinessStore,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  /** "The product is live, on a published listing." */
  async isVisible(principal: Principal | null, entityId: string): Promise<boolean> {
    const product = await this.products.findById(entityId);
    if (product === undefined) return false;

    if (PUBLIC_PRODUCT_STATUSES.includes(product.status)) {
      const business = await this.businesses.findById(product.businessId);
      if (business !== undefined && PUBLIC_BUSINESS_STATUSES.includes(business.status)) return true;
    }
    return principal === null ? false : this.canActAsOwner(principal, entityId);
  }

  /**
   * `permission.product.manage` at the **business's** scope.
   *
   * Not the listing's edit permission: feature map §38's ladder gives Marketing
   * the product catalogue without giving it the listing, and answering a review
   * of a coffee mug is catalogue work. The scope is the business id because a
   * role grant is per business — there is no such thing as being Marketing for
   * one product.
   */
  async canActAsOwner(principal: Principal, entityId: string): Promise<boolean> {
    const product = await this.products.findById(entityId);
    if (product === undefined) return false;
    return this.rbac.can(principal.id, 'permission.product.manage', product.businessId);
  }

  async displayName(entityId: string): Promise<string | null> {
    return (await this.products.findById(entityId))?.name ?? null;
  }

  async ownerTeam(entityId: string): Promise<ContentSubjectOwners | null> {
    const product = await this.products.findById(entityId);
    if (product === undefined) return null;
    const { businessId } = product;
    return {
      businessId,
      userIds: await permissionHoldersAt(this.rbac, 'permission.product.manage', businessId),
    };
  }
}
