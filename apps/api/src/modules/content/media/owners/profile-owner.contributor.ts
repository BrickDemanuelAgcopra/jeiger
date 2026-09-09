/**
 * `profile` media — the one owner type this module claims itself.
 *
 * Every other owner type belongs to the module that owns the entity and is
 * registered by it: `business` in P19, `product` in P20, `review` in P22,
 * `group` in P42, `event` in P43. `profile` is different in the one way that
 * matters here — **the owner is the uploader**. A profile album's `owner_id` is
 * a user id, so "may this principal manage it?" is `ownerId === principal.id`
 * and needs no table at all, which means claiming it costs this module no
 * knowledge of `profiles` and breaks no boundary.
 *
 * Doing it here rather than in P18 also makes the pipeline usable and testable
 * the day it lands, instead of shipping a module where every upload is a 403
 * until the next prompt.
 *
 * **Visibility is deliberately narrow: a profile's media is visible to its
 * owner and to nobody else through this route.** P18 owns profile privacy —
 * the field-level flags, the DM controls, the region-gated sensitive fields —
 * and a contributor here that guessed "everyone may see a profile photo" would
 * be writing that policy in the wrong module. When P18 arrives it replaces this
 * contributor with one that asks its own privacy rules; until then the
 * conservative answer is the correct one, because the cost of being wrong the
 * other way is a dating photo served to someone the user blocked.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import type { Principal } from '../../../identity/identity.types.js';
import { SELF_OWNED_OWNER_TYPE } from '../media.constants.js';
import { MediaOwnerRegistry, type MediaOwnerContributor } from './media-owner.registry.js';

@Injectable()
export class ProfileMediaOwnerContributor implements MediaOwnerContributor, OnModuleInit {
  readonly ownerType = SELF_OWNED_OWNER_TYPE;

  constructor(private readonly registry: MediaOwnerRegistry) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async canManage(principal: Principal, ownerId: string): Promise<boolean> {
    return ownerId === principal.id;
  }

  async isVisible(principal: Principal | null, ownerId: string): Promise<boolean> {
    return principal !== null && principal.id === ownerId;
  }
}
