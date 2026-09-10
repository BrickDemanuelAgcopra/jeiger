/**
 * `MESSAGING_POLICY` — `PROF-5`'s `dmControl`, decided.
 *
 * Four settings, and each resolves against a different fact:
 *
 * | `dmControl` | Resolved from |
 * | --- | --- |
 * | `anyone` | nothing; true |
 * | `matches` | `ViewerRelationRegistry.isMatch` — P65's table, through the seam |
 * | `friends` | the `isFriend` the caller supplied, which is `modules/social`'s |
 * | `none` | nothing; false |
 *
 * The owner messaging themselves is `true`, because a self-conversation is a
 * note to self and no setting was ever meant to forbid it.
 *
 * ## An absent profile row is a default, not a denial
 *
 * `ProfileStore.ensure` writes the row lazily, so an account that has never
 * opened its profile has none — and `DEFAULT_PROFILE_PRIVACY.dmControl` is
 * `anyone` for a reason `packages/contracts/src/profile.ts` states outright:
 * *"a platform that shipped `none` would deliver a product where no first
 * message is possible until every user changes a setting."* So a missing row
 * resolves to the shipped default, which is exactly what `settingsOf(null)`
 * already does everywhere else in this module.
 *
 * The fail-closed posture applies to an **error**, not to an absence: a store
 * that threw cannot say what the setting is, and delivering a message the
 * recipient's setting forbids cannot be taken back. That distinction was got
 * backwards first, and running a first message by hand against a fresh account
 * is what found it — every brand-new account was unmessageable.
 */

import { Injectable, Logger } from '@nestjs/common';

import { ProfileStore } from '../profile.store.js';
import { ProfilePrivacyService } from './profile-privacy.service.js';
import { ViewerRelationRegistry } from './viewer-relation.registry.js';
import type { DmDecisionContext, MessagingPolicy } from './messaging-policy.port.js';

@Injectable()
export class MessagingPolicyService implements MessagingPolicy {
  private readonly logger = new Logger(MessagingPolicyService.name);

  constructor(
    private readonly store: ProfileStore,
    private readonly privacy: ProfilePrivacyService,
    private readonly relations: ViewerRelationRegistry,
  ) {}

  async canReceiveDirectMessage(
    ownerId: string,
    senderId: string,
    context: DmDecisionContext,
  ): Promise<boolean> {
    if (ownerId === senderId) return true;

    try {
      // `settingsOf` merges the shipped defaults over whatever is stored, and a
      // profile that does not exist yet has stored nothing — see the header.
      const profile = await this.store.find(ownerId);
      const { dmControl } = this.privacy.settingsOf(profile?.privacy ?? null);
      switch (dmControl) {
        case 'anyone':
          return true;
        case 'friends':
          return context.isFriend;
        case 'matches':
          return this.relations.isMatch(senderId, ownerId);
        case 'none':
          return false;
      }
    } catch (error) {
      this.logger.error(
        `Could not resolve the DM control for ${ownerId}: ` +
          (error instanceof Error ? error.message : String(error)),
      );
      return false;
    }
  }
}
