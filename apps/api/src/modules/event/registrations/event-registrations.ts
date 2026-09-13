/**
 * The two registries `modules/content` owns, claimed for `event` (`MED-1`,
 * `REV-1`, `COL-1`; feature map §11, §16, §18).
 *
 * Both have carried an unclaimed `event` entry since P17 and P22, which each
 * registry answers as a refusal: every event cover upload a 403, every save of
 * an event to a collection and every review of one a 404. P43 claims both, and
 * both answer through `EventAccess`, so a gallery, a review and a collection
 * cannot each hold a different view of who may see an event.
 *
 * - **Media** — `canManage` is "may change the event" (organizer, or a group's
 *   `permission.event.edit`); `isVisible` is "may see the event".
 * - **Content subject** — `isVisible` the same; `canActAsOwner` is "may change
 *   it", which is who may reply to a review and who may not review their own.
 *
 * A contributor that cannot answer **throws**, and each registry turns that into
 * a denial — the contract both registries state.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { MediaOwnerType } from '@jeiger/contracts';

import {
  MediaOwnerRegistry,
  type MediaOwnerContributor,
} from '../../content/media/owners/media-owner.registry.js';
import {
  ContentSubjectRegistry,
  type ContentSubjectContributor,
  type ContentSubjectType,
} from '../../content/subjects/content-subject.registry.js';
import type { Principal } from '../../identity/identity.types.js';
import { EventAccess } from '../access/event-access.service.js';
import { EventRejectedError } from '../event-errors.js';
import { EventStore } from '../event.store.js';

@Injectable()
export class EventMediaOwnerContributor implements MediaOwnerContributor, OnModuleInit {
  readonly ownerType: MediaOwnerType = 'event';

  constructor(
    private readonly registry: MediaOwnerRegistry,
    private readonly access: EventAccess,
    private readonly store: EventStore,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async canManage(principal: Principal, ownerId: string): Promise<boolean> {
    const event = await this.store.findById(ownerId);
    return event !== undefined && this.access.canEdit(principal.id, event);
  }

  async isVisible(principal: Principal | null, ownerId: string): Promise<boolean> {
    const event = await this.store.findById(ownerId);
    return event !== undefined && this.access.canView(principal?.id ?? null, event);
  }
}

@Injectable()
export class EventSubjectContributor implements ContentSubjectContributor, OnModuleInit {
  readonly entityType: ContentSubjectType = 'event';

  constructor(
    private readonly registry: ContentSubjectRegistry,
    private readonly access: EventAccess,
    private readonly store: EventStore,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async isVisible(principal: Principal | null, entityId: string): Promise<boolean> {
    try {
      await this.access.loadVisible(principal?.id ?? null, entityId);
      return true;
    } catch (error) {
      if (error instanceof EventRejectedError && error.reason === 'not_found') return false;
      throw error;
    }
  }

  async canActAsOwner(principal: Principal, entityId: string): Promise<boolean> {
    const event = await this.store.findById(entityId);
    return event !== undefined && this.access.canEdit(principal.id, event);
  }

  async displayName(entityId: string): Promise<string | null> {
    try {
      return (await this.store.findById(entityId))?.title ?? null;
    } catch {
      return null;
    }
  }
}
