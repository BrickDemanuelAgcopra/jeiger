/**
 * Who may manage, and who may see, a profile's media (`PROF-1`, `PROF-5`).
 *
 * P17 registered this owner type from inside `modules/content`, because the
 * "may manage" half needs no table — a profile album's `owner_id` *is* a user
 * id, so the rule is `ownerId === principal.id`. It said in its own comment
 * that P18 would take it back, and this is that: the "may see" half is profile
 * privacy, and answering it from the media module would have written `PROF-5`
 * policy in the wrong place.
 *
 * The two halves are deliberately different questions and get different
 * answers:
 *
 * **`canManage` is the owner, and only the owner.** Not an administrator: the
 * moderation console acts through `/admin/media`, which is `@AdminOnly()` and
 * audited, and a support agent who could reorder somebody's photos through the
 * ordinary route would leave no record that they had.
 *
 * **`isVisible` is `ProfilePrivacyService.canView`** — the same rule the
 * preview endpoint applies, so a photo cannot be reachable through the gallery
 * route when the profile it belongs to is not reachable through its own. That
 * is the whole reason this file moved modules.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { MediaOwnerType } from '@jeiger/contracts';

import {
  MediaOwnerRegistry,
  type MediaOwnerContributor,
} from '../../content/media/owners/media-owner.registry.js';
import type { Principal } from '../../identity/identity.types.js';
import { ProfilePrivacyService } from '../privacy/profile-privacy.service.js';

/** The owner type `modules/profile` claims. */
export const PROFILE_OWNER_TYPE: MediaOwnerType = 'profile';

@Injectable()
export class ProfileMediaOwnerContributor implements MediaOwnerContributor, OnModuleInit {
  readonly ownerType = PROFILE_OWNER_TYPE;

  constructor(
    private readonly registry: MediaOwnerRegistry,
    private readonly privacy: ProfilePrivacyService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async canManage(principal: Principal, ownerId: string): Promise<boolean> {
    return ownerId === principal.id;
  }

  async isVisible(principal: Principal | null, ownerId: string): Promise<boolean> {
    return this.privacy.canView(principal?.id ?? null, ownerId);
  }
}
