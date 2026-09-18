/**
 * `VERIFICATION_BADGES`, answered from `ProfileStore`. See the port for why the
 * latest verification decision wins over an older console action.
 *
 * No `admin_audit` row here: a reviewer's decision is audited by the review
 * queue in its own transaction, and a provider's decision is not an
 * administrator's action. `profile.updated` (`change: 'badge'`) tells the
 * indexer and the profile cache, as every other badge change does.
 */

import { Injectable } from '@nestjs/common';
import { badgeDefinition, type BadgeKey } from '@jeiger/contracts';

import { ProfileEvents } from '../profile.events.js';
import { ProfileStore } from '../profile.store.js';
import type {
  VerificationBadgeOutcome,
  VerificationBadgesPort,
} from './verification-badges.port.js';

@Injectable()
export class VerificationBadgesService implements VerificationBadgesPort {
  constructor(
    private readonly store: ProfileStore,
    private readonly events: ProfileEvents,
  ) {}

  async setVerified(input: {
    readonly userId: string;
    readonly badgeKey: BadgeKey;
    readonly verified: boolean;
    readonly reason: string;
    readonly actorId: string | null;
  }): Promise<VerificationBadgeOutcome> {
    if (badgeDefinition(input.badgeKey)?.awardedBy !== 'verification') {
      throw new Error(`"${input.badgeKey}" is not a verification badge.`);
    }

    const current = await this.store.badge(input.userId, input.badgeKey);
    const held = current?.status === 'active';
    if (held === input.verified) return 'unchanged';

    if (input.verified) {
      await this.store.grantBadge({
        userId: input.userId,
        badgeKey: input.badgeKey,
        reason: input.reason,
        grantedBy: input.actorId,
      });
    } else if (
      !(await this.store.revokeBadge(input.userId, input.badgeKey, input.reason, input.actorId))
    ) {
      return 'unchanged';
    }

    await this.events.publish({
      userId: input.userId,
      change: 'badge',
      subjectKey: input.badgeKey,
    });
    return input.verified ? 'granted' : 'revoked';
  }

  async holds(userId: string, badgeKey: BadgeKey): Promise<boolean> {
    return (await this.store.badge(userId, badgeKey))?.status === 'active';
  }
}
