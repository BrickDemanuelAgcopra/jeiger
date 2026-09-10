/**
 * Who may manage, and who may see, a product's photos (`MED-1`, `BIZ-3`,
 * feature map §6, §17).
 *
 * `MEDIA_OWNER_TYPES` has carried a `product` entry since P17 with nobody
 * claiming it, which `MediaOwnerRegistry` answers as a 403 on every upload —
 * the safe failure it was designed for. P20 claims it.
 *
 * The two halves are different questions with different answers, as
 * `BusinessMediaOwnerContributor` and `ProfileMediaOwnerContributor` both
 * record.
 *
 * **`canManage` is `permission.product.manage` at the *business's* scope.**
 * Not the listing's edit permission: feature map §38's ladder gives Marketing
 * the product catalogue without giving it the listing, and a photo on a product
 * card is catalogue work. The scope is the business id rather than the product
 * id, because a role grant is per business — there is no such thing as being
 * Marketing for one coffee mug.
 *
 * A Super Admin passes, because their grant is `scope_id NULL` and the resolver
 * reads that as every scope. Deliberate here for the reason it is on a business
 * gallery and deliberately *not* true of a profile: a product photo is public
 * content an administrator moderates.
 *
 * **`isVisible` is "the product is live, on a published listing".** A draft,
 * pending, rejected or archived product's gallery is a 404 — the right answer
 * for something awaiting the §40 queue as much as for an id that was never
 * real. The one exception is somebody who could manage it, because an owner
 * arranging photos on a draft has to be able to see the ones they just
 * uploaded.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import {
  PUBLIC_BUSINESS_STATUSES,
  PUBLIC_PRODUCT_STATUSES,
  type MediaOwnerType,
} from '@jeiger/contracts';

import { RbacService } from '../../config/rbac/rbac.service.js';
import {
  MediaOwnerRegistry,
  type MediaOwnerContributor,
} from '../../content/media/owners/media-owner.registry.js';
import type { Principal } from '../../identity/identity.types.js';
import { BusinessStore } from '../business.store.js';
import { ProductStore } from './product.store.js';

/** The owner type `products/` claims. */
export const PRODUCT_OWNER_TYPE: MediaOwnerType = 'product';

@Injectable()
export class ProductMediaOwnerContributor implements MediaOwnerContributor, OnModuleInit {
  readonly ownerType = PRODUCT_OWNER_TYPE;

  constructor(
    private readonly registry: MediaOwnerRegistry,
    private readonly rbac: RbacService,
    private readonly products: ProductStore,
    private readonly businesses: BusinessStore,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async canManage(principal: Principal, ownerId: string): Promise<boolean> {
    // The product has to exist. An upload against an invented id would
    // otherwise be refused only by whichever grant lookup came back empty,
    // which is the right answer for the wrong reason.
    const product = await this.products.findById(ownerId);
    if (product === undefined) return false;
    return this.rbac.can(principal.id, 'permission.product.manage', product.businessId);
  }

  async isVisible(principal: Principal | null, ownerId: string): Promise<boolean> {
    const product = await this.products.findById(ownerId);
    if (product === undefined) return false;

    if (PUBLIC_PRODUCT_STATUSES.includes(product.status)) {
      const business = await this.businesses.findById(product.businessId);
      if (business !== undefined && PUBLIC_BUSINESS_STATUSES.includes(business.status)) return true;
    }

    // An owner arranging photos on a draft. Anyone else sees a 404, which is
    // what an unpublished product should look like from outside.
    return principal === null ? false : this.canManage(principal, ownerId);
  }
}
