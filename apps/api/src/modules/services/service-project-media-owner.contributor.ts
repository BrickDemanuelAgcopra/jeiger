/**
 * The `service_project` media owner (P80 · `SVC-1`; feature map §21 row 1's
 * "photos").
 *
 * - **Who may attach** is the project's consumer, while it is a draft or open —
 *   a closed project's photos are a record, not a gallery.
 * - **Who may look** is the consumer and everyone who works the inbox of a
 *   business holding a lead on it. Never the public: `media.public_owner_types`
 *   does not list the type, so every read is a signed URL through the gallery.
 *
 * A contributor that cannot answer throws, and `MediaOwnerRegistry` turns that
 * into a denial.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { MediaOwnerType } from '@jeiger/contracts';

import {
  MediaOwnerRegistry,
  type MediaOwnerContributor,
} from '../content/media/owners/media-owner.registry.js';
import type { Principal } from '../identity/identity.types.js';
import { ServicesStore } from './services.store.js';
import { ServiceTargetsService } from './targets/service-targets.service.js';

export const SERVICE_PROJECT_OWNER_TYPE: MediaOwnerType = 'service_project';

@Injectable()
export class ServiceProjectMediaOwnerContributor implements MediaOwnerContributor, OnModuleInit {
  readonly ownerType = SERVICE_PROJECT_OWNER_TYPE;

  constructor(
    private readonly registry: MediaOwnerRegistry,
    private readonly store: ServicesStore,
    private readonly targets: ServiceTargetsService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async canManage(principal: Principal, ownerId: string): Promise<boolean> {
    const project = await this.store.findProject(ownerId);
    return (
      project !== null &&
      project.userId === principal.id &&
      (project.status === 'draft' || project.status === 'open')
    );
  }

  async isVisible(principal: Principal | null, ownerId: string): Promise<boolean> {
    if (principal === null) return false;
    const project = await this.store.findProject(ownerId);
    if (project === null) return false;
    if (project.userId === principal.id) return true;
    const leads = await this.store.leadsOfProject(ownerId);
    for (const lead of leads) {
      // oxlint-disable-next-line no-await-in-loop -- a handful of leads; stops at the first match
      if (await this.targets.worksInbox(principal.id, lead.businessId, false)) return true;
    }
    return false;
  }
}
