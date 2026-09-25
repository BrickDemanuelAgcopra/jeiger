/**
 * `cms` media (P90 · `CMS-1`): a homepage band's picture, a page's image
 * block, a social card. The owner id is the **CMS document** — an editor
 * creates the draft first and uploads against it (P52's create-then-save).
 *
 * - **Manage**: `permission.cms.manage`, internal scope, and the document
 *   must exist.
 * - **See**: anybody, once the document has ever been published — a page
 *   that was live had its images on the public site, and an unpublished one
 *   keeps its history. Before that, a CMS reader only: a draft's pictures are
 *   not yet the public site's. (Approved `cms` media is still copied to the
 *   public bucket as soon as it is approved — PRD §12 q730.)
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { MediaOwnerType } from '@jeiger/contracts';

import { RbacService } from '../config/rbac/rbac.service.js';
import {
  MediaOwnerRegistry,
  type MediaOwnerContributor,
} from '../content/media/owners/media-owner.registry.js';
import type { Principal } from '../identity/identity.types.js';
import { CmsStore } from './cms.store.js';

export const CMS_OWNER_TYPE: MediaOwnerType = 'cms';

@Injectable()
export class CmsMediaOwnerContributor implements MediaOwnerContributor, OnModuleInit {
  readonly ownerType = CMS_OWNER_TYPE;

  constructor(
    private readonly registry: MediaOwnerRegistry,
    private readonly rbac: RbacService,
    private readonly store: CmsStore,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async canManage(principal: Principal, ownerId: string): Promise<boolean> {
    if ((await this.store.findById(ownerId)) === undefined) return false;
    return this.rbac.can(principal.id, 'permission.cms.manage');
  }

  async isVisible(principal: Principal | null, ownerId: string): Promise<boolean> {
    const document = await this.store.findById(ownerId);
    if (document === undefined) return false;
    if (document.status !== 'draft') return true;
    return principal !== null && this.rbac.can(principal.id, 'permission.cms.read');
  }
}
