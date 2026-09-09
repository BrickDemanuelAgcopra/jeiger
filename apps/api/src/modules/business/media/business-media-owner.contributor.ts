/**
 * Who may manage, and who may see, a business's photos and videos (`MED-1`,
 * feature map §7, §9).
 *
 * `MEDIA_OWNER_TYPES` has carried a `business` entry since P17 with nobody
 * claiming it, which the registry answers as a 403 on every upload — the safe
 * failure it was designed for. P19 claims it.
 *
 * The two halves are different questions and get different answers, exactly as
 * `ProfileMediaOwnerContributor` records:
 *
 * **`canManage` is `permission.business.edit` at this listing's scope.** Not
 * "is this the owner": feature map §38's ladder puts photos under the listing,
 * and a Marketing team member uploading a gallery is the ordinary case. Asking
 * `RbacService.can(userId, permission, businessId)` is also what makes an Owner
 * of one business unable to touch another's — the platform-wide derivation that
 * would let them is precisely what the scoped form exists to avoid.
 *
 * A Super Admin passes because their grant is `scope_id NULL`, which the
 * resolver reads as every scope. That is deliberate here and deliberately *not*
 * true of a profile: a business gallery is public content an administrator
 * moderates, while somebody's own photos are not.
 *
 * **`isVisible` is "the listing is published".** A draft, pending, rejected,
 * suspended or removed listing's gallery is a 404, which is the right answer
 * for a listing awaiting the §8 queue as well as for an id that was never real.
 * The one exception is somebody who could manage it — an owner previewing their
 * own draft has to be able to see the photos they just uploaded.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { PUBLIC_BUSINESS_STATUSES, type MediaOwnerType } from '@jeiger/contracts';

import { RbacService } from '../../config/rbac/rbac.service.js';
import {
  MediaOwnerRegistry,
  type MediaOwnerContributor,
} from '../../content/media/owners/media-owner.registry.js';
import type { Principal } from '../../identity/identity.types.js';
import { BusinessStore } from '../business.store.js';

/** The owner type `modules/business` claims. */
export const BUSINESS_OWNER_TYPE: MediaOwnerType = 'business';

@Injectable()
export class BusinessMediaOwnerContributor implements MediaOwnerContributor, OnModuleInit {
  readonly ownerType = BUSINESS_OWNER_TYPE;

  constructor(
    private readonly registry: MediaOwnerRegistry,
    private readonly rbac: RbacService,
    private readonly store: BusinessStore,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async canManage(principal: Principal, ownerId: string): Promise<boolean> {
    // The listing has to exist: an upload against an invented id would
    // otherwise be refused only by whichever grant lookup came back empty,
    // which is the right answer for the wrong reason.
    if ((await this.store.findById(ownerId)) === undefined) return false;
    return this.rbac.can(principal.id, 'permission.business.edit', ownerId);
  }

  async isVisible(principal: Principal | null, ownerId: string): Promise<boolean> {
    const business = await this.store.findById(ownerId);
    if (business === undefined) return false;
    if (PUBLIC_BUSINESS_STATUSES.includes(business.status)) return true;

    // An owner previewing their own draft. Anyone else sees a 404, which is
    // what an unpublished listing should look like from outside.
    return principal === null ? false : this.canManage(principal, ownerId);
  }
}
