/**
 * The `permit` media owner — TASK-295 (`BIZ-12` D, PDD §8.15 D).
 *
 * A permit's proof files (an FDA LTO, a CPR) are owned by the **business**, for
 * a seller permit and a product certification alike: the file exists before
 * the permit row does, so the row cannot own it.
 *
 * - **Attach:** the business's editors (`permission.business.edit`, the seller
 *   permits) and its catalogue managers (`permission.product.manage`, the
 *   product certifications), at the business's own scope.
 * - **Look:** the same people, and an administrator holding
 *   `permission.business.read` (non-mutating, so the Read-only Auditor too) —
 *   the reviewer. Nobody else: a shopper's product page carries the kind and
 *   number only.
 *
 * Never public (`media.public_owner_types` does not list the type, and its
 * schema refuses it), so every read is a short-lived signed URL. A contributor
 * that cannot answer throws, and `MediaOwnerRegistry` turns that into a denial.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { MediaOwnerType } from '@jeiger/contracts';

import { RbacService } from '../../config/rbac/rbac.service.js';
import {
  MediaOwnerRegistry,
  type MediaOwnerContributor,
} from '../../content/media/owners/media-owner.registry.js';
import type { Principal } from '../../identity/identity.types.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export const PERMIT_OWNER_TYPE: MediaOwnerType = 'permit';

@Injectable()
export class PermitMediaOwnerContributor implements MediaOwnerContributor, OnModuleInit {
  readonly ownerType: MediaOwnerType = PERMIT_OWNER_TYPE;

  constructor(
    private readonly registry: MediaOwnerRegistry,
    private readonly rbac: RbacService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async canManage(principal: Principal, businessId: string): Promise<boolean> {
    if (!UUID.test(businessId)) return false;
    return (
      (await this.rbac.can(principal.id, 'permission.business.edit', businessId)) ||
      this.rbac.can(principal.id, 'permission.product.manage', businessId)
    );
  }

  async isVisible(principal: Principal | null, businessId: string): Promise<boolean> {
    if (principal === null || !UUID.test(businessId)) return false;
    return (
      (await this.canManage(principal, businessId)) ||
      this.rbac.can(principal.id, 'permission.business.read', businessId)
    );
  }
}
